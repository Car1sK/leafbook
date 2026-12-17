import type { NextFunction, Request, Response } from 'express';

export function localResponseHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.set({
    'Content-Security-Policy': "frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'same-origin',
  });
  next();
}

export function buildLoopbackAllowlist(serverPort: number, extraPorts: number[] = []): Set<string> {
  const hosts = new Set<string>();
  for (const port of [serverPort, ...extraPorts]) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    for (const name of ['127.0.0.1', 'localhost']) {
      hosts.add(name + ':' + port);
      if (port === 80) hosts.add(name);
    }
  }
  return hosts;
}

// Vite 保留原始 Host。每次只信任当前页面的来源，不能让两个本机端口互相读写。
export function createLocalApiGuard(allowedHosts: ReadonlySet<string>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.set('Cache-Control', 'no-store');
    const reject = (code: string) => {
      res.status(403).json({ error: { code, message: '请从本机的 LeafBook 页面访问。', retryable: false } });
    };
    const host = (req.headers.host ?? '').toLowerCase();
    if (!allowedHosts.has(host)) return reject('forbidden_host');

    const site = req.get('sec-fetch-site')?.toLowerCase();
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (site !== undefined && site !== 'same-origin' && !(read && site === 'none')) {
      return reject('forbidden_cross_site');
    }

    const expected = new URL('http://' + host).origin;
    const { origin, referer } = req.headers;
    if (origin !== undefined && origin.toLowerCase() !== expected) return reject('forbidden_origin');
    if (referer !== undefined) {
      const ref = URL.parse(referer);
      if (ref?.protocol !== 'http:' || ref.origin !== expected || ref.username || ref.password) {
        return reject('forbidden_referer');
      }
    }
    next();
  };
}

// Express 的默认错误页可能包含请求原文、路径和堆栈。这里只转换尚未响应的中间件错误。
export function apiRequestError(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) return next(error);
  const status = error instanceof Error && 'status' in error ? error.status : undefined;
  const send = (status: number, code: string, message: string) => {
    res.status(status).json({ error: { code, message, retryable: false } });
  };
  switch (status) {
    case 400:
      return send(400, 'bad_request', '无法读取请求，请检查地址和内容格式。');
    case 413:
      return send(413, 'payload_too_large', '提交内容过大，请缩小后重试。');
    case 415:
      return send(415, 'unsupported_media_type', '不支持这种内容格式或编码。');
    default: {
      const explicit = typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599;
      return send(explicit ? status : 500, 'request_failed', '处理请求时出错，请稍后再试。');
    }
  }
}
