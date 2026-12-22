import type { DatabaseSync } from 'node:sqlite';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { francAll } from 'franc-min';
import { spreadIndexes } from '../ai/source-chunks.js';
import { passageText } from '../shared/page-text.js';
import type { BookSource } from '../types.js';

// Treat a short script match as a hint, never as permission to prune sources.
export function writingLanguage(raw: string) {
  const text = raw
    .normalize('NFKC')
    .replace(/(?:https?:\/\/\S+)|[^\p{L}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // A single local spelling in an otherwise unrelated paragraph is not a
  // language switch. Count kanji together with kana in Japanese sentences.
  const size = text.replace(/\s/g, '').length;
  const kana = text.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0;
  const hangul = text.match(/\p{Script=Hangul}/gu)?.length ?? 0;
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  if (kana && kana * 12 >= size && (kana + han) * 6 >= size) return 'ja';
  if (hangul && hangul * 6 >= size) return 'ko';
  if (han >= 2 && han * 6 >= size) return 'zh';
  if (text.length < 8) return;
  const [first, next] = francAll(text, { minLength: 8 });
  if (!first || first[0] === 'und' || (text.length < 40 && next && first[1] - next[1] < 0.04)) return;
  return Intl.getCanonicalLocales(first[0])[0];
}

type Group = { language: string; ids: string[] };

// A bounded, local hint for routing supplemental queries. Preserve the
// original search over *all* allowed documents, including undetected languages.
export class SourceLanguages {
  private readonly labels = new Map<string, string[]>();
  constructor(private db: DatabaseSync) {}

  invalidate(bookId: string, id: string) {
    this.labels.delete(JSON.stringify([bookId, id]));
  }

  private sample(bookId: string, id: string): string[] {
    const key = JSON.stringify([bookId, id]);
    const cached = this.labels.get(key);
    if (cached) return cached;
    const total = this.db
      .prepare('SELECT max(chunk_index)+1 n FROM source_chunks WHERE book_id=? AND source_id=?')
      .get(bookId, id)?.n;
    const get = this.db.prepare(
      'SELECT substr(text,1,440) AS body FROM source_chunks WHERE book_id=? AND source_id=? AND chunk_index=?',
    );
    const samples = new Set<string>();
    for (const i of spreadIndexes(Number(total), 128)) {
      const row = get.get(bookId, id, i);
      const text =
        row &&
        passageText(String(row.body))
          .replace(/<!--[^>]*-->/g, ' ')
          .trim();
      if (text) samples.add(text);
      // Repeated footers and title slides count once. Keep sampling deeper
      // until there is enough distinct language evidence.
      if (samples.size === 9) break;
    }
    const votes = new Map<string, number>();
    for (const sample of samples) {
      const language = writingLanguage(sample);
      if (language) votes.set(language, (votes.get(language) ?? 0) + 1);
    }
    const overall = samples.size > 1 && writingLanguage([...samples].join(' ').slice(0, 2000));
    if (overall) votes.set(overall, (votes.get(overall) ?? 0) + 1);
    const labels = [...votes]
      .sort((a, b) => b[1] - a[1])
      .filter(([, n], i) => !i || n >= 2)
      .map(([code]) => code);
    if (this.labels.size >= 1200) this.labels.delete(this.labels.keys().next().value!);
    this.labels.set(key, labels);
    return labels;
  }

  async groups(bookId: string, docs: BookSource[], question: string): Promise<Group[]> {
    const original = writingLanguage(question);
    if (!original) return [];
    const groups = new Map<string, string[]>();
    let cold = 0;
    for (const doc of docs) {
      if (doc.kind === 'local-file' || doc.meta?.docFormat === 'code') continue;
      if (!this.labels.has(JSON.stringify([bookId, doc.id])) && ++cold % 8 === 0) await yieldTurn();
      for (const language of this.sample(bookId, doc.id)) {
        if (language === original) continue;
        const ids = groups.get(language) ?? [];
        ids.push(doc.id);
        groups.set(language, ids);
      }
    }
    return [...groups]
      .map(([language, ids]) => ({ language, ids }))
      .sort((a, b) => b.ids.length - a.ids.length)
      .slice(0, 4);
  }
}
