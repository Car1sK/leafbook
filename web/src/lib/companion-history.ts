import type { CompanionEntry, CompanionIdea } from '../../../server/src/shared/companion';

export type Mode = CompanionIdea['kind'];
export type ReadingPosition = { current: string; discovery?: string; expansion?: string };
export const modeFor = (entry?: CompanionEntry): Mode =>
  entry?.insight?.kind === 'expansion' ? 'expansion' : 'discovery';
const prefix = 'leafbook.companion.';
const projectKey = prefix + 'current';
const key = (project: string) => prefix + 'position.' + project;

export function lastProject() {
  try {
    return localStorage.getItem(projectKey);
  } catch {
    return null;
  }
}

function round(entry: CompanionEntry) {
  return entry.insight?.kind === 'expansion' ? (entry.insight.basedOn ?? entry.pair ?? entry.id) : entry.id;
}

// An explicit history selection follows its companion from the same round.
// Switching tabs just restores the other tab, including a standalone idea.
export function selectEntry(
  entries: CompanionEntry[],
  current: CompanionEntry,
  prior?: ReadingPosition,
): ReadingPosition {
  const mode = modeFor(current);
  const other = mode === 'discovery' ? 'expansion' : 'discovery';
  const all = entries.filter((e) => modeFor(e) === other);
  const last = all.find((e) => e.id === prior?.[other]);
  const linked = all.find((e) => round(e) === round(current));
  const mate = last && round(last) === round(current) ? last : (linked ?? last ?? all[0]);
  return { current: current.id, [mode]: current.id, [other]: mate?.id };
}

export function resume(project: string, entries: CompanionEntry[]): ReadingPosition {
  if (!entries.length) return { current: '' };
  try {
    const saved = JSON.parse(localStorage.getItem(key(project)) ?? 'null') as ReadingPosition | null;
    const active = entries.find((e) => e.id === saved?.current);
    if (active && saved) {
      const pos = selectEntry(entries, active);
      const other = modeFor(active) === 'discovery' ? 'expansion' : 'discovery';
      if (entries.some((e) => e.id === saved[other] && modeFor(e) === other)) pos[other] = saved[other];
      return pos;
    }
  } catch {
    /* History is still available when browser storage is disabled. */
  }
  return selectEntry(entries, entries[0]!);
}

// This browser remembers only opaque project and result IDs. Never save input, memory or drafts.
export function rememberPosition(project: string, position: ReadingPosition) {
  try {
    localStorage.setItem(projectKey, project);
    localStorage.setItem(key(project), JSON.stringify(position));
  } catch {
    /* In-memory navigation continues. */
  }
}
export function forgetPosition(project: string) {
  try {
    localStorage.removeItem(key(project));
    if (lastProject() === project) localStorage.removeItem(projectKey);
  } catch {
    /* No durable navigation state in this browser. */
  }
}
