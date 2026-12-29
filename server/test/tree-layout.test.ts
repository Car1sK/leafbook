import assert from 'node:assert/strict';
import fc from 'fast-check';
import { expect, it } from 'vitest';
import { computeCombTreeLayout, getVisibleTrunkPath } from '../../web/src/lib/tree.js';
import { getReadingGroup } from '../../web/src/lib/reading-groups.js';
import type { Chapter, KnowledgeNode } from '../../web/src/types.js';
import { browserTest } from './browser-fixture.js';

function sample() {
  const chapter: Chapter = {
    id: 'chapter', title: '示例', index: 1, status: 'ready', summary: '', keyConcepts: [],
    updatedAt: '', rootNodeId: 'root', nodes: {},
  };
  function add(id: string, parentId: string | null, kind: KnowledgeNode['kind'] = 'leaf') {
    const node: KnowledgeNode = {
      id, parentId, kind, title: id, childrenIds: [], content: '', status: 'ready', createdAt: '', updatedAt: '',
    };
    chapter.nodes[id] = node;
    if (parentId) chapter.nodes[parentId]!.childrenIds.push(id);
    return node;
  }
  add('root', null, 'lecture');
  return { chapter, add };
}

function layout(chapter: Chapter, activeLeafId?: string, expandedClusterIds = new Set<string>()) {
  return computeCombTreeLayout({ chapter, activeTrunkId: 'root', activeLeafId, expandedClusterIds });
}

function branchingChapter() {
  const { chapter, add } = sample();
  add('fork', 'root', 'trunk');
  add('next', 'root', 'trunk').outlinePartId = 'part2';
  add('a', 'root');
  add('b', 'a');
  add('c', 'a').branchStyle = 'divergent';
  add('d', 'root');
  add('e', 'next');
  add('f', 'fork');
  return chapter;
}

