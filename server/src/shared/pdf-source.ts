import type { BookSource } from '../types.js';

// Older local uploads predate docFormat. The bundled example only has sample text.
export function isUploadedPdf(source: BookSource) {
  if (source.kind !== 'file' || (source.provenance ?? 'user') !== 'user' || source.id === 'src_welcome_guide') return false;
  return source.meta?.docFormat === 'pdf' ||
    (!source.meta?.docFormat && /\.pdf$/i.test(source.origin ?? source.title));
}
