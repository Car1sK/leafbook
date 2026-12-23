import { createHash } from 'node:crypto';
import { Router, type Express, type Response, type Request } from 'express';
import { z } from 'zod';
import { readCodexConversation } from '../ai/codex-reader.js';
import {
  analyzeExcerpt,
  explainPoint,
  previewMessages,
  readPastedText,
  redact,
  sendToTarget,
  targetTicket,
} from '../ai/companion.js';
import { Companions } from '../storage/companions.js';
import { CompanionError, maxExcerpt } from '../shared/companion.js';
import { isLanguage, languageOf, type Language } from '../shared/language.js';
import type { CreateAppOptions } from '../app.js';

const uid = z.string().uuid();
const marker = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const ticket = z.string().regex(/^[a-f0-9]{64}$/);
const language = z.custom<Language>(isLanguage);
const clean = (size: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(size)
    .refine((v) => redact(v) === v);
const preview = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('text'), text: z.string().trim().min(1).max(100_000) }),
  z.strictObject({ source: z.literal('codex'), threadId: uid, projectId: uid.optional(), after: marker.optional() }),
]);
const analysis = z.strictObject({
  ticket,
  projectId: uid.optional(),
  explanationLanguage: language.optional(),
  title: clean(80).optional(),
  threadId: uid.optional(),
  after: marker.optional(),
  through: marker.optional(),
  focus: clean(500).optional(),
  messages: z
    .array(
      z.strictObject({
        id: marker,
        role: z.enum(['user', 'assistant', 'text']),
        text: clean(maxExcerpt),
      }),
    )
    .min(1)
    .max(100),
});
function reject(res: Response, error: CompanionError, status = 400) {
  // Only localize the error. This header never determines what the model writes.
  const message = res.req.get('x-leafbook-language') === 'en'
    ? error.english ?? 'Couldn’t read this Codex chat. Check the ID and your Codex installation, or paste the chat.'
    : error.message;
  res.status(status).json({ error: { code: error.code, message } });
}
const linkChanged = () => new CompanionError(
  '已解除关联或读取进度已改变，请刷新后再试。',
  'The chat was unlinked or the reading position changed. Refresh and try again.',
);

