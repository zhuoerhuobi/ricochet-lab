import { createGame, HZ } from '../engine/game.mjs';
import { Replay } from '../engine/replay.mjs';
import { ArenaAudio } from './sound.mjs';
import { COLORS, Field, HIT_EFFECT_TICKS, controlStatus, slotLabel } from './field.mjs';
import { showRoundResult } from './result.mjs';

const $ = id => document.getElementById(id);
let matchId = new URL(location.href).searchParams.get('match');
const roomEndpoint = id => '/api/live/' + encodeURIComponent(id);
const field = new Field($('board')), audio = new ArenaAudio();
const tickMs = 1000 / HZ;
const keys = {
  ArrowUp: 'forward', KeyW: 'forward', ArrowDown: 'back', KeyS: 'back',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', Space: 'fire',
};
const pressed = new Set();
let job, replay, stream, active = false, lastFrame = 0, animation = 0, latestEvent = 0;
let pending = false, sending = false, firePending = false, sequence = Date.now() * 1000;
let starting = false, changingScreen = false;
let publicServer = false;

function make(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

async function request(url, body, keepalive = false) {
  const response = await fetch(url, body ? {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, keepalive,
  } : undefined);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || '读取比赛失败（HTTP ' + response.status + '）');
  }
  return response.json();
}

function notice(text) {
  $('connection').textContent = text;
  $('connection').hidden = !text;
}

function mountView() {
  field.setRoster(job.bots, job.human);
  $('live-roster').replaceChildren();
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
  const pilot = job.bots[job.human];
  $('live-pilot').textContent = pilot ? '你 · ' + pilot.name : '';
  $('live-pilot').style.setProperty('--team', COLORS[job.human] ?? 'var(--ink)');
  $('live-loadout').textContent = '';
  $('live-seed').textContent = 'SEED ' + job.seed;
  $('live-layout').hidden = false;
}

function updateStatus(game) {
  const remaining = Math.max(0, Math.ceil((game.rules.tickLimit - game.tick) / HZ));
  let time = '剩余 ' + Math.floor(remaining / 60) + ':' + String(remaining % 60).padStart(2, '0');
  if (game.outcome) time = '用时 ' + (game.tick / HZ).toFixed(1) + ' 秒';
  else if (game.settling) time = '清算 ' + ((game.settling.until - game.tick) / HZ).toFixed(1) + ' 秒';
  if ($('live-clock').textContent !== time) $('live-clock').textContent = time;
  $('live-clock').classList.toggle('urgent', !game.outcome && (remaining <= 10 || Boolean(game.settling)));
  let status;
  if (game.outcome) {
    status = game.outcome.winner === null ? '平局' : job.bots[game.outcome.winner].name + ' 获胜';
    active = false;
  } else if (game.settling) status = '残弹清算';
  else if (game.tanks[job.human]?.alive === false) status = '你已出局 · 观战中';
  else status = active ? '对战中' : '准备就绪';
  if ($('game-status').textContent !== status) $('game-status').textContent = status;
  const point = controlStatus(game, job.bots), node = $('control-status');
  if (node.textContent !== point) { node.textContent = point; node.title = point; }
  node.hidden = !point;
  const occupied = game.tanks.map(() => 0);
  for (const bullet of game.bullets) occupied[bullet.owner]++;
  for (const tank of game.tanks) {
    $('driver-' + tank.id).classList.toggle('eliminated', !tank.alive);
    const capacity = tank.maxShots ?? game.rules.maxShots, node = $('ammo-' + tank.id);
    const rank = tank.level ? tank.level + ' 级 · ' : '';
    const text = rank + (tank.alive ? '可用炮弹 ' + (capacity - occupied[tank.id]) + ' / ' + capacity : '已出局');
    if (node.textContent !== text) node.textContent = text;
    if (tank.id === job.human && $('live-loadout').textContent !== text) $('live-loadout').textContent = text;
  }
}

function stopDriving() {
  active = false; pressed.clear(); pending = firePending = false;
  audio.setPlaying(false);
}

function presentOutcome() {
  const { game } = replay;
  if (!game.outcome || !$('live-result').hidden) return;
  stopDriving();
  $('live-start').hidden = true;
  $('live-participants').open = false;
  $('live-rematch').hidden = !job.bots[job.human]?.id;
  showRoundResult($('live-result'), { ...game.outcome, ticks: game.tick, stats: game.tanks }, job.bots, job.human);
  $('live-result').focus({ preventScroll: true });
}

