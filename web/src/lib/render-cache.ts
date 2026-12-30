// Rendered code and diagrams vary by orders of magnitude. Count both the
// source key and result at two bytes per UTF-16 code unit, plus an entry cap.
export class RenderCache {
  private readonly entries = new Map<string, string>();
  private used = 0;
  private readonly budget: number;

  constructor(bytes = 2 * 1024 * 1024) {
    this.budget = bytes;
  }

  get(key: string) {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }

  private drop(key: string) {
    const value = this.entries.get(key);
    if (value === undefined) return;
    this.used -= (key.length + value.length) * 2;
    this.entries.delete(key);
  }

  set(key: string, value: string) {
    this.drop(key);
    const bytes = (key.length + value.length) * 2;
    if (bytes > this.budget) return;
    while (this.used + bytes > this.budget || this.entries.size >= 96)
      this.drop(this.entries.keys().next().value!);
    this.entries.set(key, value);
    this.used += bytes;
  }
}
