import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const RUNS = join(ROOT, 'runs');
export const DATA = join(ROOT, 'arena-data');
export const VIEWER_HOST = 'ricochet.localhost';