// The last frame can be missed on a disconnected SSE stream. The published round is authoritative.
async function finishRoom(replayUrl) {
  if (!replay?.game.outcome) {
    stopDriving();
    const id = matchId, base = '/runs/' + encodeURIComponent(id);
    const [report, record] = await Promise.all([request(base + '/report.json'), request(base + '/replays/1.json')]);
    if (id !== matchId) return;
    job = { ...report, human: report.bots.findIndex(bot => bot.control === 'human') };
    replay = new Replay(record);
    replay.seek(record.ticks);
    mountView(); updateStatus(replay.game); field.draw(replay);
  }
  presentOutcome();
  $('live-replay').href = replayUrl;
  $('live-replay').hidden = false;
  notice('');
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
  $('live-start').hidden = active || Boolean(snapshot.outcome) || starting;
  if (!active && !snapshot.outcome) $('live-start').disabled = starting;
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
  if (snapshot.outcome) presentOutcome();
  if (!animation) animation = requestAnimationFrame(draw);
}

function drive(fire = false) {
  pending = true;
  firePending ||= fire;
  if (!sending) void sendInput();
}

async function sendInput() {
  sending = true;
  const id = matchId;
  try {
    while (pending && active && id === matchId) {
      pending = false;
      const held = new Set([...pressed].map(key => keys[key]));
      const move = Number(held.has('forward')) - Number(held.has('back'));
      const turn = Number(held.has('right')) - Number(held.has('left'));
      const fire = firePending;
      firePending = false;
      await request(roomEndpoint(id) + '/input', { sequence: ++sequence, move, turn, fire }, true);
    }
  } catch (error) {
    if (active && id === matchId) notice(error.message);
  } finally {
    sending = false;
    if (pending && active) void sendInput();
  }
}

function release() {
  pressed.clear(); firePending = false;
  if (active) drive();
}

const screen = $('live-screen');
function expanded() {
  return document.fullscreenElement === screen || screen.classList.contains('window-full');
}
function syncScreenButton() {
  const full = expanded();
  $('screen-label').textContent = full ? '退出全屏' : '全屏';
  $('live-fullscreen').setAttribute('aria-pressed', String(full));
  $('live-fullscreen').title = full ? '退出全屏（Esc 或 F）' : '全屏（F）';
}
async function enterFullscreen() {
  if (expanded() || changingScreen) return;
  changingScreen = true;
  try {
    if (document.fullscreenEnabled && screen.requestFullscreen) await screen.requestFullscreen();
    else screen.classList.add('window-full');
  } catch { screen.classList.add('window-full'); }
  finally { changingScreen = false; syncScreenButton(); }
}
async function toggleFullscreen() {
  if (changingScreen) return;
  if (!expanded()) return enterFullscreen();
  if (document.fullscreenElement === screen) {
    changingScreen = true;
    try { await document.exitFullscreen(); }
    catch (error) { if (document.fullscreenElement === screen) notice(error.message); }
    finally { changingScreen = false; }
  } else screen.classList.remove('window-full');
  syncScreenButton();
}
$('live-fullscreen').onclick = async event => {
  await toggleFullscreen();
  if (active && event.detail) $('board').focus({ preventScroll: true });
};
document.addEventListener('fullscreenchange', syncScreenButton);

document.addEventListener('keydown', event => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest('input, select, textarea, [contenteditable=true]')) return;
  if (event.code === 'KeyF' && !event.repeat) { event.preventDefault(); void toggleFullscreen(); return; }
  if (event.key === 'Escape') {
    $('live-participants').open = false;
    if (expanded()) { event.preventDefault(); void toggleFullscreen(); }
    return;
  }
  if (event.target.closest('button, a, summary') && (event.key === ' ' || event.key === 'Enter')) return;
  if (event.key === 'Enter' && !event.repeat && !$('live-start').hidden && !$('live-start').disabled) {
    event.preventDefault(); $('live-start').click(); return;
  }
  const key = keys[event.code];
  if (!key || !active || !replay.game.tanks[job.human]?.alive) return;
  event.preventDefault();
  if (event.repeat) return;
  if (key === 'fire') drive(true);
  else { pressed.add(event.code); drive(); }
});
document.addEventListener('keyup', event => {
  if (active && pressed.delete(event.code)) { event.preventDefault(); drive(); }
});
window.addEventListener('blur', release);
document.addEventListener('pointerdown', event => {
  if (!$('live-participants').contains(event.target)) $('live-participants').open = false;
});
document.addEventListener('pointerdown', () => { if (active) audio.unlock(); }, { once: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) release();
  audio.setPlaying(active && !document.hidden);
});

