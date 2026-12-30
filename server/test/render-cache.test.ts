import { expect, it } from 'vitest';
import { RenderCache } from '../../web/src/lib/render-cache.js';

it('图和代码的缓存按源码和结果的总大小淘汰，超大渲染仍能显示但不长期占用', () => {
  const entries = new RenderCache(12);
  entries.set('a','12');
  entries.set('b','34');
  expect(entries.get('a')).toBe('12');
  entries.set('c','56');
  expect(entries.get('b')).toBeUndefined();
  expect(entries.get('a')).toBe('12');
  entries.set('c','789');
  expect(entries.get('a')).toBeUndefined();
  entries.set('long source','hi');
  expect(entries.get('long source')).toBeUndefined();
  expect(entries.get('c')).toBe('789');
});