it('主线从顶部按三节分组，普通旁支不截断，紧邻的分叉和第三节处的分叉不增加空组', () => {
  const { chapter, add } = sample();
  const ids = ['root', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
  for (let i = 1; i < ids.length; i++) {
    add(ids[i]!, ids[i - 1]!, 'trunk').outlinePartId = 'part' + (i + 1);
  }
  add('question', 'root');
  add('deep', 'question');
  function check(expected: string[][]) {
    const path = getVisibleTrunkPath(chapter, {});
    expect([...path.visibleTrunkIds]).toEqual(ids);
    for (const [index, group] of expected.entries()) {
      for (const id of group) {
        const slice = getReadingGroup(path.items, id);
        expect(slice.items.map(item => item.node.id)).toEqual(group);
        expect(slice.previous?.node.id).toBe(expected[index - 1]?.[0]);
        expect(slice.next?.node.id).toBe(expected[index + 1]?.[0]);
      }
    }
  }
  check([ids.slice(0,3), ids.slice(3,6), ids.slice(6)]);
  add('route-a', 'three', 'trunk');
  add('route-b', 'four', 'trunk');
  check([ids.slice(0,3), ['four'], ids.slice(4,7), ['eight']]);
  const forked = getVisibleTrunkPath(chapter, {three:'route-a'});
  expect(getReadingGroup(forked.items, 'route-a').items.map(item => item.node.id)).toEqual(['route-a']);
});

it('追问另起一列，保留提纲优先、平行分支编号和发散路径', () => {
  const { nodes, edges } = layout(branchingChapter(), 'c');
  const byId = Object.fromEntries(nodes.map(n => [n.id, n]));
  expect(nodes.map(n => n.id)).toEqual(['root', 'a', 'b', 'c', 'd', 'next', 'e', 'fork', 'f']);
  expect(byId.next).toMatchObject({ trunkCode: '02', x: byId.root!.x, isForkChild: false });
  expect(byId.fork).toMatchObject({ trunkCode: '02-A', isForkChild: true });
  expect(byId.b!.x).toBeGreaterThan(byId.a!.x + byId.a!.width);
  expect(byId.b!.x).toBe(byId.c!.x);
  expect(byId.a!.x).toBe(byId.d!.x);
  expect(byId.a!.x).toBe(byId.e!.x);
  expect(byId.f!.x - byId.fork!.x).toBe(byId.a!.x - byId.root!.x);
  expect(edges.find(e => e.target === 'c')).toMatchObject({
    source: 'a', kind: 'subtwig', isActive: true, isDivergent: true,
  });
  expect(edges.filter(e => e.isActive).map(e => e.target)).toEqual(['a', 'c', 'next']);
});

it('折叠在第十二片叶后独占一行，主动展开或选中隐藏后代时给下一节留足空间', () => {
  const { chapter, add } = sample();
  add('next', 'root', 'trunk');
  for (let i = 0; i < 12; i++) add(String(i), 'root');
  add('child', '11');
  add('deep', 'child');
  const closed = layout(chapter);
  const chip = closed.nodes.find(n => n.role === 'expand')!;
  expect(chip).toMatchObject({ hiddenCount: 2, x: closed.nodes[1]!.x });
  expect(chip.y).toBeGreaterThan(closed.nodes[12]!.y + closed.nodes[12]!.height);
  expect(closed.nodes.at(-1)!.y).toBeGreaterThan(chip.y + chip.height);
  for (const { nodes } of [layout(chapter, 'deep'), layout(chapter, undefined, new Set(['root']))]) {
    expect(nodes.some(n => n.role === 'expand')).toBe(false);
    const deep = nodes.find(n => n.id === 'deep')!;
    expect(deep.leafDepth).toBe(3);
    expect(nodes.at(-1)!.y).toBeGreaterThan(deep.y + deep.height);
  }
});

it('混合树中每条连线都有可见父子节点，每片叶在所属主线的对应层级，所有卡片互不遮挡', () => {
  fc.assert(fc.property(
    fc.array(fc.record({ parent: fc.nat(), trunk: fc.boolean() }), { minLength: 15, maxLength: 50 }),
    steps => {
      const { chapter, add } = sample();
      const ids = ['root'];
      for (const step of steps) {
        const parent = ids[step.parent % ids.length]!;
        const trunk = step.trunk && chapter.nodes[parent]!.kind !== 'leaf';
        ids.push(add(String(ids.length), parent, trunk ? 'trunk' : 'leaf').id);
      }
      const { nodes, edges } = layout(chapter);
      const byId = new Map(nodes.map(n => [n.id, n]));
      assert.equal(byId.size, nodes.length);
      assert.equal(edges.length, nodes.length - 1);
      assert.equal(nodes.reduce((n, item) => n + (item.hiddenCount ?? 1), 0), ids.length);
      for (const edge of edges) {
        const source = byId.get(edge.source)!;
        const target = byId.get(edge.target)!;
        assert.equal(source.id, target.role === 'expand' ? target.owningTrunkId : chapter.nodes[target.id]!.parentId);
        if (edge.kind === 'subtwig') {
          assert.equal(source.owningTrunkId, target.owningTrunkId);
          assert.equal(target.leafDepth, source.leafDepth! + 1);
          assert(target.y > source.y + source.height && target.x > source.x + source.width);
        }
      }
      for (const [i, a] of nodes.entries()) {
        for (const b of nodes.slice(i + 1)) {
          assert(a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y);
        }
      }
    },
  ));
});

const treeFixture = `
  import { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import '@xyflow/react/dist/style.css';
  import './styles/themes.css';
  import './styles/app.css';
  import { MindMapPane } from './components/MindMapPane';
  document.documentElement.dataset.theme = 'folio';
  function Demo() {
    const [chapter, update] = useState(${JSON.stringify(branchingChapter())});
    const [selected, select] = useState('root');
    function follow() {
      const parent = chapter.nodes[selected];
      const id = selected + '1';
      update({ ...chapter, nodes: { ...chapter.nodes,
        [parent.id]: { ...parent, childrenIds: [...parent.childrenIds, id] },
        [id]: { ...parent, id, title: id, parentId: selected, childrenIds: [] },
      } });
      select(id);
    }
    return <>
      <button onClick={follow}>追问</button><output>{selected}</output>
      <div style={{ width: 400, height: 520 }}>
        <MindMapPane chapter={chapter} activeTrunkId="root" activeLeafId={selected === 'root' ? undefined : selected}
          visibleTrunkIds={new Set(['root', 'next'])} streamingNodeIds={new Set()} theme="folio"
          onSelectLeaf={select} onSelectTrunk={select}
          onMoveNode={id=>select('move-'+id)} onPromoteLeaf={()=>{}} onToggleLeafStyle={()=>{}} onRenameNode={()=>{}} />
      </div>
    </>;
  }
  createRoot(document.getElementById('root')).render(<Demo />);
`;

browserTest('主干和旁支的操作菜单跨过空隙仍然可用，点外侧、再点按钮或 Esc 才收起', treeFixture, async page => {
  const more = (id:string)=>page.locator('[data-id="'+id+'"] .tree-node-more');
  const menu = page.locator('.rf-node-menu');
  const action = more('a');
  await page.locator('.react-flow__edge-path').first().waitFor();
  await action.click();
  await menu.waitFor();
  const box = await action.boundingBox();
  const card = await page.locator('[data-id="a"] .tree-leaf-pill').boundingBox();
  await page.mouse.move(box.x + box.width/2, card.y + card.height + 1, {steps:6});
  await page.waitForTimeout(320);
  expect(await menu.isVisible()).toBe(true);
  const move = menu.getByRole('button',{name:'移动到…'});
  const dest = await move.boundingBox();
  await page.mouse.move(dest.x + 8,dest.y + 10, {steps:10});
  await page.mouse.click(dest.x + 8,dest.y + 10);
  expect(await page.locator('output').innerText()).toBe('move-a');
  expect(await menu.count()).toBe(0);
  await more('root').click();
  await page.mouse.move(12,12);
  expect(await menu.isVisible()).toBe(true);
  await page.keyboard.press('Escape');
  expect(await menu.count()).toBe(0);
  expect(await more('root').evaluate((el:HTMLElement)=>el===document.activeElement)).toBe(true);
  await page.keyboard.press('Enter');
  await menu.waitFor();
  await more('root').click();
  expect(await menu.count()).toBe(0);
  await action.click();
  await page.locator('output').click();
  expect(await menu.count()).toBe(0);
  await action.click();
  await menu.getByRole('button',{name:'重命名'}).click();
  await page.getByRole('textbox',{name:'重命名此概念叶'}).waitFor();
  expect(await menu.count()).toBe(0);
});

browserTest('分栏自动展示新层级，点击可定位，拖动后继续追问保留视野，适配恢复全树', treeFixture, async page => {
  const pane = page.locator('.mindmap-canvas-wrap');
  const node = (id: string) => pane.locator(`[data-id="${id}"]`);
  const transform = () => pane.locator('.react-flow__viewport').evaluate((el: HTMLElement) => el.style.transform);
  const checkVisible = async (id: string) => {
    await node(id).waitFor();
    const box = await node(id).boundingBox();
    const frame = await pane.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(frame.x);
    expect(box.y).toBeGreaterThanOrEqual(frame.y);
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
    expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);
  };
  await pane.locator('.react-flow__edge-path').first().waitFor();
  await checkVisible('root');
  await checkVisible('b');
  await node('b').click();
  expect(await page.locator('output').textContent()).toBe('b');
  const follow = page.getByRole('button', { name: '追问' });
  await follow.click();
  await checkVisible('b1');
  await follow.click();
  await checkVisible('b11');
  const before = await transform();
  const { x, y } = await pane.boundingBox();
  await page.mouse.move(x + 180, y + 420);
  await page.mouse.down();
  await page.mouse.move(x + 245, y + 440, { steps: 5 });
  await page.mouse.up();
  const moved = await transform();
  expect(moved).not.toBe(before);
  await follow.click();
  await node('b111').waitFor();
  expect(await transform()).toBe(moved);
  await pane.getByRole('button', { name: '适配' }).click();
  await checkVisible('root');
  await checkVisible('b111');
});
