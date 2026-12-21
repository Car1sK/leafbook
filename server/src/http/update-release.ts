import type { RootContent } from 'mdast';
import { json } from 'node:stream/consumers';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { z } from 'zod';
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

function summary(body = '') {
  const plain = (node: RootContent): string => {
    if ('children' in node) return node.children.map(plain).join(node.type === 'list' ? '\n' : '');
    if (node.type === 'break') return '\n';
    if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') return node.value;
    return '';
  };
  return fromMarkdown(body.slice(0, 8192)).children.map(plain).filter(Boolean).join('\n').trim();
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

export async function checkRelease(
  request: typeof fetch,
  local: LocalVersion,
  signal: AbortSignal,
): Promise<UpdateStatus> {
  const response = await fetchPublic(request, api, signal, 'application/vnd.github+json');
  const release = releaseSchema.parse(await json(responseBytes(response, signal, 512 * 1024)));
  const latestVersion = release.tag_name;
  const updateAvailable = newer(latestVersion, local.currentVersion);
  return {
    ...local,
    latestVersion,
    updateAvailable,
    checkedAt: new Date().toISOString(),
    githubReleaseUrl: releases + '/tag/v' + latestVersion,
    summary: summary(release.body ?? ''),
    assets: updateAvailable ? installers(release.assets, latestVersion, local) : [],
  };
}
