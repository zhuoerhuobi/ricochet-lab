import { COLORS, slotLabel } from './field.mjs';
import { currentKey, request, reviewLink, roomKey as storageKey, roomLink, tankToken } from './garage.mjs';
import { roomBattle } from './room-battle.mjs';

const $ = (id) => document.getElementById(id);
const id = new URL(location.href).searchParams.get('room');
const base = '/api/rooms' + (id ? '/' + encodeURIComponent(id) : '');
const statuses = {
  waiting: '待开战',
  starting: '正在开战',
  running: '对战中',
  complete: '已结算',
  failed: '比赛中断',
  closed: '房间已关闭',
};
const kinds = { human: '玩家', bot: 'AI' };
let room,
  rooms = [],
  filter = 'all',
  stream,
  streamKey,
  loading,
  dialogAction,
  toastTimer;
let credentials = id ? JSON.parse(sessionStorage.getItem(storageKey(id)) ?? '{}') : {};
const battle = roomBattle(
  (body) => action('input', body, credentials.seatToken),
  () => runHost('rematch'),
  notify,
);

function node(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}
function save(next) {
  credentials = next;
  sessionStorage.setItem(storageKey(id), JSON.stringify(next));
}
const action = (name, data, token) => request(base + '/' + name, data, token);
function notify(message, linger = 4000) {
  clearTimeout(toastTimer);
  const element = $('notice');
  (document.fullscreenElement ?? document.body).append(element);
  element.textContent = message;
  element.hidden = !message;
  if (message && linger)
    toastTimer = setTimeout(() => {
      element.hidden = true;
    }, linger);
}
function display(page) {
  for (const section of ['lobby', 'hangar', 'battle']) $(section).hidden = section !== page;
  $('mast').hidden = page === 'battle';
}
function mark(text, phase) {
  const tag = node('span', 'status', text);
  tag.dataset.phase = phase;
  return tag;
}
function showList() {
  const visible = rooms.filter(
    (entry) => filter === 'all' || entry.status === filter || (filter === 'running' && entry.status === 'starting'),
  );
  $('count').textContent = String(rooms.length).padStart(2, '0');
  $('room-list').replaceChildren(
    ...visible.map((entry) => {
      const row = node('a', 'room-row');
      row.href = roomLink(entry.id);
      const title = node('span', 'room-title', entry.name);
      if (entry.locked) {
        const lock = node('span', 'lock', '🔒');
        lock.setAttribute('aria-label', '需要密码');
        title.append(lock);
      }
      const icon = node('span', 'room-icon', entry.status === 'running' ? '▶' : '↯');
      icon.setAttribute('aria-hidden', 'true');
      row.append(
        icon,
        title,
        mark(statuses[entry.status], entry.status),
        node('span', 'capacity', entry.seats.length + ' / ' + entry.capacity),
        node('b', 'arrow', '↗'),
      );
      return row;
    }),
  );
  if (!visible.length) {
    const empty = node('div', 'empty'),
      symbol = node('i', '', '◇');
    symbol.setAttribute('aria-hidden', 'true');
    empty.append(
      symbol,
      node('span', '', filter === 'all' ? '暂无房间，来开第一场。' : '暂无' + statuses[filter] + '的房间'),
    );
    $('room-list').append(empty);
  }
}
async function directory() {
  if (loading) return;
  loading = true;
  try {
    rooms = await request('/api/rooms');
    showList();
  } catch (err) {
    notify(err.message);
  } finally {
    loading = false;
  }
}
document.querySelectorAll('[data-filter]').forEach((button) => {
  button.onclick = () => {
    filter = button.dataset.filter;
    for (const item of button.parentElement.children) item.setAttribute('aria-pressed', String(item === button));
    showList();
  };
});

function input(name, label, value = '', options = {}) {
  const row = node('label', '', label),
    control = document.createElement(options.choices ? 'select' : 'input');
  control.name = name;
  if (options.choices) control.replaceChildren(...options.choices.map(([value, text]) => new Option(text, value)));
  else {
    control.type = options.type || 'text';
    control.maxLength = options.maxLength ?? 36;
    control.placeholder = options.placeholder || '';
  }
  control.required = Boolean(options.required);
  control.value = value;
  row.append(control);
  return row;
}
function dialog(title, fields, label, submit) {
  $('modal-title').textContent = title;
  $('confirm').textContent = label;
  $('confirm').disabled = false;
  $('form-error').hidden = true;
  $('form-fields').replaceChildren(...fields);
  dialogAction = submit;
  $('modal').showModal();
  ($('form-fields').querySelector('input,select') ?? $('confirm')).focus();
}
$('dismiss').onclick = () => $('modal').close();
$('dialog-form').onsubmit = async (event) => {
  event.preventDefault();
  const button = $('confirm');
  if (button.disabled) return;
  button.disabled = true;
  $('form-error').hidden = true;
  try {
    await dialogAction(Object.fromEntries(new FormData(event.currentTarget)));
    $('modal').close();
  } catch (error) {
    $('form-error').textContent = error.message;
    $('form-error').hidden = false;
  } finally {
    button.disabled = false;
  }
};

