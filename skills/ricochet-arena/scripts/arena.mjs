#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import dns from 'node:dns';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const commands = {
  help: '', modes: '', rules: '[--mode ID]', ranked: '[--mode ID]',
  'tank list': '', 'tank show': 'ID', 'tank create': 'ID NAME [easy|medium|hard]',
  'tank name': 'ID NAME', 'tank avatar': 'ID IMAGE', 'tank publish': 'ID STRATEGY.mjs [--note TEXT]',
  'tank versions': 'ID', 'tank rollback': 'ID VERSION_NO|SHA256',
  trial: 'STRATEGY.mjs [--opponent TANK_ID] [--seed N] [--mode ID]',
  'room list': '', 'room show': 'ROOM', 'room create': 'NAME [--capacity N] [--password PW] [--seed N] [--mode ID]',
  'room join': 'ROOM MY_TANK [--password PW]', 'room add': 'ROOM TANK [--password PW]',
  'room leave': 'ROOM [SEAT]', 'room remove': 'ROOM SEAT', 'room play': 'ROOM',
  'room start': 'ROOM', 'room rematch': 'ROOM', 'room close': 'ROOM', 'room watch': 'ROOM [--password PW]',
  train: 'TANK TANK [TANK...] [--rounds 200] [--seed N] [--jobs N] [--mode ID] [--wait]',
  'match list': '[--kind K] [--mode ID] [--tank ID]', 'match show': 'ID', 'match wait': 'ID',
  'match report': 'ID', 'match replay': 'ID [ROUND]', 'match delete': 'ID',
};
const usage = cmd => ('arena ' + cmd + ' ' + commands[cmd]).trimEnd();
const help = Object.keys(commands).map(usage).join('\n') +
  '\n\n环境变量 ARENA、ARENA_KEY_FILE、ARENA_ROOM_PASSWORD、ARENA_IP、XDG_CONFIG_HOME';
const hash = text => createHash('sha256').update(text).digest('hex');
const segment = id => {
  if (!id || id === '.' || id === '..') throw Error('缺少或无效的 ID');
  return encodeURIComponent(id);
};
function integer(value, label) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error(label + ' 需要是非负整数');
  return Number(value);
}
function query(path, fields) {
  const params = new URLSearchParams(Object.entries(fields).filter(([, v]) => v !== undefined));
  return params.size ? path + '?' + params : path;
}
function imageType(bytes, file) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(file).toLowerCase()];
  if (!type) throw Error('头像须为 PNG、JPEG 或 WebP');
  return type;
}
async function strategy(file) {
  if (!file.endsWith('.mjs')) throw Error('策略须为单个 UTF-8 .mjs 文件');
  return readFile(file, 'utf8');
}

// Only DNS resolution changes in this CLI process. Both fetch and WebSocket retain
// the original URL, TLS server name, certificate verification and Host header.
function useAddress(origin, address) {
  if (!address) return;
  const family = isIP(address);
  if (!family || origin.protocol !== 'https:' || isIP(origin.hostname.replace(/^\[|\]$/g, ''))) {
    throw Error('ARENA_IP 需要 IP 地址且 ARENA 必须使用 HTTPS 域名');
  }
  const lookup = dns.lookup;
  dns.lookup = function (host, options, callback) {
    if (host !== origin.hostname) return lookup.apply(this, arguments);
    if (typeof options === 'function') { callback = options; options = {}; }
    queueMicrotask(() => options?.all ? callback(null, [{ address, family }]) : callback(null, address, family));
  };
}
async function saved(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function save(file, token, firstWins = false) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID();
  try {
    await writeFile(tmp, token, { flag: 'wx', mode: 0o600 });
    if (firstWins) {
      // Concurrent first-time commands must agree on the same pilot session.
      try { await link(tmp, file); }
      catch (error) { if (error.code !== 'EEXIST') throw error; return await saved(file); }
    } else await rename(tmp, file);
    return token;
  } finally { await rm(tmp, { force: true }); }
}

function streamRoom(origin, path, token) {
  const url = new URL('/ws' + path, origin);
  url.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('token', token);
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.addEventListener('message', ({ data }) => {
      try {
        const msg = JSON.parse(data);
        process.stdout.write(JSON.stringify(msg) + '\n');
        if (msg.type === 'error') throw Error(msg.error.code + ' ' + msg.error.message);
        if (msg.type === 'room' && msg.room.status === 'failed') throw Error('房间比赛失败');
        if (msg.type === 'done') { socket.close(1000); resolve(); }
      } catch (error) { socket.close(); reject(error); }
    });
    socket.addEventListener('error', () => reject(Error('房间 WebSocket 连接失败')));
    socket.addEventListener('close', ({ code }) => {
      if ([1000, 1001, 1005].includes(code)) resolve();
      else reject(Error('房间 WebSocket 关闭 (' + code + ')'));
    });
  });
}

