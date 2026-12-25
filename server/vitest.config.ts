import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// Browser tests launch Chromium and bundle the reader in each process. Leave
// room on small machines and avoid a burst of simultaneous builds on large ones.
// Windows CI also starts native launchers in temporary directories. Bound
// concurrent forks so those processes do not starve headless browser jobs.
const workers = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true' ? 2 : 4;
export default defineConfig({
  test: {
    pool: 'forks',
    maxWorkers: Math.min(workers, Math.max(1, availableParallelism() - 1)),
    execArgv: ['--no-warnings=ExperimentalWarning'],
  },
});
