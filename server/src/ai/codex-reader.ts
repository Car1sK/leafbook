import { uiText } from '../languages.js';
import { CompanionError, type RecentCodexThread } from '../shared/companion.js';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { startCodexReader } from './codex-read-process.js';
import { redact } from './companion.js';

type Message = { id: string; role: 'user' | 'assistant'; text: string };
type Conversation = { messages: Message[]; truncated: boolean };
type Request = (
  method: 'initialize' | 'thread/list' | 'thread/turns/list' | 'thread/read',
  params: object,
) => Promise<Record<string, unknown> | null>;
const recentLimit = 12;
const sourceKinds = ['cli', 'vscode', 'appServer'];
const maxTurns = 30;
const maxChars = 100_000;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const cancelled = () => new CompanionError(uiText('已取消读取 Codex 对话。', 'Reading the Codex conversation was canceled.'));
const protocolError = () => uiText(
  '无法读取这段 Codex 对话，请核对编号、更新 Codex 或直接粘贴对话。',
  'Could not read this Codex conversation. Check the conversation ID, update Codex, or paste the conversation here.',
);
const listUnavailable = () => uiText(
  '无法列出最近的 Codex 对话，请手动填写对话编号。',
  'Could not list recent Codex conversations. Enter the conversation ID manually.',
);

