import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { BookStore } from '../src/storage/book-store.js';
import { SettingsStore } from '../src/storage/settings-store.js';
import { languageOf, newBookLanguage, resolvedInterface, systemLanguage } from '../src/shared/language.js';
import { uiText, withUiLanguage } from '../src/languages.js';

const noSecrets = {
  id: 'offline',
  isAvailable: () => false,
  encrypt(): never { throw Error('Unexpected credential access'); },
  decrypt(): never { throw Error('Unexpected credential access'); },
};

it('resolves the UI before the first book, never changes a legacy profile or the active connection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lb-languages-'));
  try {
    expect(systemLanguage('zh-Hans-CN')).toBe('zh-CN');
    expect(systemLanguage('en_US.UTF-8')).toBe('en');
    expect(systemLanguage('de-DE')).toBe('en');
    const first = new SettingsStore(dir, noSecrets);
    await first.initializeLanguages('en', false);
    expect(resolvedInterface(first.languages)).toBe('en');
    expect(newBookLanguage(first.languages)).toBe('en');
    const next = new SettingsStore(dir, noSecrets);
    await next.initializeLanguages('en', true);
    expect(resolvedInterface(next.languages)).toBe('en');
    const connection = next.connectionRevision;
    await next.updateSettings({ uiLanguage: 'zh-CN', defaultExplanationLanguage: 'en' });
    expect(resolvedInterface(next.languages)).toBe('zh-CN');
    expect(newBookLanguage(next.languages)).toBe('en');
    expect(next.connectionRevision).toBe(connection);
    await next.updateSettings({ theme: 'swiss' });
    const reopened = new SettingsStore(dir, noSecrets);
    await reopened.initializeLanguages('en', true);
    expect(reopened.languages).toEqual(next.languages);
    const existing = join(dir, 'settings.json');
    const old = JSON.stringify({ version: 1, theme: 'folio' });
    await writeFile(existing, old);
    const legacy = new SettingsStore(dir, noSecrets);
    await legacy.initializeLanguages('en', false);
    expect(resolvedInterface(legacy.languages)).toBe('zh-CN');
    expect(await readFile(existing, 'utf8')).toBe(old);
    const existingBooksOnly = new SettingsStore(join(dir, 'different'), noSecrets);
    await existingBooksOnly.initializeLanguages('en', true);
    expect(resolvedInterface(existingBooksOnly.languages)).toBe('zh-CN');
  } finally { await rm(dir, {recursive:true, force:true}); }
});

it('keeps concurrent UI messages separate and independent of the book', async () => {
  const message = async () => {
    await Promise.resolve();
    return [uiText('甲', 'A'), languageOf({})];
  };
  expect(await Promise.all([withUiLanguage('en', message), withUiLanguage('zh-CN', message)])).toEqual([
    ['A', 'zh-CN'], ['甲', 'zh-CN'],
  ]);
});

it('stores independent per-book defaults, rejects invalid changes and restores old and mixed-language backups', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lb-languages-'));
  let store = new BookStore(dir);
  try {
    const initial = JSON.parse(await readFile(new URL('../../examples/bounds/study-book.json', import.meta.url), 'utf8'));
    const old = await store.restoreBackup(initial);
    const current = await store.getBook(old.id);
    expect(current?.explanationLanguage).toBe('zh-CN');
    expect(current?.examAnswerLanguage).toBeUndefined();
    const originalChapters = current!.chapters;
    const creation = await store.createBook({ title: 'Circuits', overview: '', learningMode: 'review',
      chapters: [{title: 'Resistance', summary:'', keyConcepts:[]}],
      explanationLanguage: 'en', examAnswerLanguage: 'Français' });
    await store.setBookLanguages(old.id, {explanationLanguage:'zh-CN', examAnswerLanguage:'en'});
    await expect(store.setBookLanguages(old.id, {explanationLanguage:'en', examAnswerLanguage:'en\nExtra text'})).rejects.toThrow();
    store.close();
    store = new BookStore(dir);
    expect(await store.getBook(old.id)).toMatchObject({
      explanationLanguage: 'zh-CN', examAnswerLanguage: 'en', chapters: originalChapters,
    });
    const other = (await store.listBooks()).find(b => b.id === creation.id);
    expect(other).toMatchObject({explanationLanguage:'en', examAnswerLanguage:'Français'});
    const copy = await store.restoreBackup(await store.exportBackup(old.id));
    expect(copy).toMatchObject({explanationLanguage:'zh-CN', examAnswerLanguage:'en'});
    expect(copy.chapters[0]!.title).toBe(current!.chapters[0]!.title);
    await store.setBookLanguages(copy.id, {explanationLanguage:'en'});
    expect((await store.getBook(copy.id))?.examAnswerLanguage).toBeUndefined();
    expect((await store.getBook(old.id))?.examAnswerLanguage).toBe('en');
  } finally {
    store.close();
    await rm(dir, {recursive:true, force:true});
  }
});
