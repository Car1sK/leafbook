// Accept a single complete Markdown fence only. Never extract a plausible
// answer from comments, a partial document or multiple competing payloads.
export function parseCheckJson(body: string): unknown {
  const text = body.trim();
  const wrapped = /^`{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n`{3}$/i.exec(text);
  return JSON.parse(wrapped?.[1] ?? text);
}
