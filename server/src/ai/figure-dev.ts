// The dev command loads TypeScript directly. Register the same loader
// used by the document importer before resolving relative ESM imports.
import { register } from 'tsx/esm/api';
register();
await import('./figures-worker.js');
