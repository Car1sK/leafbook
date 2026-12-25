import { createHash, randomUUID } from 'node:crypto';
import { classifyAuthorityUrl, discoverAuthoritativeSources } from '../ai/source-discovery.js';
import { selectedSearch } from '../ai/web-search.js';
import { Router, type Express, type Response, type Request } from 'express';
import { z } from 'zod';
import { listRecentCodexThreads, readCodexConversation } from '../ai/codex-reader.js';
import { previewMemory, readMemoryPreview } from '../ai/companion-memory.js';
import { companionSearch, passageFor, rankSources } from '../ai/companion-sources.js';
import { recentTopics, repeatsMethod, repeatsTopic } from '../ai/companion-novelty.js';
import {
  analyzeExcerpt,
  checkMethod,
  explainPoint,
  previewMessages,
  readPastedText,
  redact,
  sendToTarget,
  targetTicket,
} from '../ai/companion.js';
import { Companions } from '../storage/companions.js';
import { CompanionError, maxExcerpt, memoryLimit, type CompanionSource } from '../shared/companion.js';
import { isLanguage, languageOf, studyText, type Language } from '../shared/language.js';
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
  z.strictObject({
    source: z.literal('codex'),
    threadId: uid,
    projectId: uid.optional(),
    after: marker.optional(),
  }),
]);
const memoryPreview = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('codex') }),
  z.strictObject({ source: z.literal('text'), text: z.string().trim().min(1).max(100_000) }),
]);
const note = clean(480).refine((v) => !v.includes('\n') && previewMemory(v).redactions === 0);
const analysis = z
  .strictObject({
    referenceId: uid.optional(),
    memory: z.array(note).max(memoryLimit).optional(),
    expandOnly: z.boolean().optional(),
    avoid: z
      .array(z.strictObject({ method: clean(96), application: clean(200) }))
      .max(8)
      .optional(),
    depth: z.enum(['auto', 'simple', 'direct']).optional(),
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
      .max(100),
  })
  .refine(
    (v) =>
      v.messages.length > 0 || (v.expandOnly && !!v.memory?.length && !v.threadId && !v.after && !v.through),
  );
function reject(res: Response, error: CompanionError, status = 400) {
  // Only localize the error. This header never determines what the model writes.
  const message =
    res.req.get('x-leafbook-language') === 'en'
      ? (error.english ??
        'Couldn’t read this Codex chat. Check the ID and your Codex installation, or paste the chat.')
      : error.message;
  res.status(status).json({ error: { code: error.code, message } });
}
const linkChanged = () =>
  new CompanionError(
    '已解除关联或读取进度已改变，请刷新后再试。',
    'The chat was unlinked or the reading position changed. Refresh and try again.',
  );

