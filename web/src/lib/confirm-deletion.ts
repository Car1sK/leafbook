import { deletionScope } from '../../../server/src/outline-snapshot';
import type { Chapter } from '../types';
import { getNodeRole } from './tree';

export function confirmDeletion(chapter: Chapter, nodeId?: string): string | null {
  const { nodes, snapshot } = deletionScope(chapter, nodeId);
  const lectures = nodes.filter(node => getNodeRole(node) === 'trunk').length;
  const streaming = nodes.filter(node => node.generationToken || node.status === 'streaming').length;
  const target = nodeId === undefined
    ? `保存目录后将永久删除第 ${chapter.index} 章「${chapter.title}」及全章内容。`
    : `将永久删除「${nodes[0]!.title}」${nodes.length > 1 ? '及其下的全部后续小节和分支' : ''}。`;
  const counts = [lectures && `${lectures} 节讲解`, nodes.length > lectures && `${nodes.length - lectures} 条追问`];
  let rounds = 0;
  let history = 0;
  for (const node of nodes) {
    rounds += node.turns?.length ?? 0;
    for (const answer of [node, ...node.turns ?? []]) history += (answer.versionCount ?? 1) - 1;
  }
  if (rounds) counts.push(`${rounds} 轮节点内问答`);
  if (history) counts.push(`${history} 个历史版本`);
  const details = nodes.length ? `共 ${nodes.length} 项，含 ${counts.filter(Boolean).join('、')}。` : '';
  const stop = streaming ? `其中 ${streaming} 项正在生成，删除时会停止生成。` : '';
  const message = [target, details, stop, '删除后无法恢复。确定删除吗？'].filter(Boolean).join('\n');
  return window.confirm(message) ? snapshot : null;
}
