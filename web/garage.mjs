export const tankKey = id => 'ricochet.owner.tanks.' + id;
export const currentKey = 'ricochet.currentTank';
export const tankToken = id => localStorage.getItem(tankKey(id));
export const roomKey = id => 'ricochet.room.' + id;
export const roomLink = id => '/rooms.html?room=' + encodeURIComponent(id);

export function reviewLink(bots, matchId) {
  if (!matchId) return null;
  const mine = bots.filter(bot => bot.control !== 'human' && bot.kind !== 'human' && tankToken(bot.tankId ?? bot.id));
  const tank = mine.find(bot => (bot.tankId ?? bot.id) === localStorage.getItem(currentKey)) ?? mine[0];
  if (!tank) return null;
  return '/workshop.html?' + new URLSearchParams({ tank: tank.tankId ?? tank.id, review: matchId });
}

export async function request(path, data, token, method = data === undefined ? 'GET' : 'POST') {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  let body = data;
  if (data !== undefined && typeof data !== 'string' && !(data instanceof Blob)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(data);
  }
  const response = await fetch(path, { method, headers, body, cache: 'no-store', redirect: 'error' });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    const error = new Error(payload?.error || '请求失败（' + response.status + '）');
    error.status = response.status;
    throw error;
  }
  return payload;
}

// A challenge opens in the same room UI as a lobby match.
export async function challenge(target, mine) {
  const { room, hostToken } = await request('/api/rooms', { name: '好友挑战', capacity: 2 });
  const base = '/api/rooms/' + room.id;
  const credentials = { hostToken, autoStart: true };
  try {
    const pilot = mine ? { kind: 'bot', tankId: mine.id }
      : { kind: 'human', name: localStorage.getItem('ricochet.driver') || '挑战者' };
    const seat = await request(base + '/join', pilot, hostToken);
    if (mine) credentials.focusId = seat.seatId;
    else Object.assign(credentials, { seatId: seat.seatId, seatToken: seat.seatToken });
    await request(base + '/join', { kind: 'bot', tankId: target.id }, hostToken);
    sessionStorage.setItem(roomKey(room.id), JSON.stringify(credentials));
  } catch (error) {
    await request(base + '/close', {}, hostToken).catch(() => {});
    throw error;
  }
  location.assign(roomLink(room.id));
}
