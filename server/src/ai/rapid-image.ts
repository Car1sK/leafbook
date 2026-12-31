import { convertIndexedToRgb, decode, hasPngSignature } from 'fast-png';

export interface Page {
  width: number;
  height: number;
  pixels: Uint8Array;
}

export interface Line {
  x: number;
  y: number;
  width: number;
  height: number;
  slope: number;
}

// Composite onto paper before resizing. Hidden RGB under transparent pixels
// must never become searchable, even at the antialiased edge of a letter.
export function readPage(png: Uint8Array): Page | undefined {
  if (!hasPngSignature(png) || png.byteLength < 33) return;
  const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const area = header.getUint32(16) * header.getUint32(20);
  if (!area || area > 11_000_000) return;
  const image = decode(png);
  const { width, height, transparency } = image;
  let { data, channels, depth } = image;
  if (image.palette && channels === 1) {
    data = convertIndexedToRgb(image);
    channels = image.palette[0]!.length;
    depth = 8;
  } else if (depth < 8) {
    // Packed grayscale scans have byte padding at the end of each row.
    const max = (1 << depth) - 1;
    const palette = Array.from({ length: max + 1 }, (_, i) => [i === transparency?.[0] ? 255 : 255 * i / max]);
    return { width, height, pixels: convertIndexedToRgb({ ...image, palette }) };
  }
  if (channels === 1 && depth === 8 && !transparency && data instanceof Uint8Array)
    return { width, height, pixels: data };
  const pixels = new Uint8Array(width * height);
  const max = (1 << depth) - 1;
  for (let i = 0, p = 0; i < pixels.length; i++, p += channels) {
    const gray = channels < 3 ? data[p]! : 0.299 * data[p]! + 0.587 * data[p + 1]! + 0.114 * data[p + 2]!;
    const alpha = channels % 2 === 0 ? data[p + channels - 1]! / max
      : transparency?.every((value, c) => value === data[p + c]) ? 0 : 1;
    pixels[i] = Math.round(255 * (1 - alpha * (1 - gray / max)));
  }
  return { width, height, pixels };
}

// Resample directly from the original page, including a small deskew for
// printed baselines. Coordinates refer to pixel edges, x/y to the box centre.
export function modelPixels(page: Page, box: Line, width: number, height: number, stride = width) {
  const { width: w, height: h, pixels } = page;
  const plane = stride * height;
  const output = new Float32Array(3 * plane);
  for (let y = 0; y < height; y++) {
    const cy = box.y + ((y + 0.5) / height - 0.5) * box.height - 0.5;
    for (let x = 0; x < width; x++) {
      const dx = ((x + 0.5) / width - 0.5) * box.width;
      const px = Math.min(w - 1, Math.max(0, box.x + dx - 0.5));
      const py = Math.min(h - 1, Math.max(0, cy + box.slope * dx));
      const x0 = Math.floor(px), y0 = Math.floor(py);
      const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
      const fx = px - x0, fy = py - y0;
      const top = pixels[y0 * w + x0]! * (1 - fx) + pixels[y0 * w + x1]! * fx;
      const bottom = pixels[y1 * w + x0]! * (1 - fx) + pixels[y1 * w + x1]! * fx;
      output[y * stride + x] = (top * (1 - fy) + bottom * fy) / 127.5 - 1;
    }
  }
  // PP-OCRv6 small uses the same [-1,1] normalization on all three
  // channels. A short text line keeps zero-valued padding on the right.
  output.copyWithin(plane, 0, plane);
  output.copyWithin(plane * 2, 0, plane);
  return output;
}
