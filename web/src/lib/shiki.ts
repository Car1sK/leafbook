import {
  createCssVariablesTheme,
  createHighlighterCore,
  type HighlighterCore,
} from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import { bundledLanguages, type BundledLanguage } from 'shiki/langs';

const studyVarsTheme = createCssVariablesTheme({
  name: 'study-vars',
  variablePrefix: '--shiki-',
  variableDefaults: {},
  fontStyle: true,
});

const LANG_ALIASES: Record<string, BundledLanguage> = {
  gd: 'gdscript',
  gdscript: 'gdscript',
  py: 'python',
  python: 'python',
  js: 'javascript',
  javascript: 'javascript',
  ts: 'typescript',
  typescript: 'typescript',
  tsx: 'tsx',
  jsx: 'jsx',
  json: 'json',
  sh: 'bash',
  bash: 'bash',
  shell: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  powershell: 'powershell',
  html: 'html',
  xml: 'xml',
  css: 'css',
  scss: 'scss',
  sql: 'sql',
  c: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  cs: 'csharp',
  csharp: 'csharp',
  rs: 'rust',
  rust: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  md: 'markdown',
  markdown: 'markdown',
  glsl: 'glsl',
};

let highlighterPromise: Promise<HighlighterCore> | undefined;
const loadedLangs = new Set<string>();
const htmlCache = new Map<string, string>();

async function getHighlighterInstance(): Promise<HighlighterCore> {
  highlighterPromise ??= createHighlighterCore({
    themes: [studyVarsTheme],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  return highlighterPromise;
}

function resolveBundledLanguage(rawLang: string): BundledLanguage | undefined {
  const key = rawLang.trim().toLowerCase();
  if (!key || key === 'text' || key === 'txt' || key === 'plain' || key === 'plaintext') {
    return undefined;
  }
  const mapped = LANG_ALIASES[key];
  if (mapped) return mapped;
  if (key in bundledLanguages) return key as BundledLanguage;
  return undefined;
}

/**
 * Synchronously reads an already-highlighted code block from cache so mounted
 * CodeBlock instances render syntax-highlighted on Frame 0 with zero flash.
 */
export function getCachedHighlight(code: string, rawLang: string): string | null {
  const lang = resolveBundledLanguage(rawLang);
  if (!lang) return null;
  return htmlCache.get(`${lang}\0${code}`) ?? null;
}

/**
 * Highlights a completed code block with Shiki (core + JS engine + CSS variables):
 * keeps full on-demand language coverage while eliminating 65 unused themes and Oniguruma WASM.
 */
export async function highlightCodeToHtml(code: string, rawLang: string): Promise<string | null> {
  const lang = resolveBundledLanguage(rawLang);
  if (!lang) return null;

  const cacheKey = `${lang}\0${code}`;
  const cached = htmlCache.get(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const highlighter = await getHighlighterInstance();
    if (!loadedLangs.has(lang)) {
      const loader = bundledLanguages[lang];
      if (!loader) return null;
      await highlighter.loadLanguage(loader);
      loadedLangs.add(lang);
    }
    const html = highlighter.codeToHtml(code, {
      lang,
      theme: 'study-vars',
    });
    if (htmlCache.size > 240) {
      const firstKey = htmlCache.keys().next().value;
      if (firstKey !== undefined) htmlCache.delete(firstKey);
    }
    htmlCache.set(cacheKey, html);
    return html;
  } catch {
    return null;
  }
}
