import { HZ, radians } from '../engine/game.mjs';
import { randomFrom } from '../engine/maze.mjs';
import { Replay } from '../engine/replay.mjs';
import { COLORS, Field, HIT_EFFECT_TICKS, slotLabel } from './field.mjs';

const $ = id => document.getElementById(id);
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const reasonNames = { direct: '直接命中', ricochet: '反弹命中', self: '反弹自伤', mutual: '全员出局', timeout: '限时平局' };
const number = new Intl.NumberFormat('zh-CN');
const pad = n => String(n).padStart(3, '0');
const stamp = ticks => {
  const s = Math.floor(ticks / HZ);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + '.' + Math.floor((ticks % HZ) * 10 / HZ);
};
const clock = ticks => (ticks / HZ).toFixed(1) + 's';
const field = new Field($('board'));
const speeds = [0.5, 1, 2, 4];
let report, replay, base, visible = [], roundId = 1, requestId = 0;
let view = 'replay', playing = false, speed = 1, carry = 0, frame = 0, lastTime = null;
let audio, impactSound, muted = true;
const displayed = { replay: null, tick: -1, settling: null, playing: false, view: '' };

async function json(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('读取失败（HTTP ' + response.status + '）');
  return response.json();
}

function notice(text) {
  $('message').textContent = text;
  $('message').hidden = !text;
}

function locationForSelection() {
  const url = new URL(location.href);
  url.searchParams.set('run', report.id);
  url.searchParams.set('round', roundId);
  if (view === 'report') url.searchParams.set('view', 'report');
  else url.searchParams.delete('view');
  history.replaceState(null, '', url);
}

function showView(next) {
  view = next;
  if (view === 'report') setPlaying(false);
  $('studio').hidden = $('telemetry').hidden = view !== 'replay';
  $('report').hidden = view !== 'report';
  $('nav-replay').setAttribute('aria-current', view === 'replay' ? 'page' : 'false');
  $('nav-report').setAttribute('aria-current', view === 'report' ? 'page' : 'false');
  document.querySelector('.keys').hidden = view !== 'replay';
  if (report) locationForSelection();
  if (replay) updateControls();
}

function fillReport() {
  const { bots, summary, count } = report;
  field.setRoster(bots);
  $('series-mode').textContent = bots.length === 2 ? '1V1' : 'FFA';
  if (bots.length === 2) $('series-title').append(element('span', '', bots[0].name), element('em', '', 'vs'), element('span', '', bots[1].name));
  else $('series-title').textContent = bots.length + ' 人迷宫混战';
  $('series-count').textContent = count + ' 局';
  $('series-seed').textContent = 'SEED ' + report.seed;
  $('download').href = base + '/report.json';
  $('draws').textContent = '平局 ' + summary.draws;
  [...summary.wins, summary.draws].forEach((value, i) => {
    if (!value) return;
    const bar = element('i');
    bar.style.flex = value; bar.style.background = i < bots.length ? COLORS[i] : '#6c786e';
    $('win-bar').append(bar);
  });
  $('report-date').textContent = new Date(report.startedAt).toLocaleDateString('zh-CN');
  for (const [title, value] of [
    ['批跑耗时', (summary.elapsedMs / 1000).toFixed(2) + ' s'],
    ['模拟帧 / 秒', number.format(summary.ticksPerSecond)],
    ['平均局时', clock(summary.ticks / count)],
  ]) {
    const node = element('div', 'metric');
    node.append(element('span', '', title), element('strong', '', value));
    $('metrics').append(node);
  }
  for (const [reason, label] of Object.entries(reasonNames)) {
    const row = element('div', 'cause'), track = element('div', 'cause-track'), fill = element('i');
    fill.style.width = (100 * summary.reasons[reason] / count) + '%';
    track.append(fill);
    row.append(element('span', '', label), track, element('b', '', summary.reasons[reason] + ' 局'));
    $('causes').append(row);
  }
  for (const [label, values] of [
    ['胜率', summary.wins.map(n => (n / count * 100).toFixed(1) + '%')],
    ...(report.engine === '1.0' ? [] : [['击毁对手', summary.totals.map(v => number.format(v.kills))]]),
    ['开火总数', summary.totals.map(v => number.format(v.shots))],
    ['弹墙次数', summary.totals.map(v => number.format(v.bounces))],
    ['自伤出局', summary.totals.map(v => number.format(v.selfHits))],
    ['场均移动距离', summary.totals.map(v => number.format(Math.round(v.distance / count)))],
  ]) {
    const row = element('tr');
    row.append(element('td', '', label), ...values.map(v => element('td', '', v)));
    $('compare').append(row);
  }
  $('scoreline').classList.toggle('many', bots.length > 2);
  $('telemetry').classList.toggle('many', bots.length > 2);
  bots.forEach((bot, side) => {
    const color = COLORS[side];
    const score = element('div', 'seat-score');
    score.style.setProperty('--team', color);
    const scoreName = element('span', '', bot.name);
    scoreName.title = bot.name;
    score.append(element('b', '', summary.wins[side]), scoreName);
    $('scoreline').append(score);
    const header = element('th', '', bot.name);
    header.style.color = color;
    $('compare-header').append(header);
    const panel = element('div', 'pilot'), text = element('div'), data = element('div', 'pilot-data');
    panel.style.setProperty('--team', color);
    panel.id = 'pilot-' + side;
    const shots = element('b', '', '0'), bounces = element('b', '', '0');
    shots.id = 'shots-' + side; bounces.id = 'bounces-' + side;
    const metadata = bot.id ? bot.id + ' · ' + bot.sha256.slice(0, 7) : bot.file;
    text.append(element('strong', '', bot.name), element('small', '', metadata));
    if (bot.id) text.title = bot.file + ' · ' + bot.sha256;
    data.append('开火 ', shots, element('br'), '反弹 ', bounces);
    const badge = element('span', 'insignia', slotLabel(side));
    if (bot.avatar) {
      const image = element('img');
      image.src = bot.avatar; image.alt = ''; badge.append(image);
    }
    panel.append(badge, text, data);
    $('telemetry').append(panel);
    $('filter').add(new Option(bot.name + ' 胜', String(side)));
  });
  $('filter').add(new Option('平局', 'draw'));
  $('engine-state').textContent = '引擎 v' + report.engine;
}

