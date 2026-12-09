import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DATA } from './paths.mjs';
import { InputError, readTank } from './tanks.mjs';
import { requireOwner } from './ownership.mjs';

const grants = join(DATA, 'cli-keys');
const filename = key => createHash('sha256').update(key).digest('hex') + '.json';

export async function requireCli(request) {
  const key = request.headers['x-arena-key'];
  if (typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)) {
    try { return JSON.parse(await readFile(join(grants, filename(key)), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  throw new InputError('需要有效的 CLI 凭证', 403);
}

export async function requireTankAccess(request, id) {
  const grant = await requireCli(request);
  if (!grant.tanks.includes(id)) await requireOwner(request, 'tanks', id);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [out, ...tanks] = process.argv.slice(2);
  if (!out) throw Error('用法：node cli/cli-access.mjs 私密凭证文件 [允许管理的已有坦克ID ...]');
  for (const id of tanks) await readTank(id);
  const key = randomBytes(32).toString('hex');
  await mkdir(dirname(resolve(out)), { recursive: true, mode: 0o700 });
  await mkdir(grants, { recursive: true, mode: 0o700 });
  await writeFile(out, key + '\n', { mode: 0o600, flag: 'wx' });
  try { await writeFile(join(grants, filename(key)), JSON.stringify({ tanks }), { mode: 0o600, flag: 'wx' }); }
  catch (error) { await rm(out); throw error; }
  console.log('已签发。撤销时删除服务器 arena-data/cli-keys/' + filename(key));
}
