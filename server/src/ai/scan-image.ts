import { decode, encode, hasPngSignature } from 'fast-png';
import type { Worker } from 'tesseract.js';
import { DOCUMENT_UPLOAD_MB } from '../source-limits.js';

// Phone photographs and 300 dpi sheets can exceed the 6 MP chart limit.
// Check the compressed image header before allowing a pixel allocation.
export function fitsScanImage(bytes: Buffer, format: 'png' | 'jpeg') {
  if (bytes.length < 24 || bytes.length > DOCUMENT_UPLOAD_MB * 1024 * 1024) return false;
  const fits = (w: number, h: number) =>
    w > 0 && h > 0 && w <= 9000 && h <= 9000 && w * h <= 16_000_000;
  if (format === 'png')
    return hasPngSignature(bytes) && bytes.toString('latin1', 12, 16) === 'IHDR' &&
      fits(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (bytes.readUInt16BE(0) !== 0xffd8) return false;
  let pos = 2;
  while (pos + 9 <= bytes.length && bytes[pos] === 0xff) {
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++]!;
    if (marker === 0xda || marker === 0xd9 || pos + 7 > bytes.length) return false;
    const length = bytes.readUInt16BE(pos);
    if (length < 2 || pos + length > bytes.length) return false;
    if (marker >= 0xc0 && marker <= 0xc3)
      return length >= 8 && fits(bytes.readUInt16BE(pos + 5), bytes.readUInt16BE(pos + 3));
    pos += length;
  }
  return false;
}

type Frame = { width: number; height: number; data: Uint8Array };

// Let Leptonica decode both image formats and apply the camera orientation.
// Request just its 1-bit page, without a preliminary text recognition pass.
export async function imageFrame(reader: Worker, bytes: Buffer): Promise<Frame> {
  const { data: { imageBinary } } = await reader.recognize(bytes, {}, { text: false, imageBinary: true });
  if (!imageBinary) throw Error('Missing page image');
  const png = decode(Buffer.from(imageBinary.slice(imageBinary.indexOf(',') + 1), 'base64'));
  const { width, height } = png;
  if (png.depth !== 1 || png.channels !== 1) throw Error('Expected binary page');
  const stride = Math.ceil(width / 8);
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data[y * width + x] = png.data[y * stride + (x >> 3)]! & (128 >> (x & 7)) ? 255 : 0;
  return { width, height, data };
}

// Compare horizontal and vertical ink density within small squares. Measuring
// across the entire page mistakes a narrow list of exercises for vertical text.
export function uprightImage({ width, height, data }: Frame, original?: Buffer) {
  const strip = Math.max(1, Math.round(Math.max(width, height) / 300));
  const tile = strip * 24;
  const across = Math.ceil(width / tile), down = Math.ceil(height / tile);
  const rows = new Uint32Array(Math.ceil(height / strip) * across);
  const cols = new Uint32Array(Math.ceil(width / strip) * down);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (data[y * width + x]! >= 200) continue;
      rows[Math.floor(y / strip) * across + Math.floor(x / tile)]!++;
      cols[Math.floor(x / strip) * down + Math.floor(y / tile)]!++;
    }
  const concentration = (counts: Uint32Array) => counts.reduce((sum, n) => sum + n * n, 0);
  const horizontal = concentration(rows);
  if (!horizontal && data.every(pixel => pixel === 255)) return;
  if (concentration(cols) > horizontal * 1.15) {
    // Swap the dimensions: rotateRadians would crop a non-square page at both ends.
    const turned = new Uint8Array(data.length);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) turned[x * height + height - 1 - y] = data[y * width + x]!;
    data = turned;
    [width, height] = [height, width];
  } else if (original) {
    // Preserve fine strokes and antialiasing when no pixel transpose is needed.
    return original;
  }
  return Buffer.from(encode({ width, height, data, channels: 1 }, { zlib: { level: 1 } }));
}
