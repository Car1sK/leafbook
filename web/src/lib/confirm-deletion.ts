import { deletionScope } from '../../../server/src/outline-snapshot';
import type { Chapter } from '../types';
import { t } from './language';
import { getNodeRole } from './tree';

export function confirmDeletion(chapter: Chapter, nodeId?: string): string | null {
  const { nodes, snapshot } = deletionScope(chapter, nodeId);
  const lectures = nodes.filter(node => getNodeRole(node) === 'trunk').length;
  const streaming = nodes.filter(node => node.generationToken || node.status === 'streaming').length;
  const title = nodeId === undefined ? chapter.title : nodes[0]!.title;
  const target = nodeId === undefined
    ? t(
        `保存目录后将永久删除第 ${chapter.index} 章「${title}」及全章内容。`,
        `Saving the outline will permanently delete Chapter ${chapter.index} “${title}” and all its contents.`,
      )
    : nodes.length > 1
      ? t(`将永久删除「${title}」及其下的全部后续小节和分支。`, `This will permanently delete “${title}” and all sections and branches under it.`)
      : t(`将永久删除「${title}」。`, `This will permanently delete “${title}”.`);
  const questions = nodes.length - lectures;
  const counts = [];
  if (lectures) counts.push(t(`${lectures} 节讲解`, lectures === 1 ? '1 section' : `${lectures} sections`));
  if (questions) counts.push(t(`${questions} 条追问`, questions === 1 ? '1 side question' : `${questions} side questions`));
  let rounds = 0;
  let history = 0;
  for (const node of nodes) {
    rounds += node.turns?.length ?? 0;
    for (const answer of [node, ...node.turns ?? []]) history += (answer.versionCount ?? 1) - 1;
  }
  if (rounds) counts.push(t(`${rounds} 轮节点内问答`, rounds === 1 ? '1 follow-up exchange' : `${rounds} follow-up exchanges`));
  if (history) counts.push(t(`${history} 个历史版本`, history === 1 ? '1 earlier version' : `${history} earlier versions`));
  const details = nodes.length ? t(
    `共 ${nodes.length} 项，含 ${counts.join('、')}。`,
    `${nodes.length === 1 ? '1 item' : `${nodes.length} items`} (${counts.join(', ')}).`,
  ) : '';
  const stop = streaming ? t(
    `其中 ${streaming} 项正在生成，删除时会停止生成。`,
    streaming === 1 ? 'Deleting will stop generation for 1 item.' : `Deleting will stop generation for ${streaming} items.`,
  ) : '';
  const confirm = t('删除后无法恢复。确定删除吗？', 'This cannot be undone. Delete anyway?');
  const message = [target, details, stop, confirm].filter(Boolean).join('\n');
  return window.confirm(message) ? snapshot : null;
}