const nick = () => localStorage.getItem('ricochet.driver') ?? '';
const nickField = () => input('driver', '车手昵称', nick(), { placeholder: '匿名车手' });
$('new-room').onclick = () => {
  dialog(
    '创建房间',
    [
      input('name', '房间名称', '', { placeholder: '自由对战' }),
      input('capacity', '房间人数', '4', { choices: [2, 3, 4, 5, 6].map((n) => [n, n + ' 辆']) }),
      input('participate', '我的席位', 'human', {
        choices: [
          ['human', '驾驶坦克'],
          ['host', '只主持'],
        ],
      }),
      nickField(),
      input('password', '房间密码', '', { type: 'password', placeholder: '选填，留空即可自由加入', maxLength: 64 }),
    ],
    '创建房间',
    async (values) => {
      const { room: next, hostToken } = await request('/api/rooms', {
        name: values.name.trim(),
        capacity: Number(values.capacity),
        password: values.password,
      });
      const keys = { hostToken };
      sessionStorage.setItem(storageKey(next.id), JSON.stringify(keys));
      if (values.participate === 'human') {
        try {
          const seat = await request(
            '/api/rooms/' + next.id + '/join',
            { kind: 'human', name: values.driver.trim() },
            hostToken,
          );
          Object.assign(keys, { seatId: seat.seatId, seatToken: seat.seatToken });
          localStorage.setItem('ricochet.driver', values.driver.trim());
        } catch (error) {
          sessionStorage.setItem('ricochet.roomNotice', error.message);
        }
        sessionStorage.setItem(storageKey(next.id), JSON.stringify(keys));
      }
      location.assign(roomLink(next.id));
    },
  );
  const role = $('form-fields').querySelector('[name=participate]');
  role.onchange = () => {
    $('form-fields').querySelector('[name=driver]').parentElement.hidden = role.value !== 'human';
  };
};