function renderList() {
  const filter = $('filter').value;
  visible = report.rounds.filter(r => filter === 'all' || (r.winner === null ? 'draw' : String(r.winner)) === filter);
  const fragment = document.createDocumentFragment();
  for (const row of visible) {
    const button = element('button', 'round-row'), winner = element('span', 'winner');
    const pip = element('i', row.winner === 1 ? 'pip square' : 'pip');
    if (row.winner !== null) pip.style.setProperty('--team', COLORS[row.winner]);
    const label = row.winner === null ? reasonNames[row.reason] : report.bots[row.winner].name;
    winner.append(pip, document.createTextNode(label));
    button.append(element('span', 'num', '#' + pad(row.id)), winner, element('time', '', clock(row.ticks)));
    button.dataset.round = row.id;
    button.setAttribute('aria-label', '第 ' + row.id + ' 局，' + label + '，' + reasonNames[row.reason]);
    button.setAttribute('aria-current', String(row.id === roundId));
    fragment.append(button);
  }
  if (!visible.length) fragment.append(element('p', '', '本次系列赛没有这类对局。'));
  $('rounds').replaceChildren(fragment);
  $('list-count').textContent = visible.length + ' / ' + report.count + ' 局';
  selectListRow(false);
}

function selectListRow(scroll) {
  const list = $('rounds');
  const old = list.querySelector('[aria-current=true]');
  old?.setAttribute('aria-current', 'false');
  const selected = list.querySelector('[data-round="' + roundId + '"]');
  selected?.setAttribute('aria-current', 'true');
  if (scroll && selected) {
    const offset = selected.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (offset < 0 || offset + selected.offsetHeight > list.clientHeight) list.scrollTop += offset - list.clientHeight / 2;
  }
  const at = visible.findIndex(row => row.id === roundId);
  $('previous').disabled = at <= 0;
  $('next').disabled = at < 0 || at >= visible.length - 1;
}

function setPlaying(on) {
  cancelAnimationFrame(frame); lastTime = null; carry = 0;
  playing = Boolean(on && replay && view === 'replay');
  if (playing && replay.game.tick >= replay.record.ticks) replay.seek(0);
  if (playing) frame = requestAnimationFrame(animate);
  updateControls();
}

