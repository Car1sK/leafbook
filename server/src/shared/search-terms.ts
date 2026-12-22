// Keep the Han and kana runs separate so a mixed word still gets its
// original exact match. The migration appends only missing kana pairs.
const indexedRuns = /([\u3400-\u4dbf\u4e00-\u9fff]+|[\u3041-\u3096\u30a1-\u30fa\u30fc]+)/g;

function* bigrams(run: string): Generator<string> {
  if (run.length === 1) yield run;
  for (let i = 1; i < run.length; i++) yield run.slice(i - 1, i + 1);
}

export function* compactTerms(text: string, kanaOnly = false): Generator<string> {
  for (const [run] of text.matchAll(indexedRuns)) {
    if (run.charCodeAt(0) < 0x3400) {
      if (run.length === 1) continue;
    } else if (kanaOnly) continue;
    yield* bigrams(run);
  }
}

function isWord(word: string): boolean {
  return /[\p{L}\p{N}]/u.test(word) && !/^[a-z0-9]$/.test(word);
}

// Let unicode61 tokenize each quoted word as it did on insertion. Some marks
// are ignored, while others separate tokens that must still match in sequence.
function* words(query: string, splitMixed = true) {
  for (const [word] of query.toLowerCase().matchAll(/[\p{L}\p{N}_][\p{L}\p{N}\p{M}_]*/gu)) {
    if (!isWord(word)) continue;
    // Capturing the compact runs puts them at odd positions in split().
    const parts = word.split(indexedRuns);
    const compact = parts[1] === word;
    yield { word, compact };
    if (!splitMixed || compact || parts.length === 1) continue;
    for (const [index, part] of parts.entries()) {
      if (isWord(part)) yield { word: part, compact: index % 2 === 1 };
    }
  }
}

export function* searchTerms(query: string, operator: 'OR' | 'AND' = 'OR'): Generator<string> {
  // unicode61 keeps adjacent scripts together. AND must not require both
  // the original mixed word and a second copy of its separated parts.
  for (const { word, compact } of words(query, operator === 'OR')) {
    if (compact) yield* bigrams(word);
    else yield word;
  }
}

// A single substring match boosts an entire heading. Use complete words
// here, never the overlapping Han bigrams used for document recall.
export function headingTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const { word } of words(query)) {
    if (!/\p{L}/u.test(word)) continue;
    const length = word.normalize('NFC').match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    const compact = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word);
    if (length >= (compact ? 2 : 3)) terms.add(word);
  }
  return [...terms];
}
