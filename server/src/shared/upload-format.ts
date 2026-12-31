export const studyFormats = ['docx', 'epub', 'xlsx', 'csv', 'tsv'] as const;
export const imageFormats = ['png', 'jpeg'] as const;
export type StudyFormat = typeof studyFormats[number];
export type ImageFormat = typeof imageFormats[number];
export type UploadFormat = 'pdf' | 'pptx' | 'text' | StudyFormat | ImageFormat;

export const mediaTypes: Record<Exclude<UploadFormat, 'text'>, string> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  epub: 'application/epub+zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  png: 'image/png',
  jpeg: 'image/jpeg',
};