function updateControls(force = false) {
  if (!replay || !report) return;
  const { game, record } = replay;
  const changed = displayed.replay !== replay || displayed.playing !== playing ||
    displayed.view !== view || displayed.settling !== game.settling;
  if (!force && !changed && (displayed.tick === game.tick || (playing && game.tick - displayed.tick < 3))) return;
  if (changed || displayed.tick === record.ticks || game.outcome) {
    let status = playing ? '播放中' : '已暂停';
    if (game.outcome) {
      const winner = game.outcome.winner === null ? '平局' : report.bots[game.outcome.winner].name + ' 胜';
      status = winner + ' · ' + reasonNames[game.outcome.reason];
    } else if (game.settling) status = '残弹清算';
    $('play-status').textContent = status;
    $('play-status').classList.toggle('running', playing);
    $('play').classList.toggle('playing', playing);
    $('play').setAttribute('aria-label', playing ? '暂停回放' : game.outcome ? '重新播放' : '播放回放');
    $('duration').textContent = stamp(record.ticks);
    $('timeline').max = record.ticks;
    $('round-meta').textContent = view === 'report' ? 'ENGINE ' + report.engine + '  /  ' + report.jobs + ' 个工作线程'
      : 'MAP ' + record.seed + '  /  座位轮换 ' + (record.rotation ?? Number(record.swapped)) + '  /  校验 ' + record.digest;
  }
  const time = stamp(game.tick);
  if ($('position').textContent !== time) $('position').textContent = time;
  $('timeline').value = game.tick;
  $('timeline').setAttribute('aria-valuetext', clock(game.tick) + ' / ' + clock(record.ticks));
  $('timeline').style.setProperty('--progress', (100 * game.tick / record.ticks) + '%');
  for (const tank of game.tanks) {
    const shots = $('shots-' + tank.id), bounces = $('bounces-' + tank.id);
    if (shots.textContent !== String(tank.shots)) shots.textContent = tank.shots;
    if (bounces.textContent !== String(tank.bounces)) bounces.textContent = tank.bounces;
    $('pilot-' + tank.id).classList.toggle('eliminated', !tank.alive);
  }
  displayed.replay = replay; displayed.tick = game.tick; displayed.settling = game.settling;
  displayed.playing = playing; displayed.view = view;
}

function synthesizeImpact(context) {
  const rate = context.sampleRate, length = Math.round(rate * 0.19);
  const buffer = context.createBuffer(1, length, rate), samples = buffer.getChannelData(0);
  const random = randomFrom(5187);
  let phase = 0, lowNoise = 0;
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    const noise = random() * 2 - 1;
    lowNoise += (noise - lowNoise) * 0.09;
    phase += 2 * Math.PI * (43 + 95 * Math.exp(-28 * t)) / rate;
    const crack = (noise - lowNoise) * 0.28 * Math.exp(-95 * t);
    const body = (Math.sin(phase) * 0.38 + lowNoise * 0.33) * Math.exp(-27 * t);
    const metal = (Math.sin(t * 2 * Math.PI * 740) + Math.sin(t * 2 * Math.PI * 1113)) * 0.025 * Math.exp(-46 * t);
    samples[i] = (crack + body + metal) * Math.min(1, i / 18);
  }
  return buffer;
}

function beep(type) {
  if (muted || !audio || audio.state !== 'running') return;
  if (type === 'hit') {
    const source = audio.createBufferSource();
    source.buffer = impactSound; source.connect(audio.destination); source.start();
    return;
  }
  const firing = type === 'fire', osc = audio.createOscillator(), gain = audio.createGain();
  const t = audio.currentTime;
  osc.type = firing ? 'triangle' : 'sine';
  osc.frequency.setValueAtTime(firing ? 190 : 800, t);
  osc.frequency.exponentialRampToValueAtTime(firing ? 49 : 208, t + 0.055);
  gain.gain.setValueAtTime(0.065, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
  osc.connect(gain); gain.connect(audio.destination); osc.start(t); osc.stop(t + 0.055);
}

function advance(ms) {
  if (!playing) return;
  carry += ms * HZ * speed / 1000;
  let sound;
  while (carry >= 1 && !replay.game.outcome) {
    replay.next(); carry--;
    for (const e of replay.game.events) if (sound !== 'hit') sound = e.type;
  }
  if (sound) beep(sound);
  if (replay.game.outcome) {
    setPlaying(false);
    field.draw(replay, 0, 0);
    if (replay.events.some(event => event.type === 'hit' && event.tick > replay.game.tick - HIT_EFFECT_TICKS)) {
      const end = performance.now(), finished = replay;
      const impact = now => {
        if (replay !== finished || !replay.game.outcome || playing || view !== 'replay') return;
        const age = (now - end) * HZ / 1000;
        field.draw(replay, 0, age);
        if (age < HIT_EFFECT_TICKS) frame = requestAnimationFrame(impact);
      };
      frame = requestAnimationFrame(impact);
    }
  } else field.draw(replay, 1 - carry, carry);
  updateControls();
}

function animate(now) {
  if (!playing) return;
  if (lastTime !== null) advance(Math.min(120, now - lastTime));
  lastTime = now;
  if (playing) frame = requestAnimationFrame(animate);
}

function seek(tick) {
  if (!replay) return;
  replay.seek(tick); carry = 0; lastTime = null;
  if (replay.game.outcome) setPlaying(false);
  field.draw(replay); updateControls(true);
}

async function selectRound(id, nextView = 'replay', autoplay = false) {
  const token = ++requestId;
  setPlaying(false); replay = null;
  roundId = id;
  $('round-title').textContent = '第 ' + pad(id) + ' 局';
  $('play-status').textContent = '读取中';
  $('play').disabled = $('timeline').disabled = true;
  selectListRow(true); showView(nextView);
  try {
    const record = await json(base + '/replays/' + id + '.json');
    if (token !== requestId) return;
    replay = new Replay(record);
    $('play').disabled = $('timeline').disabled = false;
    notice(''); updateControls();
    if (view === 'replay') {
      field.draw(replay);
      if (autoplay) setPlaying(true);
    }
  } catch (error) {
    if (token === requestId) { $('play-status').textContent = '载入失败'; notice('第 ' + id + ' 局回放载入失败 · ' + error.message); }
  }
}

function neighbor(delta) {
  const at = visible.findIndex(r => r.id === roundId);
  if (at >= 0 && visible[at + delta]) selectRound(visible[at + delta].id, 'replay', true);
}

async function fullscreen() {
  if (!document.fullscreenEnabled) return;
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $('studio').requestFullscreen();
  } catch (err) { notice('全屏失败 · ' + err.message); }
}

