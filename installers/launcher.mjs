// Installed layout only. Keep the app and Node read-only, with a separate
// library for each user. Existing credential storage is managed by the server.
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const home = homedir();
const env = process.env;
const userDir = (value, fallback) => value && isAbsolute(value) ? value : fallback;
const profile = process.platform === 'win32'
  ? join(userDir(env.LOCALAPPDATA, join(home, 'AppData', 'Local')), 'LeafBook')
  : process.platform === 'darwin'
    ? join(home, 'Library', 'Application Support', 'LeafBook')
    : join(userDir(env.XDG_DATA_HOME, join(home, '.local', 'share')), 'leafbook');

env.STUDY_BOOK_DATA_DIR ||= join(profile, 'data');
env.LEAFBOOK_COMPONENT_ROOT = profile;
env.STUDY_BOOK_OPEN_BROWSER ??= '1';
await import('./app/server/dist/index.js');