export function mountCompanion(app: Express, { bookStore, aiProvider }: CreateAppOptions) {
  const router = Router();
  const active = new Set<string>();
  let store: Companions | undefined;
  function route(fn: (req: Request, signal: AbortSignal, store: Companions) => unknown) {
    return async (req: Request, res: Response) => {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(100_000)]);
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      try {
        store ??= new Companions(bookStore.database);
        const value = await fn(req, signal, store);
        if (!res.destroyed) res.json(value);
      } catch (e) {
        if (res.destroyed) return;
        if (signal.aborted)
          return reject(res, new CompanionError('请求超时，请缩短片段后重试。', 'Request timed out. Try a shorter excerpt.'), 504);
        if (e instanceof z.ZodError)
          return reject(res, new CompanionError(
            '请检查所选文字、会话编号和敏感信息，超长片段请拆开。',
            'Check the selected text and chat ID. Remove sensitive information and split long excerpts.',
          ));
        if (e instanceof Error && 'code' in e && e.code === 'connection_changed')
          return reject(res, CompanionError.connectionChanged());
        reject(res, e instanceof CompanionError ? e : new CompanionError(
          '伴学请求未完成。请检查模型连接和输入，再试一次。',
          'The request failed. Check your model connection and input, then try again.',
        ));
      }
    };
  }
  router.use((req, res, next) => {
    if (
      req.get('x-leafbook-companion') !== '1' ||
      (req.method !== 'GET' && (req.get('origin') !== 'http://' + req.get('host') || !req.is('application/json')))
    ) {
      return reject(res, new CompanionError('请从本机 LeafBook 打开伴学。', 'Open Learn by doing in LeafBook on this device.'), 403);
    }
    next();
  });
  router.get(
    '/projects',
    route((_req, _signal, store) => ({ projects: store.list() })),
  );
  router.get(
    '/projects/:id',
    route((req, _signal, store) => {
      const p = store.find(uid.parse(req.params.id));
      return { project: p, entries: store.entries(p.id) };
    }),
  );
  router.patch(
    '/projects/:id',
    route((req, _signal, store) => {
      const { explanationLanguage } = z.strictObject({ explanationLanguage: language }).parse(req.body);
      return { project: store.setLanguage(uid.parse(req.params.id), explanationLanguage) };
    }),
  );
  router.get(
    '/destination',
    route(async () => {
      const { id, label } = await aiProvider.describeDestination();
      return { label, ticket: targetTicket(id) };
    }),
  );
  router.post(
    '/preview',
    route(async (req, signal, store) => {
      const input = preview.parse(req.body);
      if (input.source === 'text') return previewMessages(readPastedText(input.text));
      const requireCurrentLink = (id: string) => {
        if (!store.find(id).links.some((l) => l.threadId === input.threadId && l.lastMessage === input.after))
          throw linkChanged();
      };
      if (input.after && !input.projectId)
        throw new CompanionError('请选择已关联的项目。', 'Choose the project linked to this chat.');
      if (input.projectId) requireCurrentLink(input.projectId);
      const { messages, truncated } = await readCodexConversation(input.threadId, signal, input.after);
      if (input.projectId) requireCurrentLink(input.projectId);
      return previewMessages(messages, truncated);
    }),
  );
  router.post(
    '/analyze',
    route(async (req, signal, store) => {
      const { projectId, title, focus = '', messages, threadId, ticket, after, through, explanationLanguage } =
        analysis.parse(req.body);
      if (messages.reduce((total, m) => total + m.text.length, 0) > maxExcerpt)
        throw new CompanionError('选择的内容太长，请取消一些段落。', 'Too much text selected. Deselect a few messages.');
      const project = projectId ? store.find(projectId, explanationLanguage) : undefined;
      const study = project ?? { explanationLanguage };
      const lang = languageOf(study);
      if (threadId && project?.links.find((l) => l.threadId === threadId)?.lastMessage !== after)
        throw linkChanged();
      // Chinese keeps the original fingerprint so old excerpts never need to be sent again.
      const parts = [focus, ...messages.map((m) => [m.role, m.text.replaceAll('〔Redacted〕', '〔已遮盖〕')])];
      const hash = createHash('sha256')
        .update(JSON.stringify(lang === 'zh-CN' ? parts : [lang, ...parts]))
        .digest('hex');
      // Advance past *all* previewed messages, including the ones the reader excluded.
      const link = threadId ? { threadId, lastMessage: through ?? messages.at(-1)!.id } : undefined;
      const prior = projectId ? store.prior(projectId, hash) : undefined;
      if (prior) return store.save(projectId, '', hash, prior.insight, link, after, lang);
      const key = (projectId ?? 'new') + hash;
      if (active.has(key))
        throw new CompanionError('同一段对话正在分析，请稍候。', 'This excerpt is already being analyzed. Please wait.');
      active.add(key);
      try {
        const point = await analyzeExcerpt(sendToTarget(aiProvider, ticket, signal), messages, focus, study);
        signal.throwIfAborted();
        return store.save(projectId, title ?? '', hash, point, link, after, lang);
      } finally {
        active.delete(key);
      }
    }),
  );
  router.patch(
    '/projects/:id/entries/:entry',
    route((req, _signal, store) => {
      const { state } = z.strictObject({ state: z.enum(['open', 'learned', 'dismissed']) }).parse(req.body);
      return { entry: store.setState(uid.parse(req.params.id), uid.parse(req.params.entry), state) };
    }),
  );
  router.post(
    '/projects/:id/entries/:entry/ask',
    route(async (req, signal, store) => {
      const id = uid.parse(req.params.id),
        entryId = uid.parse(req.params.entry);
      const data = z.strictObject({ ticket, question: clean(500), explanationLanguage: language.optional() }).parse(req.body);
      const project = store.find(id, data.explanationLanguage);
      const current = store.getEntry(id, entryId);
      const answer = await explainPoint(
        sendToTarget(aiProvider, data.ticket, signal),
        current.insight!,
        data.question,
        project,
      );
      signal.throwIfAborted();
      store.find(id, languageOf(project));
      return { entry: store.append(id, entryId, data.question, answer) };
    }),
  );
  router.delete(
    '/projects/:id/links/:thread',
    route((req, _signal, store) => ({
      project: store.unlink(uid.parse(req.params.id), uid.parse(req.params.thread)),
    })),
  );
  router.delete(
    '/projects/:id',
    route((req, _signal, store) => {
      store.delete(uid.parse(req.params.id));
      return { ok: true };
    }),
  );
  app.use('/api/companion', router);
}
