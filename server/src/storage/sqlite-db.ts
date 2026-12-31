import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spreadIndexes } from '../ai/source-chunks.js';
import { compactTerms, searchTerms } from '../shared/search-terms.js';

/**
 * Produces FTS5-friendly text supporting BOTH English/symbol word tokens (`unicode61`)
 * and two-character Han and kana terms that unicode61 alone does not segment.
 */
export function buildFtsIndexText(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const bigrams = [...new Set(compactTerms(clean))];
  return bigrams.length > 0 ? `${clean} ${bigrams.join(' ')}` : clean;
}

/**
 * Converts a raw user search query into a safe FTS5 MATCH expression (never throws syntax errors
 * on punctuation, quotes, operators, or mixed CJK + English identifiers).
 */
export function buildFtsMatchQuery(rawQuery: string, operator: 'AND' | 'OR' = 'OR'): string | null {
  const limit = 16;
  const terms = new Set<string>();
  const keep = new Set<string>();
  for (const term of searchTerms(rawQuery, operator)) {
    // Preserve identifiers and whole words from the original prefix. Only
    // redistribute an OR query when Han pairs take more than half its slots.
    if (terms.size < limit && !/^\p{Script=Han}{2}$/u.test(term)) keep.add(term);
    terms.add(term);
    if (terms.size === limit && (operator === 'AND' || keep.size >= limit / 2)) break;
  }
  if (!terms.size) return null;
  let selected = [...terms];
  if (selected.length > limit) {
    const edge = limit / 4;
    for (const term of [...selected.slice(0, edge), ...selected.slice(-edge)]) keep.add(term);
    for (const index of spreadIndexes(selected.length, limit)) {
      keep.add(selected[index]!);
      if (keep.size === limit) break;
    }
    selected = selected.filter((term) => keep.has(term));
  }
  const escaped = selected.map((t) => `"${t.replace(/"/g, '""')}"`);
  return escaped.join(` ${operator} `);
}

