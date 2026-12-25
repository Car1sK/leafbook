import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { publishEndpoint } from '../src/launch.js';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

const move = vi.mocked(rename);
const filename = '.study-book-server.json';
const before = JSON.stringify({ instanceId: 'previous', port: 4321 });
let dir: string;
let target: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'leafbook-endpoint-'));
  target = join(dir, filename);
  await writeFile(target, before);
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  move.mockReset();
  await rm(dir, { recursive: true, force: true });
});

const blocked = (code: string) => Object.assign(new Error('rename'), { code });

it('Windows 读者短暂占用地址文件时，旧地址保持完整，释放后同一临时文件完成替换', async () => {
  move.mockImplementationOnce(async () => {
    expect(await readFile(target, 'utf8')).toBe(before);
    throw blocked('EPERM');
  }).mockRejectedValueOnce(blocked('EBUSY'));
  await publishEndpoint(dir, 4322, 'next');
  expect(move).toHaveBeenCalledTimes(3);
  expect(new Set(move.mock.calls.map(([src]) => src)).size).toBe(1);
  expect(JSON.parse(await readFile(target, 'utf8'))).toMatchObject({ instanceId: 'next', port: 4322 });
  expect(await readdir(dir)).toEqual([filename]);
});

it('Windows 持续占用时明确报错，保留原地址并清理临时文件', async () => {
  const failure = blocked('EPERM');
  move.mockRejectedValue(failure);
  await expect(publishEndpoint(dir, 4322, 'next')).rejects.toBe(failure);
  expect(move.mock.calls.length).toBeGreaterThan(1);
  expect(move.mock.calls.length).toBeLessThan(10);
  expect(await readFile(target, 'utf8')).toBe(before);
  expect(await readdir(dir)).toEqual([filename]);
});

it.each([['linux', 'EPERM'], ['darwin', 'EBUSY'], ['win32', 'ENOSPC']])(
  '非 Windows 占用错误不重试（%s %s）',
  async (platform, code) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
    const failure = blocked(code);
    move.mockRejectedValue(failure);
    await expect(publishEndpoint(dir, 4322, 'next')).rejects.toBe(failure);
    expect(move).toHaveBeenCalledTimes(1);
    expect(await readFile(target, 'utf8')).toBe(before);
  },
);
