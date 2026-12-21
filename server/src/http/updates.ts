import { readFileSync } from 'node:fs';
import express, { type Express, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import type { UpdateDownloadRequest, UpdateStatus } from '../shared/updates.js';
import { sendInstaller } from './update-download.js';
import { checkRelease, releases } from './update-release.js';

export interface UpdateOptions {
  fetch?: typeof fetch;
  version?: string;
  platform?: string;
  arch?: string;
  checkTimeoutMs?: number;
  downloadTimeoutMs?: number;
  downloadIdleMs?: number;
}

const downloadSchema: z.ZodType<UpdateDownloadRequest> = z.strictObject({
  version: z.string(),
  filename: z.string(),
  source: z.enum(['github', 'mirror']),
});

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message, retryable: status >= 500 } });
}

function requireAction(action: 'check' | 'download'): RequestHandler {
  return (req, res, next) => {
    if (req.get('origin') !== 'http://' + req.get('host') || req.get('x-leafbook-update') !== action) {
      return fail(res, 403, 'update_origin', '请从本机的 LeafBook 页面操作。');
    }
    next();
  };
}

// 与组件安装入口一样，在 createLocalApiGuard 之后、通用 JSON 解析之前挂载。
export function mountUpdates(app: Express, options: UpdateOptions = {}) {
  const request = options.fetch ?? globalThis.fetch;
  const local = {
    currentVersion:
      options.version ?? JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version,
    platform: options.platform ?? process.platform,
    arch: options.arch ?? process.arch,
  };
  let state: UpdateStatus = {
    ...local,
    latestVersion: null,
    updateAvailable: false,
    checkedAt: null,
    githubReleaseUrl: releases + '/latest',
    summary: '',
    assets: [],
  };

  let lastCheck: Promise<number> | undefined;
  let nextCheck = 0;
  async function refresh() {
    const timeout = AbortSignal.timeout(options.checkTimeoutMs ?? 12_000);
    try {
      state = await checkRelease(request, local, timeout);
      return 200;
    } catch {
      return timeout.aborted ? 504 : 502;
    } finally {
      nextCheck = Date.now() + 30_000;
    }
  }

  app.get('/api/updates', (_req, res) => res.json(state));
  app.post('/api/updates/check', requireAction('check'), async (_req, res) => {
    if (!lastCheck || Date.now() >= nextCheck) {
      nextCheck = Infinity;
      lastCheck = refresh();
    }
    const status = await lastCheck;
    if (status === 200) res.json(state);
    else fail(res, status, 'update_check', '暂时无法从 GitHub 确认最新版本，请稍后重试。');
  });

  let downloading: { received: number; total: number } | undefined;
  app.get('/api/updates/progress', (_req, res) => res.json(downloading ?? { received: 0, total: 0 }));
  const parse = express.json({ limit: 1024, inflate: false });
  app.post('/api/updates/download', requireAction('download'), parse, async (req, res) => {
    if (!req.is('application/json')) return fail(res, 415, 'update_type', '请选择要下载的安装包。');
    const { data } = downloadSchema.safeParse(req.body);
    if (!data || req.originalUrl.includes('?'))
      return fail(res, 400, 'update_request', '请选择有效的安装包和下载来源。');
    const asset = state.assets.find((item) => item.filename === data.filename);
    if (state.latestVersion !== data.version || !asset) {
      return fail(res, 409, 'update_mismatch', '未找到匹配的新版安装包，请重新检查更新。');
    }
    if (downloading) return fail(res, 409, 'update_busy', '正在下载安装包，请等待下载完成。');

    const client = new AbortController();
    const timeout = AbortSignal.timeout(options.downloadTimeoutMs ?? 60 * 60_000);
    const idle = new AbortController();
    const watchdog = setTimeout(() => idle.abort(), options.downloadIdleMs ?? 60_000);
    watchdog.unref();
    const signal = AbortSignal.any([client.signal, timeout, idle.signal]);
    res.once('close', () => {
      if (!res.writableFinished) client.abort();
    });
    const progress = { received: 0, total: asset.size };
    downloading = progress;
    const release = () => {
      if (downloading === progress) downloading = undefined;
    };
    res.once('finish', release);
    res.once('close', release);
    try {
      await sendInstaller(res, request, data.version, asset, data.source, signal, (n) => {
        progress.received += n;
        watchdog.refresh();
      });
    } catch {
      if (res.destroyed || res.headersSent) return;
      const timedOut = timeout.aborted || idle.signal.aborted;
      const message = timedOut ? '安装包下载超时。' : '安装包下载或校验失败。';
      const help = data.source === 'mirror' ? '请改用 GitHub 官方下载。' : '请尝试镜像下载或前往官方发布页。';
      fail(res, timedOut ? 504 : 502, 'update_download', message + help);
    } finally {
      clearTimeout(watchdog);
      release();
    }
  });
}
