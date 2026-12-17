import express, { type Express, type Response } from 'express';
import type { AIProviderManager } from '../ai/provider.js';
import { componentInfo, LOGIN_FILE_HINT, readLoginFile, requireLoginSupport, verifyLoginBytes } from '../ai/account-install.js';

export function mountComponentInstall(
  app: Express,
  provider: AIProviderManager,
  fail: (res: Response, error: unknown) => void,
) {
  const route = '/api/components/chatgpt';
  const readComponent = express.raw({ type: 'application/octet-stream', inflate: false, limit: componentInfo.size });
  app.post(
    [route, route + '/enable'],
    (req, res, next) => {
      // Only an explicit request from the same local app may install this exact release.
      if (req.get('x-study-book-install') !== 'chatgpt' || req.get('origin') !== 'http://' + req.get('host')) {
        res.status(403).json({ error: { code: 'install_origin', message: '请从本机的连接设置安装组件。' } });
        return;
      }
      if (req.path === route && !req.is('application/octet-stream')) {
        res.status(415).json({ error: { code: 'install_file', message: '请直接选择下载的登录组件文件。' } });
        return;
      }
      next();
    },
    (req, res, next) => readComponent(req, res, error => {
      if (error?.status === 413) {
        res.status(413).json({ error: { code: 'install_file', message: LOGIN_FILE_HINT, retryable: false } });
        return;
      }
      next(error);
    }),
    async (req, res) => {
      try {
        const restoring = req.path === route + '/enable';
        if (restoring) requireLoginSupport();
        const bytes = restoring ? readLoginFile(undefined, 'activate').bytes : req.body;
        if (!Buffer.isBuffer(bytes)) {
          throw new Error(restoring ? '已保存的组件无法通过校验，请重新下载。' : '请选择登录组件文件。');
        }
        verifyLoginBytes(bytes);
        requireLoginSupport();
        res.json(await provider.installLogin(bytes));
      } catch (error) {
        fail(res, error);
      }
    },
  );
}