// Existing FTS rows already contain the text and Han terms. Append only
// kana pairs to those derived rows, preserving page-check rowids and vectors.
function addKanaTerms(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM schema_meta WHERE key='kana_terms_v1'").get()) return;
  db.function('with_kana_terms', value => {
    if (typeof value!=='string') return value;
    const pairs = [...new Set(compactTerms(value,true))];
    return pairs.length ? value + ' ' + pairs.join(' ') : value;
  });
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      UPDATE source_chunks_fts SET title=with_kana_terms(title), heading=with_kana_terms(heading), text=with_kana_terms(text)
      WHERE title GLOB '*[ぁ-ヿ]*' OR heading GLOB '*[ぁ-ヿ]*' OR text GLOB '*[ぁ-ヿ]*';
      UPDATE nodes_fts SET title=with_kana_terms(title), question=with_kana_terms(question), content=with_kana_terms(content)
      WHERE title GLOB '*[ぁ-ヿ]*' OR question GLOB '*[ぁ-ヿ]*' OR content GLOB '*[ぁ-ヿ]*';
      INSERT INTO schema_meta(key,value) VALUES ('kana_terms_v1','1');
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openStudyBookDatabase(dbPath: string): DatabaseSync {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS companion_projects (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, links TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS companion_entries (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES companion_projects(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL, fingerprint TEXT NOT NULL, insight TEXT, state TEXT NOT NULL DEFAULT 'open',
      discussion TEXT NOT NULL DEFAULT '[]', UNIQUE(project_id, fingerprint)
    );
    CREATE INDEX IF NOT EXISTS idx_companion_recent ON companion_entries(project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      background TEXT,
      goal TEXT,
      overview TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chapters (
      id TEXT NOT NULL,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      key_concepts_json TEXT NOT NULL,
      status TEXT NOT NULL,
      error_message TEXT,
      root_node_id TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (book_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_chapters_book ON chapters(book_id, idx);

    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT NOT NULL,
      book_id TEXT NOT NULL,
      chapter_id TEXT NOT NULL,
      parent_id TEXT,
      children_ids_json TEXT NOT NULL,
      kind TEXT NOT NULL,
      role TEXT NOT NULL,
      branch_style TEXT,
      title TEXT NOT NULL,
      anchor_json TEXT,
      question TEXT,
      content TEXT NOT NULL,
      status TEXT NOT NULL,
      mastery TEXT,
      feynman_json TEXT,
      error_message TEXT,
      generation_token TEXT,
      model_used TEXT,
      provider_used TEXT,
      usage_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (book_id, chapter_id, id),
      FOREIGN KEY (book_id, chapter_id) REFERENCES chapters(book_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_nodes_book_chapter ON nodes(book_id, chapter_id);
    CREATE TABLE IF NOT EXISTS answer_versions (
      book_id TEXT NOT NULL, chapter_id TEXT NOT NULL, node_id TEXT NOT NULL,
      turn_id TEXT NOT NULL DEFAULT '', number INTEGER NOT NULL, answer_json TEXT NOT NULL,
      PRIMARY KEY (book_id, chapter_id, node_id, turn_id, number),
      FOREIGN KEY (book_id,chapter_id,node_id) REFERENCES nodes(book_id,chapter_id,id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_nodes_role_mastery ON nodes(book_id, role, mastery);

    CREATE TABLE IF NOT EXISTS sources (
      id TEXT NOT NULL,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      origin TEXT,
      content TEXT NOT NULL,
      char_count INTEGER NOT NULL,
      meta_json TEXT,
      added_at TEXT NOT NULL,
      PRIMARY KEY (book_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_sources_book ON sources(book_id);

    -- Keep this table name. Older releases use it to remove unreferenced PDFs at startup.
    CREATE TABLE IF NOT EXISTS source_pdf_links (
      book_id TEXT NOT NULL, source_id TEXT NOT NULL,
      digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size > 0),
      PRIMARY KEY(book_id, source_id),
      FOREIGN KEY(book_id, source_id) REFERENCES sources(book_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_source_pdf_digest ON source_pdf_links(digest);

    CREATE TABLE IF NOT EXISTS source_chunks (
      id TEXT NOT NULL,
      book_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      page_num INTEGER,
      line_start INTEGER,
      line_end INTEGER,
      heading TEXT,
      text TEXT NOT NULL,
      PRIMARY KEY (book_id, source_id, chunk_index),
      FOREIGN KEY (book_id, source_id) REFERENCES sources(book_id, id) ON DELETE CASCADE
    );
    DROP INDEX IF EXISTS idx_chunks_book_source;
    CREATE INDEX IF NOT EXISTS idx_chunks_book_id ON source_chunks(book_id, id);

    CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
      node_id UNINDEXED,
      book_id UNINDEXED,
      chapter_id UNINDEXED,
      title,
      question,
      content,
      tokenize='unicode61'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS source_chunks_fts USING fts5(
      chunk_id UNINDEXED,
      book_id UNINDEXED,
      source_id UNINDEXED,
      title,
      heading,
      text,
      tokenize='unicode61'
    );

    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      question_hash TEXT NOT NULL,
      question_text TEXT NOT NULL,
      selected_index INTEGER NOT NULL,
      correct_index INTEGER NOT NULL,
      is_correct INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_quiz_node ON quiz_attempts(book_id, node_id, question_hash);

    CREATE TABLE IF NOT EXISTS review_cards (
      id TEXT PRIMARY KEY,
      book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      concept TEXT NOT NULL,
      card_type TEXT NOT NULL,
      prompt_json TEXT NOT NULL,
      misconception TEXT,
      due_at TEXT NOT NULL,
      stability REAL NOT NULL,
      difficulty REAL NOT NULL,
      elapsed_days REAL NOT NULL,
      scheduled_days REAL NOT NULL,
      reps INTEGER NOT NULL,
      lapses INTEGER NOT NULL,
      state INTEGER NOT NULL,
      last_review_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_review_due ON review_cards(due_at, state);
    CREATE INDEX IF NOT EXISTS idx_review_node ON review_cards(book_id, chapter_id, node_id);

    CREATE TRIGGER IF NOT EXISTS delete_node_reviews AFTER DELETE ON nodes BEGIN
      DELETE FROM review_cards WHERE book_id = OLD.book_id AND chapter_id = OLD.chapter_id AND node_id = OLD.id;
      DELETE FROM quiz_attempts WHERE book_id = OLD.book_id AND chapter_id = OLD.chapter_id AND node_id = OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS delete_chapter_reviews AFTER DELETE ON chapters BEGIN
      DELETE FROM review_cards WHERE book_id = OLD.book_id AND chapter_id = OLD.id;
      DELETE FROM quiz_attempts WHERE book_id = OLD.book_id AND chapter_id = OLD.id;
    END;
  `);

  const ensureColumn = (table: string, column: string, definition: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };

  ensureColumn('companion_entries', 'pair_id', 'TEXT');
  ensureColumn('companion_projects', 'explanation_language', "TEXT NOT NULL DEFAULT 'zh-CN' CHECK(explanation_language IN ('zh-CN', 'en'))");
  ensureColumn('books', 'draft_expires_at', 'INTEGER');
  ensureColumn('books', 'learning_mode', "TEXT DEFAULT 'deep'");
  ensureColumn('books', 'focus_directive', 'TEXT');
  ensureColumn('books', 'explanation_language', "TEXT CHECK(explanation_language IN ('zh-CN','en'))");
  ensureColumn('books', 'exam_answer_language', 'TEXT');
  ensureColumn('nodes', 'generation_languages_json', 'TEXT');
  ensureColumn('chapters', 'source_refs_json', 'TEXT');
  ensureColumn('books', 'diagnostic_json', 'TEXT');
  ensureColumn('books', 'reference_anchors_json', 'TEXT');
  // e5_v1 denotes the pinned multilingual E5 model and pooling convention.
  ensureColumn('source_chunks', 'e5_v1', 'BLOB');
  db.exec('CREATE INDEX IF NOT EXISTS idx_unembedded ON source_chunks(book_id,source_id,chunk_index) WHERE e5_v1 IS NULL');
  ensureColumn('sources', 'provenance', "TEXT NOT NULL DEFAULT 'user'");
  ensureColumn('chapters', 'archived', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('chapters', 'outline_json', 'TEXT');
  ensureColumn('nodes', 'citations_json', 'TEXT');
  ensureColumn('nodes', 'outline_part_id', 'TEXT');
  ensureColumn('nodes', 'turns_json', 'TEXT');
  ensureColumn('nodes', 'quality_json', 'TEXT');
  ensureColumn('nodes', 'review_focus_json', 'TEXT');
  ensureColumn('nodes', 'answer_number', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('nodes', 'answer_count', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('quiz_attempts', 'review_skipped', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('review_cards', 'learning_steps', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('review_cards', 'last_rated_at', 'TEXT');

  ensureColumn('source_pdf_links', 'format', "TEXT NOT NULL DEFAULT 'pdf' CHECK(format IN ('pdf','pptx'))");
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS unused_originals (format TEXT, digest TEXT, PRIMARY KEY(format,digest));
    CREATE TEMP TRIGGER IF NOT EXISTS track_unused_original AFTER DELETE ON source_pdf_links
    BEGIN
      INSERT OR IGNORE INTO unused_originals (format,digest) VALUES (OLD.format,OLD.digest);
    END;
  `);
  db.prepare(`INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', '13')`).run();
  addKanaTerms(db);
  return db;
}
