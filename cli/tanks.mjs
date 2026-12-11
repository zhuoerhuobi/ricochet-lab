import { createHash, randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { DATA, ROOT } from './paths.mjs';

export const AVATARS = join(DATA, 'avatars');
export const AVATAR_LIMIT = 2 * 1024 * 1024;
const TANKS = join(DATA, 'tanks');
const STRATEGIES = join(DATA, 'strategies');
const defaults = new Map([
  ['gpt-astra', { name: 'GPT Astra', file: 'bots/vector.mjs', avatar: '/brand/openai.png' }],
  ['gpt-sol', { name: 'GPT Sol', file: 'bots/ember.mjs', avatar: '/brand/openai.png' }],
  ['gemini-carbon', { name: 'Gemini Carbon', file: 'bots/ember.mjs', avatar: '/brand/gemini.png' }],
  ['gemini-neon', { name: 'Gemini Neon', file: 'bots/vector.mjs', avatar: '/brand/gemini.png' }],
]);
export const DEFAULT_TANK_IDS = Object.freeze([...defaults.keys()]);
const difficulties = new Map([['easy', '简单'], ['medium', '中等'], ['hard', '困难']]);
for (const [difficulty, label] of difficulties) {
  defaults.set('practice-' + difficulty, { name: label + '陪练', file: 'bots/' + difficulty + '.mjs' });
}

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function directoryFor(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
    throw new InputError('坦克 ID 需要由小写字母、数字和连字符组成，最长 32 个字符');
  }
  return join(TANKS, id);
}

function cleanName(name) {
  if (typeof name !== 'string' || !name.trim() || [...name.trim()].length > 36 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new InputError('坦克名称需要 1–36 个字符');
  }
  return name.trim();
}

async function atomicWrite(file, bytes) {
  const temporary = file + '.tmp-' + randomUUID();
  try {
    await writeFile(temporary, bytes, { flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function optionalJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function readTank(id) {
  const dir = directoryFor(id), initial = defaults.get(id);
  const [profile, avatar, version] = await Promise.all([
    optionalJson(join(dir, 'profile.json')), optionalJson(join(dir, 'avatar.json')), optionalJson(join(dir, 'strategy.json')),
  ]);
  if (!profile && !initial) throw new InputError('找不到坦克 ' + id, 404);
  const script = version ? join(STRATEGIES, version.sha256 + '.mjs') : join(ROOT, initial?.file ?? 'bots/ember.mjs');
  const strategy = version ?? { file: basename(script), sha256: sha256(await readFile(script)) };
  return { id, name: profile?.name ?? initial.name, avatar: avatar ?? initial?.avatar ?? null, strategy, script };
}

export function publicTank({ id, name, avatar, strategy }) {
  return { id, name, avatar, strategy };
}

export async function listTanks() {
  const files = await readdir(TANKS, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const ids = new Set([...defaults.keys(), ...files.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()]);
  const entries = await Promise.all([...ids].map(id => readTank(id).catch(error => {
    if (error.status === 404) return null;
    throw error;
  })));
  return entries.filter(Boolean).map(publicTank);
}

export async function createTank(id, displayName, difficulty = 'easy') {
  const dir = directoryFor(id), name = cleanName(displayName);
  if (!difficulties.has(difficulty)) throw new InputError('请选择简单、中等或困难');
  if (defaults.has(id)) throw new InputError('坦克 ID 已存在', 409);
  await mkdir(TANKS, { recursive: true });
  // Build the record privately, then publish the directory in one operation.
  const draft = join(DATA, '.tank-' + randomUUID());
  try {
    await mkdir(draft);
    const file = difficulty + '.mjs', bytes = await readFile(join(ROOT, 'bots', file));
    const hash = sha256(bytes);
    await mkdir(STRATEGIES, { recursive: true });
    await atomicWrite(join(STRATEGIES, hash + '.mjs'), bytes);
    await writeFile(join(draft, 'strategy.json'), JSON.stringify({ file, sha256: hash }));
    await writeFile(join(draft, 'profile.json'), JSON.stringify({ name }));
    await rename(draft, dir);
  } catch (error) {
    if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw new InputError('坦克 ID 已存在', 409);
    throw error;
  } finally {
    await rm(draft, { recursive: true, force: true });
  }
  return publicTank(await readTank(id));
}

export async function renameTank(id, displayName) {
  const name = cleanName(displayName);
  await readTank(id);
  const dir = directoryFor(id);
  await mkdir(dir, { recursive: true });
  await atomicWrite(join(dir, 'profile.json'), JSON.stringify({ name }));
  return publicTank(await readTank(id));
}

export async function publishStrategy(id, file) {
  await readTank(id);
  const source = resolve(file);
  if (extname(source) !== '.mjs') throw new InputError('策略入口需要是 .mjs 文件');
  return publishBytes(id, await readFile(source), basename(source));
}

export const STRATEGY_LIMIT = 256 * 1024;
let validating = 0;
export async function validateStrategy(bytes, trial = false) {
  if (bytes.length > STRATEGY_LIMIT) throw new InputError('策略最大 256 KiB', 413);
  if (validating >= 2) throw new InputError('正在校验其他策略，请稍后重试', 429);
  let source;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new InputError('请使用 UTF-8 编码的策略'); }
  validating++;
  try {
    const worker = new Worker(new URL('./validate-strategy.mjs', import.meta.url), {
      workerData: { source, trial }, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new InputError('试运行超时，请简化每一帧的计算')), 5000);
        worker.once('message', ({ error, round }) => error ? reject(new InputError(error)) : resolve(round));
        worker.once('error', reject);
        worker.once('exit', () => reject(new InputError('策略验证线程提前退出')));
      });
    } finally { clearTimeout(timer); await worker.terminate(); }
  } finally { validating--; }
}

export async function publishBytes(id, bytes, file = 'strategy.mjs') {
  const tank = await readTank(id);
  await validateStrategy(bytes);
  const version = { file, sha256: sha256(bytes), runtime: 'quickjs' };
  await mkdir(STRATEGIES, { recursive: true });
  await atomicWrite(join(STRATEGIES, version.sha256 + '.mjs'), bytes);
  const dir = directoryFor(id);
  await mkdir(dir, { recursive: true });
  await atomicWrite(join(dir, 'strategy.json'), JSON.stringify(version));
  return publicTank({ ...tank, strategy: version });
}

export async function setAvatar(id, bytes) {
  await readTank(id);
  if (bytes.length > AVATAR_LIMIT) throw new InputError('头像最大为 2 MiB', 413);
  let ext;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ext = 'png';
  else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ext = 'jpg';
  else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') ext = 'webp';
  else throw new InputError('头像支持 PNG、JPEG 或 WebP', 415);
  const name = sha256(bytes) + '.' + ext;
  await mkdir(AVATARS, { recursive: true });
  await atomicWrite(join(AVATARS, name), bytes);
  const dir = directoryFor(id), url = '/avatars/' + name;
  await mkdir(dir, { recursive: true });
  await atomicWrite(join(dir, 'avatar.json'), JSON.stringify(url));
  return publicTank(await readTank(id));
}

export async function selectTanks(ids) {
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 6 || new Set(ids).size !== ids.length) {
    throw new InputError('请选择 2–6 个不同的坦克实例');
  }
  // Each roster uses its captured metadata and content-addressed entry files.
  return Promise.all(ids.map(async id => {
    const tank = await readTank(id);
    return { id, name: tank.name, avatar: tank.avatar, script: tank.script, ...tank.strategy };
  }));
}
