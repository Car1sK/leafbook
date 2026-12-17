import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// Browser tests launch Chromium and bundle the reader in each process. Leave
// room on small machines and avoid a burst of simultaneous builds on large ones.
export default defineConfig({
  test: {
    pool: 'forks',
    maxWorkers: Math.min(4, Math.max(1, availableParallelism() - 1)),
    execArgv: ['--no-warnings=ExperimentalWarning'],
  },
});