async function main() {
  const strings = ['mode', 'opponent', 'note', 'rounds', 'seed', 'jobs', 'capacity', 'password', 'kind', 'tank'];
  const { positionals, values: opt } = parseArgs({ allowPositionals: true, options: {
    ...Object.fromEntries(strings.map(k => [k, { type: 'string' }])), wait: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  const group = positionals.shift();
  if (!group || group === 'help' || opt.help) return help;
  const cmd = ['tank', 'room', 'match'].includes(group) ? group + ' ' + (positionals.shift() ?? '') : group;
  if (!Object.hasOwn(commands, cmd)) throw Error('未知命令。使用 arena help 查看用法');
  const syntax = commands[cmd];
  const allowed = new Set(Array.from(syntax.matchAll(/--([\w-]+)/g), m => m[1]));
  if (Object.keys(opt).some(key => !allowed.has(key))) throw Error(usage(cmd));
  const args = syntax.split('[--')[0].trim().split(/\s+/).filter(Boolean);
  const required = args.filter(s => !s.startsWith('[')).length;
  if (positionals.length < required || (cmd !== 'train' && positionals.length > args.length)) throw Error(usage(cmd));
  const [id, value, extra] = positionals;
  const origin = new URL(process.env.ARENA || 'https://tank.zehb.cn:228');
  if (origin.username || origin.password || (origin.protocol !== 'https:' &&
      !(origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)))) {
    throw Error('ARENA 需要 HTTPS，只有回环地址可用 HTTP');
  }
  useAddress(origin, process.env.ARENA_IP);
  const keyFile = process.env.ARENA_KEY_FILE, key = keyFile ? (await readFile(keyFile, 'utf8')).trim() : '';
  if (keyFile && !key) throw Error('ARENA_KEY_FILE 是空文件');
  const state = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'ricochet-arena', hash(origin.origin + '/' + key));
  const call = async (path, method = 'GET', body, token, mime = 'application/json') => {
    const headers = {};
    if (key) headers['X-Arena-Key'] = key;
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = mime;
    const response = await fetch(origin.origin + '/api/v2' + path, { method, headers, redirect: 'error',
      signal: AbortSignal.timeout(45_000), body: mime === 'application/json' ? JSON.stringify(body) : body });
    if (!response.ok) {
      const { error } = await response.json().catch(() => ({}));
      throw Error('HTTP ' + response.status + ' ' + (error ? error.code + ' ' + error.message : response.statusText));
    }
    return response.json();
  };
  const pilot = async (create = false) => {
    if (key) return undefined; // The grant itself identifies the pilot and its allowed tanks.
    const file = join(state, 'pilot'), token = await saved(file);
    if (token || !create) return token;
    return save(file, (await call('/pilots/bootstrap', 'POST', {})).token, true);
  };
  const matchFile = id => join(state, 'matches', hash(id));
  const waitMatch = async id => {
    for (;;) {
      const job = await call('/matches/' + segment(id));
      if (job.status === 'complete') return job;
      if (job.status === 'failed') throw Error('比赛 ' + id + ' 失败：' + job.error);
      await sleep(500);
    }
  };
  const n = k => opt[k] === undefined ? undefined : integer(opt[k], '--' + k);
  const modeId = opt.mode, password = opt.password ?? process.env.ARENA_ROOM_PASSWORD;

  if (cmd === 'modes') return call('/modes');
  if (cmd === 'rules' || cmd === 'ranked') return call(query(cmd === 'rules' ? '/rules' : '/ranked/preview', { modeId }));
  if (cmd === 'trial') return call('/workshop/trial', 'POST', { source: await strategy(id), opponentTankId: opt.opponent, seed: n('seed'), modeId });
  if (group === 'tank') {
    if (cmd === 'tank list') return call('/tanks');
    if (cmd === 'tank create') return call('/tanks', 'POST', { id, name: value, difficulty: extra }, await pilot(true));
    const path = '/tanks/' + segment(id);
    if (cmd === 'tank show') return call(path);
    if (cmd === 'tank versions') return call(path + '/versions');
    const token = await pilot();
    if (cmd === 'tank name') return call(path, 'PATCH', { name: value }, token);
    if (cmd === 'tank avatar') {
      const bytes = await readFile(value);
      return call(path + '/avatar', 'PUT', bytes, token, imageType(bytes, value));
    }
    if (cmd === 'tank publish') {
      const source = await strategy(value);
      return opt.note === undefined ? call(path + '/strategy', 'PUT', source, token, 'text/javascript')
        : call(path + '/strategy', 'PUT', { source, note: opt.note }, token);
    }
    if (cmd === 'tank rollback') {
      const target = /^[0-9a-f]{64}$/i.test(value) ? { sha256: value.toLowerCase() } : { versionNo: integer(value, '版本号') };
      return call(path + '/rollback', 'POST', target, token);
    }
  }
  if (group === 'room') {
    if (cmd === 'room list') return call('/rooms');
    const roomDir = room => join(state, 'rooms', hash(room));
    if (cmd === 'room create') {
      const { room, hostToken } = await call('/rooms', 'POST', { name: id, capacity: n('capacity'), password, seed: n('seed'), modeId }, await pilot(true));
      await save(join(roomDir(room.id), 'host'), hostToken);
      return room;
    }
    const path = '/rooms/' + segment(id);
    if (cmd === 'room show') return call(path);
    if (cmd === 'room play') return origin.origin + path;
    const dir = roomDir(id), seatFile = seatId => join(dir, 'seats', hash(seatId));
    const host = await saved(join(dir, 'host'));
    if (['room add', 'room remove', 'room start', 'room rematch', 'room close'].includes(cmd) && !host) {
      throw Error('当前站点和凭证下没有此房间的房主令牌');
    }
    const findSeat = async seatId => {
      const ids = seatId ? [seatId] : (await call(path)).seats.map(s => s.id).reverse();
      for (const id of ids) {
        const token = await saved(seatFile(id));
        if (token) return { id, token };
      }
    };
    if (cmd === 'room add' || cmd === 'room join') {
      const { room, seatId, seatToken } = await call(path + '/join', 'POST', { kind: 'bot', tankId: value, password },
        cmd === 'room add' ? host : await pilot());
      await save(seatFile(seatId), seatToken);
      return { room, seatId };
    }
    if (cmd === 'room watch') {
      const file = join(dir, 'spectator');
      const token = host || await saved(file) || (await findSeat())?.token ||
        await save(file, (await call(path + '/join', 'POST', { kind: 'spectator', password })).seatToken);
      return streamRoom(origin, path, token);
    }
    if (cmd === 'room leave' || cmd === 'room remove') {
      const seat = cmd === 'room remove' ? { id: value, token: host } : await findSeat(value);
      if (!seat) throw Error('当前站点和凭证下没有此席位令牌');
      const room = await call(path + '/leave', 'POST', { seatId: seat.id }, seat.token);
      await rm(seatFile(seat.id), { force: true });
      return room;
    }
    const room = await call(path + '/' + cmd.split(' ')[1], 'POST', undefined, host);
    if (cmd === 'room close') await rm(dir, { recursive: true, force: true });
    if (cmd === 'room start' && !key) {
      const token = await pilot();
      if (token) await save(matchFile(room.matchId), token);
    }
    return room;
  }
  if (cmd === 'train') {
    const token = await pilot(true);
    const job = await call('/training', 'POST', { tanks: positionals, rounds: n('rounds') ?? 200, seed: n('seed'), jobs: n('jobs'), modeId }, token);
    if (token) await save(matchFile(job.id), token);
    return opt.wait ? waitMatch(job.id) : job;
  }
  if (cmd === 'match list') return call(query('/matches', { kind: opt.kind, modeId, tankId: opt.tank }));
  const path = '/matches/' + segment(id);
  if (cmd === 'match show') return call(path);
  if (cmd === 'match wait') return waitMatch(id);
  if (cmd === 'match report') return call(path + '/report');
  if (cmd === 'match replay') return call(path + '/replays/' + integer(value ?? '1', '局号'));
  if (cmd === 'match delete') {
    const result = await call(path, 'DELETE', undefined, key ? undefined : await saved(matchFile(id)) || await pilot());
    await rm(matchFile(id), { force: true });
    return result;
  }
}

try {
  const result = await main();
  if (result !== undefined) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message + (error.cause?.message ? ' (' + error.cause.message + ')' : ''));
  process.exitCode = 1;
}
