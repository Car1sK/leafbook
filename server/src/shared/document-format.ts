import type { BookSource } from '../types.js';

export const originalFormats = ['pdf', 'pptx'] as const;
export type OriginalFormat = typeof originalFormats[number];

// Older local uploads predate docFormat. The bundled example only has sample text.
export function uploadedDocumentFormat(source: BookSource): OriginalFormat | undefined {
  if (source.kind !== 'file' || (source.provenance ?? 'user') !== 'user' || source.id === 'src_welcome_guide') return;
  return documentFormat(source);
}

export function documentFormat(source: Pick<BookSource, 'title' | 'meta' | 'origin'>): OriginalFormat | undefined {
  const format = source.meta?.docFormat;
  if (format) return format === 'pdf' || format === 'pptx' ? format : undefined;
  const name = source.origin ?? source.title;
  if (source.meta?.slideCount || /\.pptx$/i.test(name)) return 'pptx';
  if (/\.pdf$/i.test(name)) return 'pdf';
}
