import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// Browser tests bundle the reader and start Chromium in each process. On hosted
// Windows and Intel Mac runners, leave room for the native launch tests too.
const desktopCI = process.env.GITHUB_ACTIONS === 'true' && ['win32', 'darwin'].includes(process.platform);
const workers = desktopCI ? 2 : 4;
export default defineConfig({
  test: {
    pool: 'forks',
    maxWorkers: Math.min(workers, Math.max(1, availableParallelism() - 1)),
    execArgv: ['--no-warnings=ExperimentalWarning'],
  },
});
