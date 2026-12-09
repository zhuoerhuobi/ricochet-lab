import { createGame, HZ } from '../engine/game.mjs';
import { ArenaAudio } from './sound.mjs';
import { COLORS, Field, HIT_EFFECT_TICKS, controlStatus, slotLabel } from './field.mjs';

const $ = id => document.getElementById(id);
const matchId = new URL(location.href).searchParams.get('match');
const endpoint = '/api/live/' + encodeURIComponent(matchId ?? '');
const field = new Field($('board')), audio = new ArenaAudio();
const tickMs = 1000 / HZ;
const keys = {
  ArrowUp: 'forward', KeyW: 'forward', ArrowDown: 'back', KeyS: 'back',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', Space: 'fire',
};
const pressed = new Set();
let job, replay, stream, active = false, lastFrame = 0, animation = 0, latestEvent = 0;
let pending = false, sending = false, firePending = false, sequence = Date.now() * 1000;

function make(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

async function request(path, body, keepalive = false) {
  const response = await fetch(endpoint + path, body ? {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, keepalive,
  } : undefined);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

function notice(text) {
  $('connection').textContent = text;
  $('connection').hidden = !text;
}

function showResult(url) {
  active = false;
  audio.setPlaying(false);
  const link = $('live-replay');
  link.href = url; link.hidden = false;
  $('live-start').hidden = true;
}

function roster() {
  field.setRoster(job.bots);
  for (const [id, bot] of job.bots.entries()) {
    const row = make('div'), badge = make('span', slotLabel(id)), body = make('div'), tag = make('span');
    row.className = 'live-driver'; row.id = 'driver-' + id;
    badge.className = 'insignia tank-avatar'; badge.style.setProperty('--team', COLORS[id]);
    if (bot.avatar) {
      const image = make('img'); image.src = bot.avatar; image.alt = ''; badge.append(image);
    }
    const ammo = make('small'); ammo.id = 'ammo-' + id; ammo.className = 'tank-id';
    body.append(make('strong', bot.name), ammo);
    tag.className = id === job.human ? 'driver-tag human' : 'driver-tag';
    tag.textContent = id === job.human ? '你驾驶' : 'AI';
    row.append(badge, body, tag); $('live-roster').append(row);
  }
}

function updateStatus(game) {
  const time = (game.tick / HZ).toFixed(1) + ' 秒';
  if ($('live-clock').textContent !== time) $('live-clock').textContent = time;
  let status;
  if (game.outcome) {
    status = game.outcome.winner === null ? '平局' : job.bots[game.outcome.winner].name + ' 获胜';
    active = false;
  } else if (game.settling) status = '残弹清算';
  else if (game.tanks[job.human].alive === false) status = '你已出局 · 观战中';
  else status = active ? '对战中' : '准备就绪';
  if ($('game-status').textContent !== status) $('game-status').textContent = status;
  const point = controlStatus(game, job.bots), node = $('control-status');
  if (node.textContent !== point) node.textContent = point;
  node.hidden = !point;
  const occupied = game.tanks.map(() => 0);
  for (const bullet of game.bullets) occupied[bullet.owner]++;
  for (const tank of game.tanks) {
    $('driver-' + tank.id).classList.toggle('eliminated', !tank.alive);
    const capacity = tank.maxShots ?? game.rules.maxShots, node = $('ammo-' + tank.id);
    const rank = tank.level ? tank.level + ' 级 · ' : '';
    const text = rank + (tank.alive ? '可用炮弹 ' + (capacity - occupied[tank.id]) + ' / ' + capacity : '已出局');
    if (node.textContent !== text) node.textContent = text;
  }
}

function draw(now) {
  animation = 0;
  const age = Math.max(0, now - lastFrame) / tickMs;
  const blend = Math.min(1, age), finished = replay.game.outcome;
  field.draw(replay, finished ? 0 : 1 - blend, finished ? age : blend);
  if ((active && age < 1) || (finished && age < HIT_EFFECT_TICKS)) animation = requestAnimationFrame(draw);
}

function frame(snapshot) {
  if (snapshot.tick > 0) active = !snapshot.outcome;
  if (active || snapshot.outcome) $('live-start').hidden = true;
  else $('live-start').disabled = false;
  Object.assign(replay.game, snapshot);
  audio.setPlaying(active && !document.hidden);
  for (const event of snapshot.events) {
    if (event.eventId <= latestEvent) continue;
    latestEvent = event.eventId;
    replay.events.push(event);
    if (snapshot.tick - event.tick <= 6) audio.play(event, replay.game.map.width);
  }
  lastFrame = performance.now();
  updateStatus(replay.game);
  if (!animation) animation = requestAnimationFrame(draw);
}

function drive(fire = false) {
  pending = true;
  firePending ||= fire;
  if (!sending) void sendInput();
}

async function sendInput() {
  sending = true;
  try {
    while (pending && active) {
      pending = false;
      const held = new Set([...pressed].map(key => keys[key]));
      const move = Number(held.has('forward')) - Number(held.has('back'));
      const turn = Number(held.has('right')) - Number(held.has('left'));
      const fire = firePending;
      firePending = false;
      await request('/input', { sequence: ++sequence, move, turn, fire }, true);
    }
  } catch (error) {
    if (active) notice(error.message);
  } finally { sending = false; }
}

function release() {
  pressed.clear(); firePending = false;
  if (active) drive();
}

document.addEventListener('keydown', event => {
  const key = keys[event.code];
  if (!key || !active || replay.game.tanks[job.human].alive === false || event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  if (event.repeat) return;
  if (key === 'fire') drive(true);
  else { pressed.add(event.code); drive(); }
});
document.addEventListener('keyup', event => {
  if (active && pressed.delete(event.code)) { event.preventDefault(); drive(); }
});
window.addEventListener('blur', release);
document.addEventListener('pointerdown', () => { if (active) audio.unlock(); }, { once: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) release();
  audio.setPlaying(active && !document.hidden);
});

$('live-start').onclick = async () => {
  $('live-start').disabled = true;
  audio.unlock();
  try {
    await request('/input', { start: true });
    active = true; $('live-start').hidden = true;
    $('board').focus({ preventScroll: true });
  } catch (error) { $('live-start').disabled = false; notice(error.message); }
};
function soundButton() {
  $('live-sound').setAttribute('aria-pressed', String(audio.enabled));
  $('live-sound').textContent = audio.enabled ? '静音' : '开启音效与音乐';
}
$('live-sound').onclick = () => { audio.toggle(); soundButton(); };
soundButton();

async function init() {
  if (!matchId) throw new Error('请从坦克大厅创建真人对局');
  job = await request('');
  if (job.status === 'complete') { location.replace(job.replay); return; }
  if (job.status === 'failed') throw new Error(job.error);
  replay = { game: createGame(job.seed, 0, job.bots.length, job.engine), events: [] };
  roster();
  $('live-seed').textContent = 'SEED ' + job.seed;
  $('live-layout').hidden = false;
  stream = new EventSource(endpoint + '/events');
  stream.addEventListener('frame', event => {
    if (!$('connection').hidden) notice('');
    frame(JSON.parse(event.data));
  });
  stream.addEventListener('done', event => {
    stream.close(); showResult(JSON.parse(event.data).replay);
  });
  stream.addEventListener('failed', event => {
    active = false; audio.setPlaying(false); stream.close(); notice(JSON.parse(event.data).error);
  });
  stream.onerror = async () => {
    audio.setPlaying(false);
    notice('连接中断，正在重连…');
    try {
      const current = await request('');
      if (current.status === 'complete') { stream.close(); showResult(current.replay); notice(''); }
      else if (current.status === 'failed') { active = false; stream.close(); notice(current.error); }
    } catch (error) {
      if (stream.readyState === EventSource.CLOSED) notice(error.message);
    }
  };
}

window.render_game_to_text = () => JSON.stringify(replay ? {
  tick: replay.game.tick, human: job.human, active, tanks: replay.game.tanks, controlPoint: replay.game.controlPoint, outcome: replay.game.outcome,
} : { active: false, tick: 0 });
void init().catch(error => notice(error.message));