$('nav-replay').onclick = () => { if (report) { showView('replay'); if (replay) field.draw(replay); } };
$('nav-report').onclick = () => { if (report) showView('report'); };
$('play').onclick = $('board').onclick = () => setPlaying(!playing);
$('timeline').oninput = e => seek(Number(e.target.value));
$('speed').onclick = () => {
  speed = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
  $('speed').textContent = speed + '×'; $('speed').setAttribute('aria-label', '播放速度 ' + speed + ' 倍');
};
$('sound').onclick = async () => {
  if (muted) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    if (!audio) {
      audio = new Audio();
      impactSound = synthesizeImpact(audio);
    }
    await audio.resume();
  }
  muted = !muted;
  $('sound').setAttribute('aria-pressed', String(!muted)); $('sound').querySelector('.sound-wave').textContent = muted ? '×' : '))';
  $('sound').title = muted ? '开启音效' : '静音'; $('sound').setAttribute('aria-label', $('sound').title);
};
$('rounds').onclick = event => {
  const button = event.target.closest('[data-round]');
  if (button) selectRound(Number(button.dataset.round), 'replay', true);
};
$('filter').onchange = () => {
  renderList();
  if (visible.length && !visible.some(r => r.id === roundId)) selectRound(visible[0].id, view);
};
$('previous').onclick = () => neighbor(-1); $('next').onclick = () => neighbor(1);
$('fullscreen').onclick = fullscreen; $('fullscreen').hidden = !document.fullscreenEnabled;
document.addEventListener('keydown', e => {
  if (e.metaKey || e.altKey || e.ctrlKey || !replay || view !== 'replay' || e.target.closest('select,input')) return;
  if (e.code === 'Space' && !e.target.closest('button,a')) { e.preventDefault(); setPlaying(!playing); }
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); seek(replay.game.tick + (e.key === 'ArrowLeft' ? -HZ : HZ)); }
  else if (e.code === 'KeyF') fullscreen();
});
document.addEventListener('visibilitychange', () => { if (document.hidden) setPlaying(false); });

window.advanceTime = ms => advance(Math.max(0, ms));
window.render_game_to_text = () => JSON.stringify(replay ? {
  view, round: roundId, count: report.count, tick: replay.game.tick, ticks: replay.record.ticks, playing, speed,
  coordinates: 'origin upper left; +x right, +y down', map: replay.record.seed, swapped: replay.record.swapped,
  tanks: replay.game.tanks.map(t => ({ id: t.id, x: t.x, y: t.y, angle: radians(t.heading), alive: t.alive, shots: t.shots, cooldown: t.cooldown })),
  bullets: replay.game.bullets, outcome: replay.game.outcome, digest: replay.record.digest,
  settling: replay.game.settling,
} : { view: 'loading' });

async function init() {
  const params = new URLSearchParams(location.search);
  const id = params.get('run') || (await json('/runs/latest.json')).id;
  base = '/runs/' + encodeURIComponent(id);
  report = await json(base + '/report.json');
  fillReport(); renderList();
  $('workspace').hidden = false;
  const requested = Number(params.get('round'));
  await selectRound(report.rounds.some(r => r.id === requested) ? requested : 1, params.get('view') === 'report' ? 'report' : 'replay');
}
init().catch(error => notice('无法载入赛事 · ' + error.message));
