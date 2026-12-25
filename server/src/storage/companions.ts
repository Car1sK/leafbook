import { CompanionError } from '../shared/companion.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CompanionEntry,
  CompanionPoint,
  CompanionProject,
  CompanionState,
} from '../shared/companion.js';
import { isLanguage, languageOf, studyText, type Language } from '../shared/language.js';

function project(row: Record<string, unknown>): CompanionProject {
  return {
    id: String(row.id),
    title: String(row.title),
    explanationLanguage: isLanguage(row.explanation_language) ? row.explanation_language : 'zh-CN',
    updatedAt: String(row.updated_at),
    links: JSON.parse(String(row.links)),
  };
}
function entry(row: Record<string, unknown>): CompanionEntry {
  return {
    id: String(row.id),
    ...(row.pair_id ? { pair: String(row.pair_id) } : {}),
    createdAt: String(row.created_at),
    state: row.state as CompanionState,
    insight: row.insight ? JSON.parse(String(row.insight)) : null,
    discussion: JSON.parse(String(row.discussion)),
  };
}

// Companion data has a separate lifecycle. It is never a book source, a quiz,
// a cross-book concept or part of a single book's export.
export class Companions {
  constructor(private db: DatabaseSync) {}
  list() {
    return this.db.prepare('SELECT * FROM companion_projects ORDER BY updated_at DESC').all().map(project);
  }
  find(id: string, expectedLanguage?: Language) {
    const found = this.db.prepare('SELECT * FROM companion_projects WHERE id=?').get(id);
    if (!found)
      throw new CompanionError('找不到伴学项目，请刷新列表。', 'Project not found. Refresh the list.');
    const value = project(found);
    if (expectedLanguage && expectedLanguage !== value.explanationLanguage)
      throw new CompanionError(
        '项目讲解语言已更改，请刷新后再试。',
        'The project language changed. Refresh and try again.',
      );
    return value;
  }
  setLanguage(id: string, language: Language) {
    this.db.prepare('UPDATE companion_projects SET explanation_language=? WHERE id=?').run(language, id);
    return this.find(id);
  }
  entries(id: string) {
    return this.db
      .prepare(
        'SELECT * FROM companion_entries WHERE project_id=? AND insight IS NOT NULL ORDER BY created_at DESC, rowid DESC',
      )
      .all(id)
      .map(entry);
  }
  prior(id: string, hash: string) {
    const row = this.db
      .prepare('SELECT * FROM companion_entries WHERE project_id=? AND fingerprint=?')
      .get(id, hash);
    return row && entry(row);
  }
  methodsInRound(projectId: string, root: string) {
    const rows = this.db.prepare(`SELECT json_extract(insight,'$.method') AS method
      FROM companion_entries WHERE project_id=? AND
        (id=? OR pair_id=? OR json_extract(insight,'$.basedOn')=?)`).all(projectId,root,root,root);
    return rows.flatMap(row=>typeof row.method==='string'?[row.method]:[]);
  }
  topics(id: string) {
    const rows = this.db
      .prepare(
        `SELECT json_extract(insight,'$.method') AS method,
        json_extract(insight,'$.application') AS application
      FROM companion_entries WHERE project_id=? AND json_extract(insight,'$.kind')='expansion'
      ORDER BY created_at DESC, rowid DESC`,
      )
      .all(id);
    return rows.map((row) => ({ method: String(row.method), application: String(row.application) }));
  }
  save(
    id: string | undefined,
    title: string,
    hash: string,
    point: CompanionPoint | null,
    link?: CompanionProject['links'][number],
    after?: string,
    explanationLanguage?: Language,
    second?: CompanionPoint,
  ) {
    // A late reply must not recreate a deleted project or override a language change.
    const now = new Date().toISOString();
    const date = now.slice(0, 10);
    const value: CompanionProject = id
      ? this.find(id, explanationLanguage)
      : {
          id: randomUUID(),
          title:
            title ||
            point?.title ||
            studyText({ explanationLanguage }, `伴学项目 ${date}`, `Project ${date}`),
          explanationLanguage: languageOf({ explanationLanguage }),
          links: [],
          updatedAt: now,
        };
    const old = id && this.prior(id, hash);
    if (link && value.links.find((l) => l.threadId === link.threadId)?.lastMessage === after) {
      value.links = [link, ...value.links.filter((l) => l.threadId !== link.threadId)];
    }
    value.updatedAt = now;
    const item: CompanionEntry = old || {
      id: randomUUID(),
      createdAt: now,
      insight: point,
      state: 'open',
      discussion: [],
    };
    const related: CompanionEntry | undefined = old
      ? old.pair
        ? this.getEntry(value.id, old.pair)
        : undefined
      : second && point
        ? { id: randomUUID(), createdAt: now, insight: second, state: 'open', discussion: [], pair: item.id }
        : undefined;
    if (related) item.pair = related.id;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT INTO companion_projects(id,title,links,updated_at,explanation_language) VALUES (?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET links=excluded.links, updated_at=excluded.updated_at`,
        )
        .run(value.id, value.title, JSON.stringify(value.links), now, languageOf(value));
      if (!old) {
        const insert = this.db.prepare(
          'INSERT INTO companion_entries(id,project_id,created_at,fingerprint,insight,pair_id) VALUES (?,?,?,?,?,?)',
        );
        if (related)
          insert.run(related.id, value.id, now, hash + '/expand', JSON.stringify(related.insight), item.id);
        insert.run(item.id, value.id, now, hash, point ? JSON.stringify(point) : null, item.pair ?? null);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { project: value, entry: item, ...(related ? { related } : {}), reused: !!old };
  }
  getEntry(id: string, itemId: string) {
    const row = this.db
      .prepare('SELECT * FROM companion_entries WHERE project_id=? AND id=?')
      .get(id, itemId);
    if (!row || !row.insight)
      throw new CompanionError('找不到这条伴学记录。', 'This explanation could not be found.');
    return entry(row);
  }
  setState(id: string, itemId: string, state: CompanionState) {
    this.db
      .prepare('UPDATE companion_entries SET state=? WHERE project_id=? AND id=?')
      .run(state, id, itemId);
    return this.getEntry(id, itemId);
  }
  append(id: string, itemId: string, response: CompanionEntry['discussion'][number]) {
    const current = this.getEntry(id, itemId);
    current.discussion.push(response);
    this.db
      .prepare('UPDATE companion_entries SET discussion=? WHERE project_id=? AND id=?')
      .run(JSON.stringify(current.discussion), id, itemId);
    return current;
  }
  unlink(id: string, threadId: string) {
    const p = this.find(id);
    p.links = p.links.filter((link) => link.threadId !== threadId);
    this.db.prepare('UPDATE companion_projects SET links=? WHERE id=?').run(JSON.stringify(p.links), id);
    return p;
  }
  delete(id: string) {
    this.db.prepare('DELETE FROM companion_projects WHERE id=?').run(id);
  }
}