async function startDriving() {
  if (starting || active || replay?.game.outcome) return;
  const id = matchId;
  starting = true;
  $('live-start').disabled = true;
  try {
    await request(roomEndpoint(id) + '/input', { start: true });
    if (id === matchId && !replay.game.outcome) {
      active = true; $('live-start').hidden = true;
      $('board').focus({ preventScroll: true });
    }
  } catch (error) {
    if (id === matchId) { $('live-start').disabled = false; $('live-start').hidden = false; notice(error.message); }
  } finally { if (id === matchId) starting = false; }
}
$('live-start').onclick = () => {
  void enterFullscreen();
  audio.unlock(); void startDriving();
};
function soundButton() {
  $('live-sound').setAttribute('aria-pressed', String(audio.enabled));
  $('live-sound').textContent = audio.enabled ? '静音' : '开启音效与音乐';
}
$('live-sound').onclick = event => {
  audio.toggle(); soundButton();
  if (active && event.detail) $('board').focus({ preventScroll: true });
};
soundButton();

function connectRoom(next, startOnReady = false) {
  stream?.close();
  cancelAnimationFrame(animation);
  animation = latestEvent = 0;
  stopDriving(); starting = false;
  job = next; matchId = job.id;
  replay = { game: createGame(job.seed, 0, job.bots.length, job.engine), events: [] };
  $('live-result').hidden = $('live-replay').hidden = true;
  $('rematch-status').textContent = '';
  $('live-rematch').disabled = false;
  $('live-start').hidden = startOnReady; $('live-start').disabled = true;
  mountView();
  notice('正在连接比赛…');
  const endpoint = roomEndpoint(job.id), events = new EventSource(endpoint + '/events');
  stream = events;
  events.addEventListener('frame', event => {
    if (stream !== events) return;
    if (!$('connection').hidden) notice('');
    frame(JSON.parse(event.data));
    if (startOnReady) { startOnReady = false; void startDriving(); }
  });
  events.addEventListener('done', event => {
    events.close();
    if (stream === events) void finishRoom(JSON.parse(event.data).replay).catch(error => notice(error.message));
  });
  events.addEventListener('failed', event => {
    events.close();
    if (stream !== events) return;
    stopDriving(); $('live-start').disabled = true; notice(JSON.parse(event.data).error);
  });
  events.onerror = async () => {
    if (stream !== events) return;
    audio.setPlaying(false);
    notice('连接中断，正在重连…');
    try {
      const current = await request(endpoint);
      if (stream !== events) return;
      if (current.status === 'complete') { events.close(); await finishRoom(current.replay); }
      else if (current.status === 'failed') { stopDriving(); events.close(); $('live-start').disabled = true; notice(current.error); }
    } catch (error) {
      if (stream === events && events.readyState === EventSource.CLOSED) notice(error.message);
    }
  };
}

$('live-rematch').onclick = async () => {
  if (publicServer) { location.assign('/rooms.html'); return; }
  const button = $('live-rematch');
  if (button.disabled) return;
  button.disabled = true;
  $('rematch-status').textContent = '';
  void enterFullscreen(); audio.unlock();
  try {
    const next = await request('/api/live', { tanks: job.bots.map(bot => bot.id), human: job.bots[job.human].id });
    history.replaceState(null, '', next.play);
    connectRoom(next, true);
  } catch (error) { button.disabled = false; $('rematch-status').textContent = error.message; }
};

async function init() {
  if (!matchId) throw new Error('请从坦克大厅创建真人对局');
  const [current, access] = await Promise.all([request(roomEndpoint(matchId)), request('/api/access')]);
  publicServer = access.publicServer;
  if (publicServer) $('live-rematch').textContent = '进入房间大厅';
  if (current.status === 'complete') return finishRoom(current.replay);
  if (current.status === 'failed') throw new Error(current.error);
  connectRoom(current);
}

window.render_game_to_text = () => JSON.stringify(replay ? {
  tick: replay.game.tick, human: job.human, active, fullscreen: expanded(), resultVisible: !$('live-result').hidden,
  tanks: replay.game.tanks, controlPoint: replay.game.controlPoint, outcome: replay.game.outcome,
} : { active: false, tick: 0 });
void init().catch(error => notice(error.message));