function seatView(seat, index) {
  const item = node('div', seat ? 'seat' : 'seat seat-empty');
  if (seat) item.style.setProperty('--team', COLORS[index]);
  const badge = node('div', 'seat-icon', seat ? slotLabel(index) : '＋');
  badge.setAttribute('aria-hidden', 'true');
  if (seat?.avatar) {
    const image = node('img');
    image.alt = '';
    image.src = seat.avatar;
    badge.replaceChildren(image);
  }
  const label = node('div', 'seat-label');
  label.append(node('span', 'seat-name', seat?.name ?? '空席'));
  if (seat) label.append(node('small', '', kinds[seat.kind] + (seat.id === credentials.seatId ? ' · 你' : '')));
  item.append(badge, label);
  if (seat && credentials.hostToken && room.status === 'waiting' && seat.id !== credentials.seatId) {
    const kick = node('button', 'remove', '×');
    kick.setAttribute('aria-label', '移出 ' + seat.name);
    kick.onclick = () =>
      dialog('移出 ' + seat.name + '？', [], '移出席位', async () =>
        apply(await action('leave', { seatId: seat.id }, credentials.hostToken)),
      );
    item.append(kick);
  }
  return item;
}
function streamToken() {
  return credentials.hostToken || credentials.seatToken;
}
function mayWatch() {
  return !room.locked || Boolean(streamToken());
}
function apply(next) {
  if (next.id !== id) return;
  // SSE may deliver the new playing state before the response to the start click.
  if (
    next.status === 'starting' &&
    next.matchId === room?.matchId &&
    ['running', 'complete', 'failed'].includes(room.status)
  )
    return;
  room = next;
  document.title = room.name + ' · 折线竞技场';
  const seat = room.seats.find((seat) => seat.id === credentials.seatId);
  if (!seat && credentials.seatId) {
    save({ hostToken: credentials.hostToken });
  }
  if (['running', 'complete'].includes(room.status) && mayWatch()) {
    display('battle');
    battle.open(next, credentials.seatId ?? credentials.focusId, credentials.hostToken);
    const review = next.status === 'complete' && reviewLink(next.seats, next.matchId);
    $('workshop-review').hidden = !review;
    if (review) $('workshop-review').href = review;
  } else {
    const playing = !$('battle').hidden;
    display('hangar');
    if (playing) battle.stop();
    const waiting = room.status === 'waiting',
      terminal = ['closed', 'failed'].includes(room.status);
    $('room-name').textContent = room.name;
    $('room-capacity').textContent = room.seats.length + ' / ' + room.capacity;
    $('room-phase').dataset.phase = room.status;
    $('room-phase').textContent = statuses[room.status] + (room.locked ? ' · 密码房' : '');
    $('seats').replaceChildren(...Array.from({ length: room.capacity }, (_, i) => seatView(room.seats[i], i)));
    $('guest-actions').hidden = terminal || room.status === 'starting' || Boolean(seat) || (!waiting && mayWatch());
    $('join-seat').hidden = !waiting || room.seats.length >= room.capacity;
    $('join-bot').hidden = $('join-seat').hidden || Boolean(credentials.hostToken) || !hasGarage();
    $('spectate').hidden = Boolean(streamToken()) || (waiting && !room.locked && credentials.spectating);
    $('host-actions').hidden = !credentials.hostToken || !waiting;
    $('start-room').disabled = !waiting || room.seats.length < 2;
    $('start-room').title = room.seats.length < 2 ? '至少两辆坦克才能开战' : '';
    $('add-bot').disabled = !waiting || room.seats.length >= room.capacity;
    $('leave-seat').hidden = !seat || !waiting;
    $('close-room').hidden = !credentials.hostToken || !(waiting || room.status === 'failed');
    $('room-back').hidden = !terminal;
    $('recover-room').hidden = room.status !== 'failed' || !credentials.hostToken;
    const me = seat ? '已入座 · ' + seat.name : credentials.spectating ? '旁观中' : '';
    $('self-status').textContent = room.error || (credentials.hostToken ? (me ? '房主　' + me : '房主') : me);
    $('hangar-actions').hidden = room.status === 'closed';
    if (room.status === 'closed') disconnect();
  }
}
function disconnect() {
  stream?.close();
  stream = null;
  streamKey = null;
}
function connect() {
  if (!room || !mayWatch() || room.status === 'closed') {
    disconnect();
    return;
  }
  const token = streamToken(),
    key = token || 'public';
  if (stream && streamKey === key) return;
  disconnect();
  streamKey = key;
  const url = base + '/events' + (room.locked ? '?token=' + encodeURIComponent(token) : '');
  const events = new EventSource(url);
  stream = events;
  events.addEventListener('room', (event) => {
    if (events !== stream) return;
    apply(JSON.parse(event.data));
    connect();
  });
  events.addEventListener('frame', (event) => {
    if (events === stream) battle.frame(JSON.parse(event.data));
  });
  events.addEventListener('done', (event) => {
    if (events !== stream) return;
    const { room: next } = JSON.parse(event.data);
    apply(next);
    battle.finish(next).catch((err) => notify(err.message));
  });
  events.addEventListener('failed', (event) => {
    if (events === stream) notify(JSON.parse(event.data).error);
  });
  events.onopen = () => {
    if ($('notice').textContent === '连接中断，正在重连…') notify('');
  };
  events.onerror = () => {
    if (events !== stream || room.status === 'closed') return;
    notify('连接中断，正在重连…', 0);
    if (events.readyState === EventSource.CLOSED) {
      disconnect();
      void refreshRoom();
    }
  };
}
async function refreshRoom() {
  if (loading) return;
  loading = true;
  try {
    apply(await request(base));
    connect();
    if (credentials.autoStart && credentials.hostToken && room.status === 'waiting') {
      save({ ...credentials, autoStart: false });
      await runHost('start');
    }
  } catch (error) {
    if (error.status === 404) {
      disconnect();
      display('hangar');
      battle.stop();
      $('room-name').textContent = '房间已关闭';
      $('seats').replaceChildren();
      $('room-capacity').textContent = $('room-phase').textContent = '';
      $('hangar-actions').hidden = true;
      $('room-back').hidden = false;
      $('share').hidden = true;
    } else notify(error.message);
  } finally {
    loading = false;
  }
}
function hasGarage() {
  return Object.keys(localStorage).some(key => key.startsWith('ricochet.owner.tanks.'));
}

