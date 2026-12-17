import type { VisibleTrunkItem } from './tree';

// Count from the beginning of the route, independent of which section was clicked.
// A fork belongs to the group that ends there, including a pending syllabus route.
export function getReadingGroup(path: VisibleTrunkItem[], activeId?: string) {
  const groups: VisibleTrunkItem[][] = [];
  let group: VisibleTrunkItem[] = [];
  let index = 0;
  for (const item of path) {
    if (item.node.id === activeId) index = groups.length;
    group.push(item);
    if (group.length === 3 || item.forkChildren.length > 0) {
      groups.push(group);
      group = [];
    }
  }
  if (group.length) groups.push(group);
  return {
    items: groups[index] ?? [],
    previous: groups[index - 1]?.[0],
    next: groups[index + 1]?.[0],
  };
}
