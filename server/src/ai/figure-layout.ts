// Reconstruct rows from the positions reported by the OCR engine. Its
// reading order alone can print all buyers first, then all their prices.
interface Word {
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  confidence: number;
}
export type ImageRegion = { left: number; top: number; width: number; height: number };
export function positionedText(tsv: string, region?: ImageRegion) {
  const words: Word[] = [];
  let width = region?.width ?? 1;
  for (const row of tsv.split('\n')) {
    const columns = row.split('\t');
    if (!region && columns[0] === '1') width = Number(columns[8]) || 1;
    if (columns[0] !== '5' || !columns[11]) continue;
    const [x, y, w, h, confidence] = columns.slice(6, 11).map(Number) as [number, number, number, number, number];
    const text = columns[11].trim();
    if (!text || ![x, y, w, h, confidence].every(Number.isFinite) || confidence < 48 || w <= 0 || h <= 0) continue;
    // TSV coordinates remain relative to the full image even after SetRectangle.
    if (region && (x < region.left || y < region.top ||
        x + w > region.left + region.width || y + h > region.top + region.height)) continue;
    if (/\d/.test(text) && confidence < 70) continue;
    words.push({ x: x - (region?.left ?? 0), y: y + h / 2, w, h, text, confidence });
  }
  if (words.length < 2 || words.reduce((n, w) => n + w.confidence, 0) / words.length < 70)
    return { text: '', table: false };
  words.sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: Word[][] = [];
  for (const word of words) {
    const row = rows.at(-1);
    if (!row || Math.abs(word.y - row[0]!.y) > Math.max(3, Math.min(row[0]!.h, word.h) * 0.65)) rows.push([word]);
    else row.push(word);
  }
  let columns = 0;
  const lines = rows.map(row => {
    row.sort((a, b) => a.x - b.x);
    let last: Word | undefined,
      line = '',
      gaps = 0;
    for (const word of row) {
      const gap = last ? word.x - last.x - last.w : 0;
      if (last && gap > Math.max(last.h, word.h) * 1.4) {
        line += ' | ';
        gaps++;
      } else if (last && gap > Math.min(last.h, word.h) * 0.12) line += ' ';
      line += word.text;
      last = word;
    }
    if (gaps >= 2 && row.filter(w => /\d/.test(w.text)).length >= 2) columns++;
    let spatial = '';
    for (const word of row) {
      const offset = Math.min(76, Math.round((word.x / width) * 76));
      const space = offset - spatial.length;
      spatial += ' '.repeat(Math.max(spatial ? 1 : 0, space)) + word.text;
    }
    return { spatial, text: line };
  });
  const table = columns >= 3;
  const text = lines.map(l => (table ? l.text : l.spatial)).join('\n');
  return { table, text: /[\p{L}\p{N}].*[\p{L}\p{N}]/su.test(text) ? text : '' };
}

// Reject oversized, truncated and unsupported formats before passing any
// compressed bytes on to a decoder. Never follow external image links.
export function rasterSize(bytes: Buffer) {
  if (bytes.length < 28 || bytes.length > 8 * 1024 * 1024) return;
  let width = 0,
    height = 0;
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.toString('ascii', 12, 16) === 'IHDR'
  ) {
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else if (bytes.readUInt16BE(0) === 0xffd8) {
    let cursor = 2;
    while (cursor + 10 < bytes.length && bytes[cursor] === 255) {
      const id = bytes[cursor + 1]!;
      if (id >= 192 && id <= 195) {
        height = bytes.readUInt16BE(cursor + 5);
        width = bytes.readUInt16BE(cursor + 7);
        break;
      }
      if (id === 218 || id === 217) break;
      cursor += 2 + bytes.readUInt16BE(cursor + 2);
    }
  }
  if (width >= 150 && height >= 48 && width <= 9000 && height <= 9000 && width * height <= 6_000_000)
    return { width, height };
}
