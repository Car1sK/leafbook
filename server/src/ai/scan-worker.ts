import { parentPort, workerData } from 'node:worker_threads';

if (import.meta.url.endsWith('.ts')) (await import('tsx/esm/api')).register();
const { readScanPages } = await import('./scan-reader.js');

await readScanPages(workerData, (page,text) => {
  parentPort!.postMessage({page,text});
});
parentPort!.postMessage({done:true});
