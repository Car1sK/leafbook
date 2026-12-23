import type { RootContent } from 'mdast';
import { json } from 'node:stream/consumers';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { z } from 'zod';
import { uiText } from '../languages.js';
import type { UpdateAsset, UpdateStatus } from '../shared/updates.js';
import { fetchPublic, responseBytes } from './update-fetch.js';

const repo = 'Car1sK/leafbook';
const api = 'https://api.github.com/repos/' + repo + '/releases/latest';
export const releases = 'https://github.com/' + repo + '/releases';

const versionSchema = z
  .string()
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
  .refine((s) => s.split('.').every((part) => Number.isSafeInteger(Number(part))));
const releaseSchema = z.object({
  tag_name: z
    .string()
    .startsWith('v')
    .transform((tag) => tag.slice(1))
    .pipe(versionSchema),
  draft: z.literal(false),
  prerelease: z.literal(false),
  body: z.string().nullish(),
  assets: z.array(z.unknown()),
});
const assetSchema = z.object({
  name: z.string(),
  size: z
    .int()
    .positive()
    .max(512 * 1024 * 1024),
  digest: z.string().regex(/^sha256:[0-9a-fA-F]{64}$/),
  browser_download_url: z.string().optional(),
  state: z.literal('uploaded').optional(),
});

function summaries(body: string) {
  const plain = (node: RootContent): string => {
    if ('children' in node) return node.children.map(plain).join(node.type === 'list' ? '\n' : '');
    if (node.type === 'break') return '\n';
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') return node.value;
    return '';
  };
  // Older releases start in Chinese and switch at a Markdown "English" heading.
  // Keep code blocks and quoted examples out of the section detection.
  const sections: Record<'intro' | 'zh' | 'en', string[]> = { intro: [], zh: [], en: [] };
  const nodes = fromMarkdown(body.slice(0, 8192)).children
    .map(node => ({ type: node.type, text: plain(node) })).filter(node => node.text);
  let section: keyof typeof sections = 'intro';
  for (const { type, text } of nodes) {
    if (type === 'heading' && /^(?:English|EN)$/i.test(text.trim())) section = 'en';
    else if (type === 'heading' && /^(?:简体中文|中文|zh-CN)$/i.test(text.trim())) section = 'zh';
    else sections[section].push(text);
  }
  const intro = sections.intro.join('\n').trim();
  const zh = sections.zh.join('\n').trim();
  const en = sections.en.join('\n').trim();
  // Changelog entries also pair Chinese and English paragraphs or bullets without headings.
  if (!zh && !en) {
    const blocks = nodes.flatMap(({ type, text }) => {
      if (type === 'code') return [{ text, lang: 'both' }];
      return text.split('\n').map(line => ({
        text: line,
        lang: /\p{Script=Han}/u.test(line) ? 'zh' : /[a-z]+\s+[a-z]+/i.test(line) ? 'en' : 'both',
      }));
    });
    if (blocks.some(b => b.lang === 'zh') && blocks.some(b => b.lang === 'en')) {
      return {
        zh: blocks.filter(b => b.lang !== 'en').map(b => b.text).join('\n').trim(),
        en: blocks.filter(b => b.lang !== 'zh').map(b => b.text).join('\n').trim(),
      };
    }
  }
  return { zh: zh || intro || en, en: en || intro || zh };
}

function newer(version: string, current: string) {
  const installed = versionSchema.parse(current).split('.').map(Number);
  for (const [index, part] of version.split('.').entries()) {
    const diff = Number(part) - installed[index]!;
    if (diff) return diff > 0;
  }
  return false;
}

export function assetUrl(version: string, filename: string) {
  return releases + '/download/v' + version + '/' + filename;
}

type LocalVersion = Pick<UpdateStatus, 'currentVersion' | 'platform' | 'arch'>;

function formats(platform: string, arch: string): [string, UpdateAsset['format']][] {
  if (arch !== 'x64' && arch !== 'arm64') return [];
  if (platform === 'win32' && arch === 'x64') return [['Windows-x64-Setup.exe', 'exe']];
  if (platform === 'darwin') return [['macOS-universal.pkg', 'pkg']];
  if (platform !== 'linux') return [];
  return arch === 'x64'
    ? [
        ['Linux-amd64.deb', 'deb'],
        ['Linux-x86_64.rpm', 'rpm'],
      ]
    : [
        ['Linux-arm64.deb', 'deb'],
        ['Linux-aarch64.rpm', 'rpm'],
      ];
}

function installers(values: unknown[], version: string, { platform, arch }: LocalVersion): UpdateAsset[] {
  const assets: UpdateAsset[] = [];
  for (const [suffix, format] of formats(platform, arch)) {
    const filename = 'LeafBook-' + version + '-' + suffix;
    const matches = values.filter((v) => v && typeof v === 'object' && 'name' in v && v.name === filename);
    if (matches.length !== 1) continue;
    const { data } = assetSchema.safeParse(matches[0]);
    if (!data) continue;
    if (data.browser_download_url !== undefined && data.browser_download_url !== assetUrl(version, filename))
      continue;
    assets.push({ filename, format, size: data.size, sha256: data.digest.slice(7).toLowerCase() });
  }
  return assets;
}

// Concurrent checks share a single fetch. Pick the summary only when serving a particular request.
export async function loadRelease(
  request: typeof fetch,
  local: LocalVersion,
  signal: AbortSignal,
) {
  const response = await fetchPublic(request, api, signal, 'application/vnd.github+json');
  const release = releaseSchema.parse(await json(responseBytes(response, signal, 512 * 1024)));
  const latestVersion = release.tag_name;
  const updateAvailable = newer(latestVersion, local.currentVersion);
  const notes = summaries(release.body ?? '');
  const status = {
    ...local,
    latestVersion,
    updateAvailable,
    checkedAt: new Date().toISOString(),
    githubReleaseUrl: releases + '/tag/v' + latestVersion,
    assets: updateAvailable ? installers(release.assets, latestVersion, local) : [],
  };
  return (): UpdateStatus => ({ ...status, summary: uiText(notes.zh, notes.en) });
}

export async function checkRelease(request: typeof fetch, local: LocalVersion, signal: AbortSignal): Promise<UpdateStatus> {
  const current = await loadRelease(request, local, signal);
  return current();
}