class ReadError extends CompanionError {
  constructor(message = protocolError()) {
    super(message);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Full pages can include tool output and inline images. Limit the wire data
// before parsing, including partial lines and notifications.
async function* responses(stdout: Readable) {
  let remaining = 32 * 1024 * 1024;
  let partial = '';
  for await (const chunk of stdout.setEncoding('utf8')) {
    remaining -= Buffer.byteLength(chunk);
    if (remaining < 0) {
      throw new ReadError(uiText(
        '这段 Codex 对话过大，请直接粘贴需要的部分。',
        'This Codex conversation is too large. Paste just the part you need.',
      ));
    }
    let start = 0;
    for (let end = chunk.indexOf('\n'); end !== -1; end = chunk.indexOf('\n', start)) {
      const line = partial + chunk.slice(start, end);
      partial = '';
      start = end + 1;
      if (!line.trim()) continue;
      const reply: unknown = JSON.parse(line);
      if (!record(reply)) throw new ReadError();
      if (typeof reply.method === 'string' && reply.id === undefined) continue;
      yield reply;
    }
    partial += chunk.slice(start);
  }
}

// Some older clients wrapped editor context and injected events as user text.
const injected =
  /^[ \t]*(?:# AGENTS\.md instructions\b|<(?:environment_context|instructions|subagent_notification|turn_aborted|user_shell_command|app_context|skill|permissions|collaboration_mode|system|developer|tool_response|tool_result)\b)/im;

function inputText(part: unknown) {
  if (!record(part) || part.type !== 'text' || typeof part.text !== 'string') return '';
  let text = part.text;
  if (/^\s*# (?:Context from my IDE setup|Files mentioned by the user):/i.test(text)) {
    const marker = /^## My request(?: for Codex)?:[ \t]*\r?\n?/im.exec(text);
    if (!marker) return '';
    text = text.slice(marker.index + marker[0].length);
  }
  const context = injected.exec(text);
  return context ? text.slice(0, context.index).trimEnd() : text;
}

function visibleAnswer(item: Record<string, unknown>) {
  if (item.delivery != null || item.questions != null) return '';
  if (item.moderation != null) {
    if (!record(item.moderation)) return '';
    const { display, moderated } = item.moderation;
    if (display == null ? moderated : !record(display) || display.mode !== 'show') return '';
  }
  if (typeof item.text !== 'string') return '';
  return item.text.split('<oai-mem-citation>', 1)[0]!.trimEnd();
}

function turnMessages(threadId: string, turn: unknown): Message[] | undefined {
  if (!record(turn) || typeof turn.id !== 'string' || !Array.isArray(turn.items)) throw new ReadError();
  if (turn.threadId !== undefined && turn.threadId !== threadId) throw new ReadError();
  if (turn.status === 'inProgress' || turn.status === 'failed' || turn.status === 'interrupted') return;
  if (turn.status !== 'completed') throw new ReadError();
  if (turn.itemsView !== undefined && turn.itemsView !== 'full') throw new ReadError();
  // Older models did not set phase. Only infer a final answer at the very end
  // of a completed turn, never from a preamble before a tool or another item.
  let final = turn.items.at(-1);
  for (const item of turn.items) {
    if (item?.type === 'agentMessage' && item.phase === 'final_answer') final = item;
  }
  const messages: Message[] = [];
  for (const item of turn.items) {
    if (!record(item)) continue;
    let role: Message['role'];
    let text: string;
    if (item.type === 'userMessage' && Array.isArray(item.content)) {
      role = 'user';
      text = item.content.map(inputText).filter(Boolean).join('\n');
    } else if (
      item === final &&
      item.type === 'agentMessage' &&
      (item.phase === 'final_answer' || item.phase == null)
    ) {
      role = 'assistant';
      text = visibleAnswer(item);
    } else continue;
    if (!text.trim()) continue;
    const key = [threadId, turn.id, role, messages.length];
    const id = createHash('sha256').update(JSON.stringify(key)).digest('hex');
    messages.push({ id, role, text });
  }
  return messages;
}

async function page(request: Request, threadId: string, cursor: string | null, limit: number) {
  const result = await request('thread/turns/list', {
    threadId,
    cursor,
    sortDirection: 'desc',
    itemsView: 'full',
    limit,
  });
  if (!result && cursor === null) {
    const legacy = await request('thread/read', { threadId, includeTurns: true });
    const thread = legacy?.thread;
    if (!record(thread) || thread.id !== threadId || !Array.isArray(thread.turns)) throw new ReadError();
    return { data: thread.turns.reverse(), nextCursor: null };
  }
  if (!result || (result.threadId !== undefined && result.threadId !== threadId)) throw new ReadError();
  const { data, nextCursor = null } = result;
  if (!Array.isArray(data) || (nextCursor !== null && (typeof nextCursor !== 'string' || !nextCursor))) {
    throw new ReadError();
  }
  return { data, nextCursor };
}

async function history(request: Request, threadId: string, after?: string): Promise<Conversation> {
  const messages: Message[] = [];
  const finish = (truncated: boolean) => ({ messages: messages.reverse(), truncated });
  const seen = new Set<string>();
  let cursor: string | null = null;
  let turns = 0;
  let remaining = maxChars;
  do {
    const { data, nextCursor } = await page(request, threadId, cursor, Math.min(10, maxTurns - turns));
    if (nextCursor && seen.has(nextCursor)) throw new ReadError();
    for (const turn of data) {
      const items = turnMessages(threadId, turn);
      if (!items) continue;
      if (turns === maxTurns) return finish(true);
      turns++;
      for (const message of items.reverse()) {
        if (message.text.length > remaining) {
          let start = message.text.length - remaining;
          if (/[\uDC00-\uDFFF]/.test(message.text[start] ?? '')) start++;
          if (start < message.text.length) messages.push({ ...message, text: message.text.slice(start) });
          return finish(true);
        }
        messages.push(message);
        // Keep one boundary message for local context. It starts unchecked.
        if (message.id === after) return finish(false);
        remaining -= message.text.length;
      }
    }
    cursor = nextCursor;
    if (cursor) seen.add(cursor);
    if (turns === maxTurns || !remaining || seen.size === 32) return finish(Boolean(cursor));
  } while (cursor);
  return finish(false);
}

// Paths can contain spaces. Mask the suffix so a following secret cannot lose just its label.
const titlePath =
  /(?:\b(?:https?|file):\/\/|(?:[a-z]:|~)[\\/]|\\\\|(?<![\p{L}\p{N}_.])\/(?=\S)|(?<![\w.])\/(?=[^/\s]+\/)).*/isu;
const workerTitle = /^\s*\[(?:codex-(?:worker|browser|wave)|subagent)\]/i;

function recentTitle(name: unknown) {
  if (typeof name !== 'string') return '';
  const text = name
    .replace(titlePath, uiText('〔已遮盖〕', '〔Redacted〕'))
    .replace(/\bapi[ \t]+key(?=["']?[ \t]*[:=：])/gi, 'api_key');
  return redact(text).replace(/\s+/g, ' ').slice(0, 96).replace(/[\uD800-\uDBFF]$/, '');
}

export async function listRecentCodexThreads(signal?: AbortSignal): Promise<RecentCodexThread[]> {
  return withCodexReader(signal, async (request) => {
    const result = await request('thread/list', {
      limit: recentLimit,
      sortKey: 'updated_at',
      sortDirection: 'desc',
      archived: false,
      sourceKinds,
      useStateDbOnly: true,
      currentAccountOnly: true,
    });
    if (!Array.isArray(result?.data)) throw new ReadError(listUnavailable());
    const threads: RecentCodexThread[] = [];
    const seen = new Set<string>();
    for (const thread of result.data.slice(0, recentLimit)) {
      if (!record(thread)) continue;
      const { id, name, updatedAt, source } = thread;
      if (typeof id !== 'string' || !uuid.test(id)) continue;
      if (typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt) || updatedAt < 0 || updatedAt > 8640000000000) continue;
      if (source !== undefined && (typeof source !== 'string' || !sourceKinds.includes(source))) continue;
      if (thread.archived || thread.agentNickname || thread.agentRole || thread.parentThreadId) continue;
      if (typeof name === 'string' && workerTitle.test(name)) continue;
      const threadId = id.toLowerCase();
      if (seen.has(threadId)) continue;
      seen.add(threadId);
      threads.push({ threadId, title: recentTitle(name), updatedAt });
    }
    return threads;
  });
}

export async function readCodexConversation(
  threadId: string,
  signal?: AbortSignal,
  after?: string,
): Promise<Conversation> {
  if (typeof threadId !== 'string' || !uuid.test(threadId)) {
    throw new CompanionError(uiText(
      '请填写有效的 Codex 对话编号，或直接粘贴对话。',
      'Enter a valid Codex conversation ID or paste the conversation here.',
    ));
  }
  return withCodexReader(signal, (request) => history(request, threadId.toLowerCase(), after));
}

async function withCodexReader<T>(signal: AbortSignal | undefined, read: (request: Request) => Promise<T>): Promise<T> {
  if (signal?.aborted) throw cancelled();
  const child = startCodexReader();
  const replies = responses(child.stdout);
  const stop = () => child.stdout.destroy();
  child.on('error', stop);
  child.once('close', stop);
  child.stdin.on('error', stop);
  signal?.addEventListener('abort', stop, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    stop();
  }, 15_000);
  let id = 0;
  const request: Request = async (method, params) => {
    if (child.stdout.destroyed) throw new ReadError();
    child.stdin.write(JSON.stringify({ method, params, id: ++id }) + '\n');
    const { value } = await replies.next();
    if (!value || value.id !== id || 'method' in value) throw new ReadError();
    // Only JSON-RPC "method not found" permits the older full read.
    if (
      method === 'thread/turns/list' &&
      !('result' in value) &&
      record(value.error) &&
      value.error.code === -32601
    ) {
      return null;
    }
    if (!record(value.result) || value.error) {
      throw new ReadError(method === 'thread/list' ? listUnavailable() : undefined);
    }
    return value.result;
  };
  try {
    await request('initialize', {
      clientInfo: { name: 'leafbook', version: '1' },
      capabilities: { explicitGatewayOauth: true },
    });
    child.stdin.write('{"method":"initialized"}\n');
    return await read(request);
  } catch (error) {
    if (signal?.aborted) throw cancelled();
    if (timedOut) {
      throw new CompanionError(uiText(
        '读取 Codex 对话超时，请重试或直接粘贴对话。',
        'Reading the Codex conversation timed out. Try again or paste the conversation here.',
      ));
    }
    if (error instanceof ReadError) throw error;
    throw new CompanionError(protocolError());
  } finally {
    signal?.removeEventListener('abort', stop);
    clearTimeout(timeout);
    child.stdin.destroy();
    child.stdout.destroy();
    try {
      child.kill('SIGKILL');
    } catch {
      throw new CompanionError(uiText(
        '无法关闭本次 Codex 读取进程，请直接粘贴对话。',
        'Could not stop the Codex reader. Paste the conversation here instead.',
      ));
    }
  }
}
