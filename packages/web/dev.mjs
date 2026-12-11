import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const vite = fileURLToPath(new URL('bin/vite.js', import.meta.resolve('vite/package.json')));
const server = fileURLToPath(new URL('../server/src/index.ts', import.meta.url));
// Keep both children in the terminal's process group. Vite alone owns stdin.
const api = spawn(process.execPath, ['--watch', '--import', 'tsx', server], {
  stdio: ['ignore', 'inherit', 'inherit'],
});
const web = spawn(process.execPath, [vite, ...process.argv.slice(2)], {
  cwd: new URL('.', import.meta.url),
  stdio: 'inherit',
});
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of [api, web]) if (child.exitCode === null) child.kill('SIGTERM');
}
for (const child of [api, web]) child.once('exit', code => stop(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(0));
