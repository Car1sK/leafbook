// The UI escapes filenames once. Keep literal percent signs and plus signs,
// including when part of a remote filename has malformed percent encoding.
export function decodedSourceName(encoded: string | undefined, fallback: string): string {
  if (!encoded) return fallback;
  let name: string;
  try {
    name = decodeURIComponent(encoded);
  } catch {
    name = new URLSearchParams('n=' + encoded.replaceAll('+', '%2B').replaceAll('&', '%26')).get('n') ?? '';
  }
  const result = name
    .replaceAll('\0', '')
    .trim()
    .slice(0, 240)
    .replace(/[\uD800-\uDBFF]$/, '');
  return !result || (name.includes('\0') && /^\.[a-z0-9]+$/i.test(result)) ? fallback : result;
}

export function sourceTitle(text: string, fallback = '参考资料') {
  return (
    text
      .replaceAll('\0', '')
      .trim()
      .slice(0, 100)
      .replace(/[\uD800-\uDBFF]$/, '') || fallback
  );
}
