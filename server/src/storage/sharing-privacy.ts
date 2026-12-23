import { isIP } from 'node:net';
import { win32 } from 'node:path';
import { sourceContentHash } from '../ai/local-files.js';
import { isPrivateOrLoopbackIp } from '../ai/source-context.js';
import { studyText, type StudyLanguages } from '../shared/language.js';
import type { Book, BookSource, Chapter, NodeCitation } from '../types.js';
import { interruptedMessages } from './answers.js';

// 分享时只保留公开的文档定位参数。签名服务可自定义参数名，不能靠穷举密钥名识别。
function publicParameters(query: string): string {
  return query.split('&').filter(pair => /^(?:page|p|id|v|version|lang|section|title)=[\w.%~-]+$/i.test(pair)).join('&');
}

// 与备份恢复共用同一套公开地址检查。不解析 DNS，也不请求网页。
export function publicLink(raw: string): string | undefined {
  if (!/^https?:\/\/[^/?#\s\\][^\s\\]*$/i.test(raw) || !URL.canParse(raw)) return;
  const url = new URL(raw);
  const host = url.hostname.replace(/\.$/, '');
  const ip = host.replace(/^\[|\]$/g, '');
  if (isIP(ip) ? isPrivateOrLoopbackIp(ip) :
    !host.includes('.') || /\.(localhost|local|internal|lan|home|localdomain)$/.test(host)) return;
  // 保留原文中的中文锚点与转义，避免重新编码后超过备份字段长度。
  const [address = '', fragment = ''] = raw.split('#', 2);
  const [path = '', query = ''] = address.split('?', 2);
  const base = path.replace(/^(https?:\/\/)[^/]*@/i, '$1');
  const params = publicParameters(query);
  const anchor = fragment.split('?', 1)[0] ?? '';
  const hash = /[=&]|%3d/i.test(anchor) ? publicParameters(anchor) : anchor;
  return base + (params ? '?' + params : '') + (hash ? '#' + hash : '');
}

// 分开识别网址与本机路径，避免把网址里的斜杠误当作目录分隔符。
const webAddress = /https?:\/\/[^\s<>"'，。；）】]+/;
const localPath = /(?:file:\/\/(?:\/[a-z]:)?|[a-z]:(?=[\\/])|\\\\|(?<![\p{L}\p{N}._/])\/(?=[^\s/]))[^:\r\n<>"|]*[\\/][^:\s\\/<>"|]*/u;
const rootFile = /(?<![\p{L}\p{N}._/])\/[^\s\\/:<>"|]+\.\w+/u;
const locations = new RegExp([webAddress, localPath, rootFile].map(pattern => pattern.source).join('|'), 'giu');

// 标题也会进入资料摘要和历史引文。只处理来源说明，不改资料正文、学习笔记或回答。
export function sharedLabel(text: string, study?: StudyLanguages): string {
  return text.replace(locations, match => {
    if (/^https?:/i.test(match)) return publicLink(match) ?? studyText(study, '网页', 'Web page');
    if (/[\\/]$/.test(match) || /[\\/](?:Users|home)[\\/][^\\/]+$/i.test(match)) return studyText(study, '本地文件', 'Local file');
    return win32.basename(match) || studyText(study, '文件', 'File');
  });
}

export function sharedOrigin(source: BookSource): string | undefined {
  const { kind, origin } = source;
  if (!origin) return;
  if (kind === 'url') return publicLink(origin);
  if (kind === 'file' && !/[\\/:?#]/.test(origin)) return origin;
}

// 旧版曾直接保存服务端返回的错误原文。只允许应用自己的固定提示进入备份及恢复副本。
const fallbackMessage = ['生成中断，请重试。', 'The answer was interrupted. Try again.'] as const;
const appMessages = new Set([
  ...Object.values(interruptedMessages).flat(),
  ...fallbackMessage,
  '上次生成未完成，已保留生成的片段。',
  '已停止生成。', '等待生成超时，请重试。', '没有生成有效正文，请重试。',
  '生成过程出现未知错误，请重试。', '发生未知错误，请重试。',
  '模型接口没有返回有效的响应流。', '模型返回的 JSON 缺少文本内容。',
  '模型因内容策略提前中止了输出。', '模型输出达到长度上限，可点击重试。',
  '响应流包含无法解析的数据片段，可保留已有文本并重试。',
  '连接在生成过程中断开，已保留已生成的片段，可点击重试。',
  '响应流未正常结束即断开，已保留已生成的片段，可点击重试。',
  '模型返回了空内容，请重试。', '请先在 API Key 设置中填写模型名称。',
  '没有收到新的正文，原文已保留。', '本章已有新的后续小节，请按当前提纲重试。',
  '尚未保存自定义 API Key，请先在设置中填入 API Key。',
  'API Key 加密提供方不匹配，请重新保存 API Key。',
  '系统凭据加密服务不可用，无法解密已保存的 API Key。',
  '无法解密已保存的 API Key，请重新输入并保存。', '已保存的 API Key 数据已损坏，请重新保存。',
  '未获取到可用的 ChatGPT 模型，请先在设置中检查登录状态或切换为 API Key 模式。',
  '当前版本未安装账号登录组件，请在设置中保存并启用 API Key。',
  '请先登录 ChatGPT 账号。', '你已登录 ChatGPT，但尚未开启套餐额度共享。',
  '当前应用暂未被 OpenAI 服务端开放 Sign in with ChatGPT 权限，你可以先切换为自定义 API Key 模式继续使用。',
  '你已登录 ChatGPT，但尚未开启套餐额度共享。请在重新授权时允许共享额度，或在设置中改用自定义 API Key。',
  'Generation stopped. Your draft is saved.',
  'Generation stopped.', 'Generation timed out. Try again.', 'Generation failed. Try again.',
  'The model did not return a usable answer. Try again.',
  'The model returned an invalid response stream.',
  'The model stopped the response because of its content policy.',
  'The model reached its output limit. Select Retry to try again.',
  'Part of the response was unreadable. You can keep the text so far and try again.',
  'The connection dropped during generation. Your partial response was saved. Select Retry to continue.',
  'The response ended early. Your partial response was saved. Select Retry to continue.',
  'The model returned an empty response. Try again.', 'Enter a model name in the API key settings first.',
  'New sections were added. Try again using the current outline.',
  'No API key is saved. Enter your API key in Settings first.',
  'A different encryption service protected this API key. Enter it again and save.',
  'Cannot decrypt the saved API key because the system credential service is unavailable.',
  'Cannot decrypt the saved API key. Enter it again and save.', 'The saved API key is damaged. Enter it again and save.',
  'No ChatGPT models are available. Check your sign-in status in Settings or switch to an API key.',
  'Sign in to ChatGPT first.', 'You’re signed in to ChatGPT, but plan sharing is off.',
  'OpenAI has not enabled Sign in with ChatGPT for this app. You can use your own API key instead.',
  'You’re signed in to ChatGPT. Allow plan sharing when you authorize the app again, or switch to your own API key in Settings.',
  'The response was cancelled.', 'The request was cancelled.', 'Sign in with ChatGPT to continue.',
  'The connection was interrupted. You can keep the partial text or try again.',
  'The response ended before completion. You can keep the partial text or try again.',
  'ChatGPT reached its output limit. You can keep the partial text or try again.',
  'ChatGPT stopped before completing the response. You can keep the partial text or try again.',
  'ChatGPT timed out while waiting for text. Try again.', 'ChatGPT did not return the expected response stream.',
  'The response was too large. Try a smaller request.', 'ChatGPT stopped the response due to a content filter.',
  'Could not reach ChatGPT. Check your connection and try again.', 'The response stream contained an invalid event. Try again.',
]);

function protectError(record: { errorMessage?: string }, chapter: Chapter | undefined, study: StudyLanguages) {
  const message = record.errorMessage;
  if (!message || appMessages.has(message) || /^上游接口返回状态码 [1-5]\d\d$/.test(message)) return;
  if (message.startsWith('「') && chapter?.outline?.review?.methods.some(method =>
    message === '「' + method.name + '」的作答步骤或出处还无法核对，已保留其余讲解。请核对资料后重试。')) return;
  record.errorMessage = studyText(study, ...fallbackMessage);
}

type Answer = { errorMessage?: string; citations?: NodeCitation[] };

/** 只在已解析的备份副本上运行，原书仍可按原路径同步。 */
export function protectSharedCopy(book: Book & { answerVersions?: { chapterId: string; answer: Answer }[] }) {
  const byId = new Map(book.sources?.map(s => [s.id, s]));
  for (const source of book.sources ?? []) {
    // 快照不再关联磁盘，旧引文仍依靠原有的内容指纹判断版本。
    if (source.content !== undefined && (source.kind === 'local-file' || source.meta?.contentHash)) {
      source.meta = { ...source.meta, contentHash: sourceContentHash(source.content) };
    }
    const origin = sharedOrigin(source);
    if (origin) source.origin = origin;
    else delete source.origin;
    if (source.kind === 'local-file') source.kind = 'file';
    source.title = sharedLabel(source.title, book);
    const meta = source.meta;
    if (meta) {
      delete meta.mtimeMs;
      if (meta.authorityLabel) meta.authorityLabel = sharedLabel(meta.authorityLabel, book);
      if (meta.skeletonSummary) meta.skeletonSummary = sharedLabel(meta.skeletonSummary, book);
    }
  }
  for (const anchor of book.referenceAnchors ?? []) {
    if (anchor.url) anchor.url = publicLink(anchor.url);
    anchor.name = sharedLabel(anchor.name, book);
    anchor.role = sharedLabel(anchor.role, book);
  }
  function protectAnswer(answer: Answer, chapter: Chapter | undefined) {
    protectError(answer, chapter, book);
    for (const c of answer.citations ?? []) {
      // 删除资料后仍保留历史引文，绝不按旧序号绑定到另一份资料。
      const source = byId.get(c.sourceId);
      c.sourceKind = source?.kind ?? 'text';
      if (source?.origin) c.sourceOrigin = source.origin;
      else delete c.sourceOrigin;
      c.sourceTitle = sharedLabel(c.sourceTitle, book);
      if (c.heading) c.heading = sharedLabel(c.heading, book);
      c.snippet = sharedLabel(c.snippet, book);
    }
  }
  const chapters = new Map(book.chapters.map(ch => [ch.id, ch]));
  for (const chapter of book.chapters) {
    protectError(chapter, chapter, book);
    for (const node of Object.values(chapter.nodes)) {
      delete node.generationToken;
      protectAnswer(node, chapter);
      for (const turn of node.turns ?? []) protectAnswer(turn, chapter);
    }
  }
  for (const item of book.answerVersions ?? []) protectAnswer(item.answer, chapters.get(item.chapterId));
}
