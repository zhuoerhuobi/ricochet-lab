// tsx watch starts workers from the same source tree as the HTTP server.
import { tsImport } from 'tsx/esm/api';
import { workerData } from 'node:worker_threads';
await tsImport('./src/workers/' + workerData.name + '-worker.ts', import.meta.url);
