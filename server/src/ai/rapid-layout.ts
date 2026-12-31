import type { Line, Page } from './rapid-image.js';

// DB predicts a shrunken interior for each text run. Extract connected
// components in the probability map, then expand in the line's own frame.
export function textRows(map: Float32Array, width: number, height: number, page: Pick<Page, 'width' | 'height'>) {
  const boxes: Line[] = [];
  const sx = page.width / width, sy = page.height / height;
  const queue = new Int32Array(map.length);
  for (let start = 0; start < map.length; start++) {
    if (map[start]! <= 0.3) continue;
    let count = 0, score = 0;
    let left = width, right = 0, top = height, bottom = 0;
    let sumX = 0, sumY = 0, sumXX = 0, sumXY = 0;
    function visit(i: number) {
      if (map[i]! > 0.3) {
        queue[count++] = i;
        score += map[i]!;
        map[i] = 0;
      }
    }
    visit(start);
    for (let k = 0; k < count; k++) {
      const i = queue[k]!;
      const x = i % width, y = Math.floor(i / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      sumX += x;
      sumY += y;
      sumXX += x * x;
      sumXY += x * y;
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) visit(row * width + col);
      }
    }
    const w = right - left + 1;
    if (w < 3 || bottom - top < 2) continue;
    const cx = (left + right) / 2;
    let slope = 0;
    if (w > 3 * (bottom - top + 1)) {
      slope = (count * sumXY - sumX * sumY) / (count * sumXX - sumX * sumX);
      top = height;
      bottom = 0;
      for (let k = 0; k < count; k++) {
        const i = queue[k]!;
        const y = Math.floor(i / width) - slope * ((i % width) - cx);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    const h = bottom - top + 1;
    if (score < 0.5 * w * h) continue;
    const margin = (1.6 * w * h) / (2 * (w + h));
    boxes.push({
      x: (cx + 0.5) * sx, y: (top + bottom + 1) * 0.5 * sy,
      width: (w + 2 * margin) * sx, height: (h + 2 * margin) * sy,
      slope: slope * sy / sx,
    });
  }
  boxes.sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: Line[][] = [];
  for (const box of boxes.slice(0, 256)) {
    const row = rows.at(-1);
    const first = row?.[0];
    if (row && first && Math.abs(box.y - first.y) < Math.min(first.height, box.height) * 0.55) row.push(box);
    else rows.push([box]);
  }
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    // Adjacent choices may overlap after expansion. Split the shared
    // margin so a fragment of the next label isn't read as punctuation.
    for (let i = 1; i < row.length; i++) {
      const a = row[i - 1]!, b = row[i]!;
      const overlap = a.x + a.width / 2 - (b.x - b.width / 2);
      if (overlap <= 0 || overlap >= Math.min(a.width, b.width)) continue;
      a.x -= overlap / 4;
      b.x += overlap / 4;
      a.width -= overlap / 2;
      b.width -= overlap / 2;
    }
  }
  return rows;
}

// CTC collapses consecutive repeats before removing blanks. A blank between
// two identical digits is significant, for example in "100".
export function decodeLine(scores: Float32Array, alphabet: string[]) {
  let text = '', sum = 0, count = 0, previous = 0;
  for (let offset = 0; offset < scores.length; offset += alphabet.length) {
    let best = 0;
    for (let i = 1; i < alphabet.length; i++) {
      if (scores[offset + i]! > scores[offset + best]!) best = i;
    }
    if (best && best !== previous) {
      text += alphabet[best]!;
      sum += scores[offset + best]!;
      count++;
    }
    previous = best;
  }
  return count && sum / count >= 0.6 ? text.trim() : '';
}
