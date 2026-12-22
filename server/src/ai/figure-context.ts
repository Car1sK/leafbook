import { figureNotice, figureText } from '../shared/page-text.js';
import type { ExternalSourceChunkHit as Hit } from './source-context.js';

type Neighbor = (hit: Hit, offset: number) => Hit | undefined;
const isFigure = (hit: Hit) => figureText(hit.text);

// Expand only after ranking. Same-page text supplies labels and units, never
// another page's question. A continuation needs the first row of its table.
export function figureContext(hit: Hit, neighbor: Neighbor): Hit[] {
  if (!hit.pageNum || hit.sourceKind !== 'file') return [];
  const companion = (delta: number) => {
    const other = neighbor(hit, delta);
    return other?.sourceId === hit.sourceId &&
      other.pageNum === hit.pageNum &&
      other.chunkIndex === hit.chunkIndex + delta
      ? other
      : undefined;
  };
  if (!isFigure(hit)) {
    const next = companion(1);
    return next?.text.startsWith(figureNotice) ? [next] : [];
  }
  const out: Hit[] = [];
  // Extraction caps each page's chart text at 4,200 characters.
  for (let offset = -1; offset >= -6; offset--) {
    const previous = companion(offset);
    if (!previous) break;
    if (previous.text.startsWith(figureNotice)) out.push(previous);
    if (!isFigure(previous)) {
      out.push(previous);
      break;
    }
  }
  return out;
}

export function withFigureContext(hits: Hit[], neighbor: Neighbor) {
  const seen = new Set<string>();
  const expanded: Hit[] = [];
  function add(hit: Hit) {
    const key = hit.sourceId + '#' + hit.chunkIndex;
    if (seen.has(key)) return;
    seen.add(key);
    expanded.push(hit);
  }
  for (const hit of hits) {
    add(hit);
    for (const other of figureContext(hit, neighbor)) add(other);
  }
  return expanded;
}
