import type { Express, Response } from 'express';
import type { CreateAppOptions } from '../app.js';
import { chapterSources, discoverAuthoritativeSources } from '../ai/source-discovery.js';
import { loginUnavailable } from '../ai/provider.js';
import { availableSearch, keySearchSchema, searchUpdateSchema, selectedSearch } from '../ai/web-search.js';
import { sourceSummary } from '../storage/source-library.js';
import { MAX_AUTO_SOURCES_PER_BOOK, MAX_SOURCE_REFS } from '../source-limits.js';

export function mountSourceSearch(
  app: Express, options: CreateAppOptions, sendError: (res: Response, err: unknown) => void,
): void {
  const { settingsStore, aiProvider, bookStore } = options;
  app.get('/api/settings/search', async (_req, res) => {
    try { res.json(availableSearch(await settingsStore.getSearchConfig(), aiProvider)); }
    catch (error) { sendError(res, error); }
  });
  app.put('/api/settings/search', async (req, res) => {
    try {
      const body = searchUpdateSchema.parse(req.body);
      if (body.provider === 'chatgpt') {
        if (aiProvider.loginAvailable === false) throw loginUnavailable();
        const { session } = (await aiProvider.getPublicSettings()).chatgpt;
        if (session.status !== 'connected' || !session.sharing) throw new Error('请先连接 ChatGPT 并开启额度共享。');
      }
      res.json(await settingsStore.updateSearch(body));
    } catch (error) { sendError(res, error); }
  });
  app.delete('/api/settings/search/:provider', async (req, res) => {
    try { res.json(availableSearch(await settingsStore.deleteSearchKey(keySearchSchema.parse(req.params.provider)), aiProvider)); }
    catch (error) { sendError(res, error); }
  });

  app.post('/api/books/:bookId/chapters/:chapterId/supplement', async (req, res) => {
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    try {
      const { bookId, chapterId } = req.params;
      const existing = await bookStore.getBook(bookId, 'summary');
      const chapter = existing?.chapters.find(c => c.id === chapterId);
      if (!existing || !chapter) throw new Error('找不到对应的章节。');
      const sources = existing.sources ?? [];
      const bound = new Set(chapter.sourceRefs);
      if (bound.size >= MAX_SOURCE_REFS) throw new Error('本章资料已满，请先调整已选资料。');
      if (sources.filter(s => s.provenance?.startsWith('auto-')).length >= MAX_AUTO_SOURCES_PER_BOOK &&
          !sources.some(s => s.provenance === 'auto-primary' && !bound.has(s.id))) {
        throw new Error('本书已达到自动资料上限，请先在资料管理中调整。');
      }
      await options.proxyManager?.refresh();
      const discover = options.discoverSourcesImpl ?? discoverAuthoritativeSources;
      const result = await discover({
        title: [chapter.title, existing.title].join(' · ').slice(0, 180),
        aiProvider, primaryOnly: true, signal: controller.signal,
        supplementalSearch: await selectedSearch(settingsStore, aiProvider, options.searchFetchImpl),
        excludeUrls: sources.filter(s => bound.has(s.id) && s.kind === 'url' && !!s.origin).map(s => s.origin!),
      });
      if (controller.signal.aborted) return;
      const relevant = chapterSources(result.candidates, chapter.title, existing.title);
      const { book, attached } = await bookStore.supplementChapter(bookId, chapterId, chapter.title, relevant);
      const updated = book.chapters.find(c => c.id === chapterId)!;
      const notice = attached.length ? result.notice :
        (result.notice?.includes('搜索服务') ? result.notice : '暂未找到新的、可核实的官方资料。现有资料保持不变。');
      res.json({
        sources: book.sources?.filter(s => attached.includes(s.id)).map(sourceSummary) ?? [],
        sourceRefs: updated.sourceRefs ?? [], updatedAt: book.updatedAt, notice,
      });
    } catch (error) {
      if (!controller.signal.aborted) sendError(res, error);
    } finally { res.off('close', onClose); }
  });
}
