import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { createApp, type CreateAppOptions } from '../src/app.js';
import type { StreamTextParams } from '../src/ai/provider.js';
import { BookStore } from '../src/storage/book-store.js';

async function exercise(switchConnection: boolean) {
  const dir = await mkdtemp(join(tmpdir(), 'leafbook-rewrite-'));
  const store = new BookStore(dir);
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    const origin = 'http://127.0.0.1:' + address.port;
    const calls: Array<{ rewrite: boolean; text: string }> = [];
    let receiver = 'one';
    const provider = {
      async streamText(p: StreamTextParams) {
        p.checkDestination!(receiver);
        const rewrite = p.instructions.includes('只改写检索问句');
        const text = p.messages.map((m) => m.content).join('\n');
        calls.push({ rewrite, text });
        if (rewrite && switchConnection) receiver = 'two';
        const value = rewrite
          ? JSON.stringify({
              queries: [
                {
                  id: 'Q1',
                  language: 'en',
                  question: 'How does a sand dune form?',
                  terms: ['sand dune'],
                },
              ],
            })
          : calls.length === 1
            ? '先看地形。'
            : '风减速后，沙粒沉积下来。[S1:p73]';
        p.onDelta?.(value);
        return {
          text: value,
          providerUsed: 'api-key',
          modelUsed: 'stub',
          usage: { inputTokens: rewrite ? 13 : 61, outputTokens: 5 },
        };
      },
    };
    server.on(
      'request',
      createApp({
        bookStore: store,
        aiProvider: provider,
        port: address.port,
      } as unknown as CreateAppOptions),
    );
    const b = await store.createBook({
      title: '不外发书名',
      learningMode: 'fast',
      overview: 'hidden',
      chapters: [{ title: '地形', summary: '私有摘要', keyConcepts: [] }],
    });
    const chapter = '/api/books/' + b.id + '/chapters/' + b.chapters[0]!.id;
    const post = async (path: string, body: unknown = {}) => {
      const r = await fetch(origin + chapter + path, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const events = (await r.text())
        .split('\n')
        .filter((x) => x.startsWith('data: '))
        .map((line) => JSON.parse(line.slice(6)));
      return events.at(-1);
    };
    const root = (await post('/generate')).node;
    const content = Array.from(
      { length: 105 },
      (_, i) =>
        '<!-- page:' +
        (i + 1) +
        ' -->\n' +
        (i === 72
          ? 'As dry wind slows, the sand dune grows by deposition of grains.'
          : 'Heavy rain carves channels through a wide region of the coastal plain. '.repeat(4)),
    ).join('\n');
    await store.addBookSource(b.id, {
      kind: 'file',
      title: 'confidential.pdf',
      content,
      meta: { docFormat: 'pdf', pageCount: 105 },
    });
    const question = '沙丘怎么形成的？';
    const result = await post('/nodes/' + root.id + '/ask', { role: 'leaf', question });
    expect(calls[1]?.rewrite).toBe(true);
    expect(JSON.parse(calls[1]!.text)).toEqual([{ id: 'Q1', question, languages: ['en'] }]);
    if (switchConnection) {
      expect(calls).toHaveLength(2);
      expect(result).toMatchObject({ type: 'error', code: 'connection_changed' });
      return;
    }
    expect(calls[2]!.text).toContain('sand dune grows');
    expect(calls[2]!.text).not.toContain('How does a sand dune form?');
    expect(result).toMatchObject({
      type: 'done',
      node: { citations: [{ tag: 'S1:p73' }], usage: { inputTokens: 74, outputTokens: 10 } },
    });
    const leaf = '/nodes/' + result.node.id;
    const retry = await post(leaf + '/retry');
    const turn = await post(leaf + '/turns', { question });
    const last = await post(leaf + '/turns/' + turn.node.turns[0].id + '/retry');
    for (const item of [retry, turn, last])
      expect(item).toMatchObject({ type: 'done', usage: { inputTokens: 74 } });
    expect(calls.filter((c) => c.rewrite)).toHaveLength(4);
    expect(calls.filter((c) => c.rewrite).every((c) => c.text === calls[1]!.text)).toBe(true);
    expect(JSON.stringify(await store.exportBackup(b.id))).not.toContain('How does a sand dune form?');
    const named = await post('/nodes/' + root.id + '/ask', {
      role: 'leaf',
      question: '只看 S1，' + question,
    });
    expect(named.node.citations.map((c: { tag: string }) => c.tag)).toEqual(['S1:p73']);
    const locators = calls.slice(-2);
    expect(locators[0]?.rewrite).toBe(true);
    expect(locators[0]?.text).not.toContain('S1');
    expect(locators[0]?.text).toContain('沙丘');
  } finally {
    server.closeAllConnections();
    server.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}
it('挂载大文档后，划词、追问和重试都按当前读者问题受控补查，出处和用量沿用真实结果', () => exercise(false));
it('改写以后连接变化不能把原文发送到新连接', () => exercise(true));