export function mountCompanion(app: Express, options: CreateAppOptions) {
  const { bookStore, aiProvider, settingsStore, proxyManager } = options;
  const references = new Map<string, { source: CompanionSource; expires: number }>();
  function selectedReference(id?: string) {
    if (!id) return;
    const entry = references.get(id);
    if (!entry || entry.expires <= Date.now())
      throw new CompanionError('所选资料已过期，请重新查找。', 'That source expired. Look it up again.');
    return entry.source;
  }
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
          return reject(
            res,
            new CompanionError('请求超时，请缩短片段后重试。', 'Request timed out. Try a shorter excerpt.'),
            504,
          );
        if (e instanceof z.ZodError)
          return reject(
            res,
            new CompanionError(
              '请检查所选文字、会话编号和敏感信息，超长片段请拆开。',
              'Check the selected text and chat ID. Remove sensitive information and split long excerpts.',
            ),
          );
        if (e instanceof Error && 'code' in e && e.code === 'connection_changed')
          return reject(res, CompanionError.connectionChanged());
        reject(
          res,
          e instanceof CompanionError
            ? e
            : new CompanionError(
                '伴学请求未完成。请检查模型连接和输入，再试一次。',
                'The request failed. Check your model connection and input, then try again.',
              ),
        );
      }
    };
  }
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (
      req.get('x-leafbook-companion') !== '1' ||
      (req.method !== 'GET' &&
        (req.get('origin') !== 'http://' + req.get('host') || !req.is('application/json')))
    ) {
      return reject(
        res,
        new CompanionError('请从本机 LeafBook 打开伴学。', 'Open Learn by doing in LeafBook on this device.'),
        403,
      );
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
    '/recent',
    route(async (req, signal) => {
      z.strictObject({}).parse(req.body);
      return { threads: await listRecentCodexThreads(signal) };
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
    '/references',
    route(async (req, signal) => {
      const { query } = z
        .strictObject({ query: clean(90).regex(/^[\p{L}\p{M}\p{N} .+#()（）_-]+$/u) })
        .parse(req.body);
      await proxyManager?.refresh().catch(() => undefined);
      const discover = options.discoverSourcesImpl ?? discoverAuthoritativeSources;
      const { candidates } = await discover({
        title: query,
        signal,
        supplementalSearch: companionSearch(
          await selectedSearch(settingsStore, aiProvider, options.searchFetchImpl),
        ),
      });
      signal.throwIfAborted();
      const sources = [];
      for (const page of rankSources(candidates, query)) {
        if (!classifyAuthorityUrl(page.url) || !page.url.startsWith('https://')) continue;
        const excerpt = redact(passageFor(page.content, query));
        if (!excerpt) continue;
        const source = { title: redact(page.title).slice(0, 140), url: page.url, excerpt };
        const id = randomUUID();
        while (references.size >= 48) references.delete(references.keys().next().value!);
        references.set(id, { source, expires: Date.now() + 30 * 60_000 });
        sources.push({ id, ...source });
        if (sources.length === 4) break;
      }
      return { sources };
    }),
  );
  router.post(
    '/memory',
    route(async (req, signal) => {
      const input = memoryPreview.parse(req.body);
      try {
        return input.source === 'codex' ? await readMemoryPreview(signal) : previewMemory(input.text);
      } catch (error) {
        if (signal.aborted) throw error;
        throw new CompanionError(
          error instanceof CompanionError ? error.message : '记忆摘要读取失败，请直接粘贴。',
          'Couldn’t read the local memory summary. Paste the relevant notes instead.',
        );
      }
    }),
  );
  router.post(
    '/analyze',
    route(async (req, signal, store) => {
      const {
        projectId,
        title,
        focus = '',
        messages,
        threadId,
        ticket,
        after,
        through,
        explanationLanguage,
        memory = [],
        depth = 'auto',
        expandOnly = false,
        avoid = [],
        referenceId,
      } = analysis.parse(req.body);
      const reference = selectedReference(referenceId);
      if (messages.reduce((total, m) => total + m.text.length, 0) > maxExcerpt)
        throw new CompanionError(
          '选择的内容太长，请取消一些段落。',
          'Too much text selected. Deselect a few messages.',
        );
      const project = projectId ? store.find(projectId, explanationLanguage) : undefined;
      const study = project ?? { explanationLanguage };
      const lang = languageOf(study);
      if (threadId && project?.links.find((l) => l.threadId === threadId)?.lastMessage !== after)
        throw linkChanged();
      // Chinese keeps the original fingerprint so old excerpts never need to be sent again.
      const parts = [
        focus,
        ...messages.map((m) => [m.role, m.text.replaceAll('〔Redacted〕', '〔已遮盖〕')]),
      ];
      if (memory.length || depth !== 'auto' || expandOnly)
        parts.push(['context', depth, String(expandOnly), ...memory]);
      if (avoid.length) parts.push(['avoid', JSON.stringify(avoid)]);
      if (reference) parts.push(['source', reference.url, reference.excerpt]);
      const hash = createHash('sha256')
        .update(JSON.stringify(lang === 'zh-CN' ? parts : [lang, ...parts]))
        .digest('hex');
      // Advance past *all* previewed messages, including the ones the reader excluded.
      const link = threadId ? { threadId, lastMessage: through ?? messages.at(-1)!.id } : undefined;
      const prior = projectId ? store.prior(projectId, hash) : undefined;
      if (prior) return store.save(projectId, '', hash, prior.insight, link, after, lang);
      const key = (projectId ?? 'new') + hash;
      if (active.has(key))
        throw new CompanionError(
          '同一段对话正在分析，请稍候。',
          'This excerpt is already being analyzed. Please wait.',
        );
      active.add(key);
      try {
        const result = await analyzeExcerpt(
          sendToTarget(aiProvider, ticket, signal),
          messages,
          focus,
          study,
          { memory, depth, expandOnly, avoid: recentTopics(avoid), source: reference },
        );
        signal.throwIfAborted();
        const primary = result.point;
        const expansion = result.related ?? (primary?.kind === 'expansion' ? primary : undefined);
        const previous = projectId && expansion ? store.topics(projectId) : [];
        if (primary?.kind === 'discovery') previous.push(primary);
        const duplicate = !!expansion && repeatsTopic(expansion, previous);
        const point = duplicate && primary?.kind === 'expansion' ? null : primary;
        if (!point && (expandOnly || duplicate)) {
          if (!projectId)
            throw new CompanionError(
              '这次没有找到新方向。所选内容仍在，可以直接补充背景再试。',
              'No new direction this time. Your selection is still here. Try adding some context.',
              'no_direction',
            );
          const project = store.find(projectId, lang);
          return { project, entry: null, reused: false, skipped: duplicate ? 'duplicate' : result.skipped };
        }
        return {
          ...store.save(
            projectId,
            title ?? '',
            hash,
            point,
            link,
            after,
            lang,
            duplicate ? undefined : result.related,
          ),
          skipped: duplicate ? 'duplicate' : result.skipped,
        };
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
    '/projects/:id/entries/:entry/explore',
    route(async (req, signal, store) => {
      const id = uid.parse(req.params.id);
      const data = z.strictObject({ ticket, explanationLanguage: language.optional() }).parse(req.body);
      const project = store.find(id, data.explanationLanguage);
      const origin = store.getEntry(id, uid.parse(req.params.entry));
      const point = origin.insight!;
      const topic = 'method' in point ? { method: point.method, application: point.application } : undefined;
      // Only reuse the visible quote and purpose. This action cannot read a chat,
      // reopen a memory file, advance a cursor, or include another entry.
      const excerpt = point.quote || topic?.application;
      if (!excerpt) throw new CompanionError('请先选择一段对话。', 'Choose an excerpt first.');
      const messages = [{ id: 'quote', role: point.quote ? point.role : ('text' as const), text: excerpt }];
      if ('assistantQuote' in point && point.assistantQuote)
        messages.push({ id: 'reply', role: 'assistant', text: point.assistantQuote });
      const basedOn = point.kind === 'expansion' ? (point.basedOn ?? origin.pair ?? origin.id) : origin.id;
      const methods = store.methodsInRound(id, basedOn);
      const key = 'explore:' + id + ':' + basedOn;
      if (active.has(key)) throw new CompanionError('正在寻找新方向。', 'Already exploring this idea.');
      active.add(key);
      try {
        const focus =
          studyText(
            project,
            '从这项工作找一个不同的新用途或方法。',
            'Find a different use or approach for this work.',
          ) +
          ' ' +
          (topic?.application ?? point.title);
        const { point: idea } = await analyzeExcerpt(
          sendToTarget(aiProvider, data.ticket, signal),
          messages,
          focus,
          project,
          { expandOnly: true, avoid: topic ? [topic] : [], excludedMethods: methods },
        );
        signal.throwIfAborted();
        const lang = languageOf(project);
        const current = store.find(id, lang);
        const previous = store.topics(id);
        if (topic) previous.push(topic);
        if (
          idea?.kind !== 'expansion' ||
          repeatsMethod(idea.method, methods) ||
          repeatsTopic(idea, previous)
        ) {
          return { project: current, entry: null, reused: false, skipped: idea ? 'duplicate' : undefined };
        }
        return store.save(
          id,
          '',
          'alternate/' + randomUUID(),
          { ...idea, basedOn },
          undefined,
          undefined,
          lang,
        );
      } finally {
        active.delete(key);
      }
    }),
  );
  router.post(
    '/projects/:id/entries/:entry/ask',
    route(async (req, signal, store) => {
      const id = uid.parse(req.params.id),
        entryId = uid.parse(req.params.entry);
      const data = z
        .strictObject({
          ticket,
          question: clean(500),
          referenceId: uid.optional(),
          explanationLanguage: language.optional(),
        })
        .parse(req.body);
      const project = store.find(id, data.explanationLanguage);
      const current = store.getEntry(id, entryId);
      const source = selectedReference(data.referenceId);
      const send = sendToTarget(aiProvider, data.ticket, signal);
      const feedback = source
        ? await checkMethod(send, current.insight!, source, data.question, project)
        : { answer: await explainPoint(send, current.insight!, data.question, project) };
      signal.throwIfAborted();
      store.find(id, languageOf(project));
      return { entry: store.append(id, entryId, { question: data.question, ...feedback }) };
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
