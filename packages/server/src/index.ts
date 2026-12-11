import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createApp } from './app.js';
import { repoRoot } from './db/seed.js';

const { values } = parseArgs({ options: {
  host: { type: 'string' }, port: { type: 'string' }, 'data-dir': { type: 'string' }, 'runs-dir': { type: 'string' },
  'public-origin': { type: 'string' }, 'training-workers': { type: 'string' }, 'room-workers': { type: 'string' },
  'web-dist-dir': { type: 'string' }, 'skills-dir': { type: 'string' },
} });
const env = process.env, builtWeb = join(repoRoot, 'packages/web/dist');
const count = (value: string | undefined) => value === undefined ? undefined : Number(value);
const app = createApp({
  dataDir: values['data-dir'] ?? env.ARENA_DATA_DIR ?? join(repoRoot, 'arena-data'),
  runsDir: values['runs-dir'] ?? env.ARENA_RUNS_DIR ?? join(repoRoot, 'runs'),
  publicOrigin: values['public-origin'] ?? env.PUBLIC_ORIGIN, trainingWorkers: count(values['training-workers'] ?? env.TRAINING_WORKERS),
  roomWorkers: count(values['room-workers'] ?? env.ROOM_WORKERS), skillsDir: values['skills-dir'],
  webDistDir: values['web-dist-dir'] ?? (existsSync(join(builtWeb, 'index.html')) ? builtWeb : undefined),
});
const stop = () => { void app.close().catch(error => { console.error(error); process.exitCode = 1; }); };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  const address = await app.listen({ host: values.host ?? env.BIND_HOST ?? '127.0.0.1', port: Number(values.port ?? env.PORT ?? 4173) });
  console.log('Ricochet Arena listening on', address);
} catch (error) { await app.close(); throw error; }
