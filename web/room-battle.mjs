import { createGame, HZ } from '../engine/game.mjs';
import { Replay } from '../engine/replay.mjs';
import { COLORS, Field, HIT_EFFECT_TICKS, controlStatus } from './field.mjs';
import { ArenaAudio } from './sound.mjs';
import { showRoundResult } from './result.mjs';

const $ = (id) => document.getElementById(id);
const bindings = {
  ArrowUp: 'forward',
  KeyW: 'forward',
  ArrowDown: 'back',
  KeyS: 'back',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  Space: 'fire',
};

export function roomBattle(send, rematch, notify) {
  const field = new Field($('field')),
    audio = new ArenaAudio();
  const held = new Map();
  let room,
    side = -1,
    replay,
    animation,
    sampleTime,
    sampleGap = 2,
    lastEvent = 0,
    identity;
  let sending = false,
    pending = false,
    fire = false,
    sequence = Date.now() * 1000;

  function soundButton() {
    $('sound').textContent = audio.enabled ? '静音' : '开启声音';
    $('sound').setAttribute('aria-pressed', String(audio.enabled));
  }
  $('sound').onclick = () => {
    audio.toggle();
    soundButton();
  };
  soundButton();
  const unlock = () => audio.unlock();
  $('battle').addEventListener('pointerdown', unlock, { once: true });
  function active() {
    return Boolean(room && !$('battle').hidden && room.status === 'running' && !replay?.game.outcome);
  }
  function driving() {
    return active() && room.seats[side]?.kind === 'human' && replay.game.tanks[side]?.alive;
  }
  function render(now) {
    animation = 0;
    if (!replay || $('battle').hidden) return;
    const age = Math.max(0, (now - sampleTime) / (1000 / HZ));
    const over = Boolean(replay.game.outcome);
    field.draw(replay, over ? 0 : Math.max(0, sampleGap - age), over ? age : Math.min(age, sampleGap));
    if (age < (over ? HIT_EFFECT_TICKS : sampleGap)) animation = requestAnimationFrame(render);
  }
  function hud() {
    const game = replay.game,
      me = game.tanks[side];
    const clock = Math.max(0, Math.ceil((game.rules.tickLimit - game.tick) / HZ));
    $('clock').textContent = Math.floor(clock / 60) + ':' + String(clock % 60).padStart(2, '0');
    $('clock').classList.toggle('urgent', clock <= 10);
    $('battle-mode').textContent = game.outcome
      ? '已结束'
      : game.settling
        ? '残弹清算'
        : me && !me.alive
          ? '已出局 · 观战'
          : side < 0
            ? '观战'
            : room.seats[side].kind === 'bot' ? 'AI 驾驶' : '对战中';
    $('point').textContent = controlStatus(game, room.seats);
    if (me) {
      const capacity = me.maxShots ?? game.rules.maxShots;
      const available = capacity - game.bullets.filter((bullet) => bullet.owner === side).length;
      $('ammo').textContent = me.alive ? 'Lv.' + me.level + '　弹药 ' + available + '/' + capacity : '';
    } else $('ammo').textContent = '';
    $('inputs').hidden = !driving();
    audio.setPlaying(active() && !document.hidden);
  }
  function result() {
    const game = replay?.game;
    if (!game?.outcome) return;
    if ($('result').hidden) {
      showRoundResult($('result'), { ...game.outcome, ticks: game.tick, stats: game.tanks }, room.seats, side);
      $('result').focus({ preventScroll: true });
      held.clear();
      fire = pending = false;
    }
    $('result-replay').hidden = !room.replay;
    if (room.replay) $('result-replay').href = room.replay;
  }
  function open(next, seatId, host) {
    const key = next.matchId || next.id + '/' + next.seed;
    if (key !== identity) {
      cancelAnimationFrame(animation);
      animation = 0;
      lastEvent = 0;
      replay = { game: createGame(next.seed, 0, next.seats.length, next.engine), events: [] };
      sampleTime = performance.now();
      sampleGap = 0;
      identity = key;
      $('result').hidden = $('result-replay').hidden = true;
      held.clear();
      fire = pending = false;
    }
    room = next;
    const mySide = room.seats.findIndex(seat => seat.id === seatId);
    if (side !== mySide || field.rosterKey !== key) {
      side = mySide;
      field.setRoster(room.seats, side);
      field.rosterKey = key;
    }
    $('battle-title').textContent = room.name;
    $('pilot').textContent = room.seats[side]?.name ?? '';
    $('pilot').style.color = COLORS[side] ?? '';
    $('result-rematch').hidden = !host || next.status !== 'complete';
    field.draw(replay);
    hud();
    result();
  }
  function frame(snapshot) {
    if (!replay || $('battle').hidden || snapshot.tick < replay.game.tick) return;
    sampleGap = Math.min(3, Math.max(0, snapshot.tick - replay.game.tick));
    Object.assign(replay.game, snapshot);
    for (const event of snapshot.events ?? []) {
      if (event.eventId <= lastEvent) continue;
      lastEvent = event.eventId;
      replay.events.push(event);
      if (snapshot.tick - event.tick <= 6) audio.play(event, replay.game.map.width);
    }
    sampleTime = performance.now();
    hud();
    result();
    if (!animation) animation = requestAnimationFrame(render);
  }

  // Complete rooms can be reopened long after the final live frame.
  async function finish(next) {
    const key = identity;
    if (!replay?.game.outcome && next.report) {
      const response = await fetch(next.report.replace(/report\.json$/, 'replays/1.json'));
      if (!response.ok) throw new Error('暂时无法读取结算');
      const record = await response.json();
      if (!key || key !== identity || $('battle').hidden) return;
      replay = new Replay(record);
      replay.seek(record.ticks);
      field.draw(replay);
      hud();
    }
    result();
  }
  function stop() {
    cancelAnimationFrame(animation);
    animation = 0;
    held.clear();
    pending = fire = false;
    room = replay = identity = null;
    field.replay = null;
    audio.setPlaying(false);
    if (document.fullscreenElement === $('battle')) document.exitFullscreen().catch(() => {});
  }
  async function flush() {
    if (sending) return;
    sending = true;
    try {
      while (pending && driving()) {
        const actions = new Set(held.values()),
          first = identity;
        const body = {
          sequence: ++sequence,
          move: Number(actions.has('forward')) - Number(actions.has('back')),
          turn: Number(actions.has('right')) - Number(actions.has('left')),
          fire,
        };
        pending = fire = false;
        try {
          await send(body);
        } catch (err) {
          if (first === identity && driving()) notify(err.message);
        }
      }
    } finally {
      sending = false;
    }
  }
  function dispatch(isFire = false) {
    if (!driving()) return;
    pending = true;
    fire ||= isFire;
    void flush();
  }
  function clear() {
    if (held.size) {
      held.clear();
      dispatch();
    }
    document.querySelectorAll('[data-drive].down').forEach((button) => button.classList.remove('down'));
  }
  function full() {
    if ($('battle').hidden) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else
      $('battle')
        .requestFullscreen?.()
        .catch(() => {});
  }
  $('full').onclick = full;
  $('result-rematch').onclick = rematch;
  document.addEventListener('keydown', (event) => {
    if (
      $('battle').hidden ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.target.closest('dialog, input, select')
    )
      return;
    if (event.code === 'KeyF' && !event.repeat) {
      event.preventDefault();
      full();
      return;
    }
    if (event.target.closest('button,a') && event.code === 'Space') return;
    const action = bindings[event.code];
    if (!action || !driving()) return;
    event.preventDefault();
    if (event.repeat) return;
    unlock();
    if (action === 'fire') dispatch(true);
    else {
      held.set(event.code, action);
      dispatch();
    }
  });
  document.addEventListener('keyup', (event) => {
    if (held.delete(event.code)) {
      event.preventDefault();
      dispatch();
    }
  });
  document.querySelectorAll('[data-drive]').forEach((button) => {
    button.onpointerdown = (event) => {
      if (!driving()) return;
      event.preventDefault();
      unlock();
      button.setPointerCapture(event.pointerId);
      button.classList.add('down');
      if (button.dataset.drive === 'fire') dispatch(true);
      else {
        held.set(event.pointerId, button.dataset.drive);
        dispatch();
      }
    };
    button.onlostpointercapture = (event) => {
      button.classList.remove('down');
      if (held.delete(event.pointerId)) dispatch();
    };
  });
  window.addEventListener('blur', clear);
  window.addEventListener('pagehide', clear);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clear();
    audio.setPlaying(active() && !document.hidden);
  });
  // Live seats expire stale movement after a second on disconnect.
  setInterval(() => {
    if (held.size) dispatch();
  }, 300);
  return {
    open,
    frame,
    finish,
    stop,
    unlock,
    state: () =>
      replay && {
        tick: replay.game.tick,
        side,
        tanks: replay.game.tanks,
        controlPoint: replay.game.controlPoint,
        outcome: replay.game.outcome,
      },
  };
}
