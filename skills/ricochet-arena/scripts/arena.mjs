#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const usage = `arena rules
arena tank list | show ID | create ID NAME [easy|medium|hard] | name ID NAME | avatar ID IMAGE | publish ID STRATEGY.mjs
arena room list | show ROOM | create NAME [--capacity N] [--password PW] [--seed N]
arena room join ROOM MY_TANK | add ROOM TANK | leave ROOM [SEAT] | play ROOM | remove ROOM SEAT
arena room start ROOM | rematch ROOM | close ROOM | watch ROOM [--password PW]
arena train TANK TANK [TANK...] [--rounds 200] [--seed N] [--jobs N] [--wait]
arena match list | show ID | wait ID | report ID | replay ID [ROUND] | delete ID
环境变量：ARENA（站点根地址）、ARENA_KEY_FILE（主办方签发的文件）、ARENA_ROOM_PASSWORD（房间口令）`;
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  rounds: { type: 'string' }, seed: { type: 'string' }, jobs: { type: 'string' }, capacity: { type: 'string' },
  password: { type: 'string' }, wait: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
} });
const [group, command, id, value, extra] = positionals;
const base = new URL(process.env.ARENA || 'https://tank.zehb.cn:228');
if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(base.hostname))) throw Error('远程站点需要 HTTPS');
const key = process.env.ARENA_KEY_FILE ? (await readFile(process.env.ARENA_KEY_FILE, 'utf8')).trim() : '';
const hash = value => createHash('sha256').update(value).digest('hex');
const state = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'ricochet-arena', hash(base.origin + '/' + key));
const secretPath = (type, id) => join(state, type + '-' + hash(id));
async function secret(type, id) {
  try { return await readFile(secretPath(type, id), 'utf8'); }
  catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
}
async function save(type, id, token) {
  if (!token) return;
  await mkdir(state, { recursive: true, mode: 0o700 });
  const file = secretPath(type, id), tmp = file + '.' + randomUUID();
  await writeFile(tmp, token, { mode: 0o600, flag: 'wx' });
  await rename(tmp, file);
}
function part(value) {
  if (!value || !/^[a-zA-Z0-9-]+$/.test(value)) throw Error('缺少或无效的 ID');
  return value;
}
// Optional DNS override for split-DNS networks. TLS still verifies the game's hostname.
function transport(path, options) {
  const address = process.env.ARENA_IP;
  if (!address) return fetch(base.origin + path, { ...options, redirect: 'error' });
  if (!isIP(address) || base.protocol !== 'https:') throw Error('ARENA_IP 需要 IP 地址和 HTTPS 站点');
  return new Promise((resolve, reject) => {
    const req = httpsRequest(base.origin + path, {
      method: options.method, signal: options.signal, headers: options.headers,
      family: isIP(address), autoSelectFamily: false,
      lookup: (_host, _opts, cb) => cb(null, address, isIP(address)),
    }, res => resolve(new Response(Readable.toWeb(res), { status: res.statusCode })));
    req.on('error', reject);
    req.end(options.body);
  });
}
async function call(path, method = 'GET', data, token, raw = false) {
  if (method !== 'GET' && !key) throw Error('请设置 ARENA_KEY_FILE 指向主办方签发的凭证');
  const headers = {};
  if (key) headers['X-Arena-Key'] = key;
  if (token) headers.Authorization = 'Bearer ' + token;
  if (data !== undefined) headers['Content-Type'] = raw ? 'application/octet-stream' : 'application/json';
  const r = await transport(path, { method, headers, redirect: 'error', signal: AbortSignal.timeout(30000),
    body: raw ? data : JSON.stringify(data) });
  if (!r.ok) throw Error(r.status + ' ' + ((await r.json().catch(() => ({}))).error || r.statusText));
  return r.json();
}
function numbers(...keys) {
  const options = {};
  for (const k of keys) if (values[k] !== undefined) {
    const v = Number(values[k]);
    if (!values[k].trim() || !Number.isSafeInteger(v)) throw Error(k + ' 需要是整数');
    options[k] = v;
  }
  return options;
}
async function waitMatch(id) {
  for (;;) {
    const job = await call('/api/matches/' + part(id));
    if (job.status === 'failed') throw Error(job.error || '训练失败');
    if (job.status === 'complete') return job;
    await sleep(800);
  }
}
async function run() {
  if (values.help || !group || group === 'help') return usage;
  if (group === 'rules') return call('/api/rules');
  if (group === 'train') {
    const job = await call('/api/training', 'POST', { tanks: positionals.slice(1), ...numbers('seed','rounds','jobs') });
    await save('match', job.id, job.ownerToken); delete job.ownerToken;
    return values.wait ? waitMatch(job.id) : job;
  }
  if (group === 'tank') {
    if (command === 'list') return call('/api/tanks');
    const path = '/api/tanks/' + part(id);
    if (command === 'show') return call(path);
    if (command === 'create') {
      const tank = await call('/api/tanks', 'POST', { id, name: value, difficulty: extra });
      await save('tank', id, tank.ownerToken); delete tank.ownerToken;
      return tank;
    }
    const owner = await secret('tank', id);
    if (command === 'name') return call(path,'PATCH',{ name: value },owner);
    if (command === 'publish' || command === 'avatar') {
      if (command === 'publish' && !value?.endsWith('.mjs')) throw Error('请选择单文件 .mjs 策略');
      return call(path + (command === 'publish' ? '/strategy' : '/avatar'), 'PUT', await readFile(value), owner, true);
    }
  }
  if (group === 'room') {
    const password = values.password ?? process.env.ARENA_ROOM_PASSWORD;
    if (command === 'list') return call('/api/rooms');
    if (command === 'create') {
      const {room,hostToken} = await call('/api/rooms','POST',{ name:id, password, ...numbers('capacity','seed') });
      await save('host',room.id,hostToken);
      return room;
    }
    const path = '/api/rooms/' + part(id), host = await secret('host',id);
    if (command === 'show') return call(path);
    if (command === 'join' || command === 'add') {
      const tankId = part(value);
      const result = await call(path + '/join','POST',{ kind:'bot',tankId,password },command === 'add' ? host : await secret('tank',tankId));
      if (command === 'join') {
        await save('seat', id, result.seatToken);
        await save('seat', id + '/' + result.seatId, result.seatToken);
      }
      return { room: result.room, seatId: result.seatId };
    }
    if (command === 'watch') {
      const watch = await call(path + '/join','POST',{kind:'spectator',password},host || await secret('seat',id));
      const res = await transport(path + '/events', { headers:{ Authorization:'Bearer '+watch.seatToken }, redirect:'error' });
      if (!res.ok) throw Error('观战失败 ' + res.status);
      for await (const bytes of res.body) process.stdout.write(bytes);
      return;
    }
    if (command === 'play') return base.origin + '/rooms.html?room=' + part(id);
    if (command === 'leave') return call(path+'/leave','POST',{},await secret('seat',value ? id+'/'+part(value) : id));
    if (command === 'remove') return call(path+'/leave','POST',{seatId:part(value)},host);
    if (['start','rematch','close'].includes(command)) return call(path+'/'+command,'POST',{},host);
  }
  if (group === 'match') {
    if (command === 'list') return call('/api/matches');
    const path = '/api/matches/' + part(id);
    if (command === 'show') return call(path);
    if (command === 'wait') return waitMatch(id);
    if (command === 'delete') return call(path,'DELETE',undefined,await secret('match',id));
    if (command === 'report') return call('/runs/'+id+'/report.json');
    if (command === 'replay') {
      const round = Number(value ?? 1);
      if (!Number.isSafeInteger(round) || round < 1) throw Error('局号从 1 开始');
      return call('/runs/'+id+'/replays/'+round+'.json');
    }
  }
  throw Error(usage);
}
try {
  const result = await run();
  if (result !== undefined) console.log(typeof result === 'string' ? result : JSON.stringify(result,null,2));
} catch (error) { console.error(error.message, error.cause?.message ?? ''); process.exitCode = 1; }