function join(kind, garage) {
  const fields = kind === 'human' ? [nickField()] : [];
  if (kind === 'bot') {
    const choices = garage.map(tank => [tank.id, tank.name]);
    const favorite = garage.find(tank => tank.id === localStorage.getItem(currentKey));
    fields.push(input('tankId', '我的坦克', favorite?.id ?? garage[0].id, { choices }));
  }
  if (room.locked && (kind === 'bot' || !streamToken()))
    fields.push(input('password', '房间密码', '', { type: 'password', required: true, maxLength: 64 }));
  const enter = async (data) => {
    const result = await action(
      'join',
      { kind, password: data.password, name: data.driver?.trim(), tankId: data.tankId },
      kind === 'bot' ? tankToken(data.tankId) : streamToken(),
    );
    if (kind === 'human') localStorage.setItem('ricochet.driver', data.driver.trim());
    save({
      hostToken: credentials.hostToken,
      seatId: result.seatId,
      seatToken: result.seatToken,
      spectating: kind === 'spectator',
    });
    apply(result.room);
    connect();
  };
  if (fields.length) dialog({ human: '入座驾驶', bot: '派出我的坦克', spectator: '进入旁观席' }[kind], fields, '加入房间', enter);
  else enter({}).catch((err) => notify(err.message));
}
$('join-seat').onclick = () => join('human');
$('join-bot').onclick = async () => {
  try {
    const garage = (await request('/api/tanks')).filter(tank => tankToken(tank.id));
    if (garage.length) join('bot', garage);
    else notify('请先在战术工坊创建坦克');
  } catch (error) { notify(error.message); }
};
$('spectate').onclick = () => join('spectator');
$('add-bot').onclick = async () => {
  $('add-bot').disabled = true;
  try {
    const tanks = await request('/api/tanks');
    const choices = tanks.map(tank => [tank.id, (tankToken(tank.id) ? '我的 · ' : '') + tank.name]);
    dialog(
      '加入 AI',
      [
        input('tankId', '选择坦克', tanks.find(tank => tank.id === localStorage.getItem(currentKey) && !room.seats.some(seat => seat.tankId === tank.id))?.id ?? 'practice-easy', {
          choices,
        }),
      ],
      '加入房间',
      async ({ tankId }) => apply((await action('join', { kind: 'bot', tankId }, credentials.hostToken)).room),
    );
  } catch (error) {
    notify(error.message);
  } finally {
    $('add-bot').disabled = room.seats.length >= room.capacity;
  }
};
$('leave-seat').onclick = async () => {
  try {
    const next = await action('leave', {}, credentials.seatToken);
    save({ hostToken: credentials.hostToken });
    apply(next);
    connect();
  } catch (err) {
    notify(err.message);
  }
};
async function runHost(name) {
  const button = name === 'start' ? $('start-room') : $('result-rematch');
  button.disabled = true;
  try {
    apply(await action(name, {}, credentials.hostToken));
  } catch (err) {
    notify(err.message);
  } finally {
    button.disabled = name === 'start' && (room.status !== 'waiting' || room.seats.length < 2);
  }
}
$('start-room').onclick = () => {
  battle.unlock();
  void runHost('start');
};
$('recover-room').onclick = () => runHost('rematch');
$('close-room').onclick = () =>
  dialog('关闭这个房间？', [], '关闭房间', async () => {
    await action('close', {}, credentials.hostToken);
    disconnect();
    sessionStorage.removeItem(storageKey(id));
    location.assign('/rooms.html');
  });
$('share').onclick = async () => {
  const url = new URL(roomLink(id), location.origin).href;
  try {
    await navigator.clipboard.writeText(url);
    notify('已复制邀请链接');
  } catch {
    dialog('邀请链接', [input('invite', '复制给好友', url, { maxLength: 2048 })], '完成', () => {});
    const link = document.querySelector('[name=invite]');
    link.readOnly = true;
    link.select();
  }
};
window.addEventListener('pagehide', disconnect);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) id ? refreshRoom() : directory();
});
window.render_game_to_text = () =>
  JSON.stringify(
    id ? { room: room?.name, status: room?.status, ...battle.state() } : { mode: 'lobby', rooms: rooms.length },
  );

if (id) {
  display('hangar');
  void refreshRoom();
  const savedNotice = sessionStorage.getItem('ricochet.roomNotice');
  if (savedNotice) {
    sessionStorage.removeItem('ricochet.roomNotice');
    notify(savedNotice);
  }
} else {
  display('lobby');
  void directory();
}
setInterval(() => {
  if (document.hidden) return;
  if (!id) void directory();
  else if (!stream && room?.status !== 'closed') void refreshRoom();
}, 3000);
