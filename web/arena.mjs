const $ = id => document.getElementById(id);
const selected = new Set();
const deleting = new Set();
let tanks = [], loaded = false, launching = false, matchesRequest;
let publicServer = true;
const ownerKey = (resource, id) => 'ricochet.owner.' + resource + '.' + id;
const ownerToken = (resource, id) => localStorage.getItem(ownerKey(resource, id));
const ownerHeaders = (resource, id) => publicServer ? { Authorization: 'Bearer ' + ownerToken(resource, id) } : {};

function rememberOwner(resource, record) {
  if (record.ownerToken) localStorage.setItem(ownerKey(resource, record.id), record.ownerToken);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function request(path, options) {
  const response = await fetch('/api/' + path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? '请求失败 ' + response.status);
  return result;
}

function json(method, body) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function updateSelection() {
  const ordered = [...selected].map(id => tanks.find(tank => tank.id === id)).filter(Boolean);
  $('selected-count').textContent = ordered.length + ' / 6 辆';
  $('selected-tanks').replaceChildren(...ordered.map(tank => el('span', '', tank.name)));
  const driver = $('human-driver'), prior = driver.value;
  driver.replaceChildren(new Option('全部由 AI 驾驶', ''),
    ...(publicServer ? [new Option('真人 · 房间对战', 'room')] : ordered.map(tank => new Option('我驾驶 ' + tank.name, tank.id))));
  if ([...driver.options].some(option => option.value === prior)) driver.value = prior;
  updateDriver();
  for (const card of $('tank-list').children) {
    const checked = selected.has(card.dataset.id);
    card.classList.toggle('selected', checked);
    card.querySelector('[type=checkbox]').disabled = !checked && ordered.length >= 6;
  }
}

function updateDriver() {
  const live = Boolean($('human-driver').value);
  $('batch-rounds').hidden = live;
  $('batch-rounds').querySelector('input').disabled = live;
  const goToLobby = live && publicServer;
  $('launch').textContent = goToLobby ? '进入房间大厅' : live ? '进入真人对局' : '开始比赛';
  $('launch').disabled = launching || (!goToLobby && selected.size < 2);
}

function tankCard(tank) {
  const card = el('article', 'tank-card'), top = el('div', 'tank-top'), text = el('div');
  card.dataset.id = tank.id;
  const badge = el('span', 'insignia tank-avatar', Array.from(tank.name)[0]);
  if (tank.avatar) {
    const image = el('img');
    image.alt = ''; image.src = tank.avatar; badge.append(image);
  }
  text.append(el('strong', '', tank.name), el('div', 'tank-id', tank.id));
  const pick = el('label', 'pick-tank'), box = el('input');
  box.type = 'checkbox'; box.checked = selected.has(tank.id); box.setAttribute('aria-label', '选择 ' + tank.name);
  box.onchange = () => {
    if (box.checked) selected.add(tank.id);
    else selected.delete(tank.id);
    updateSelection();
  };
  pick.append(box, '参赛'); top.append(badge, text, pick);

  const strategy = el('div', 'tank-strategy', tank.strategy.file + ' · ' + tank.strategy.sha256.slice(0, 10));
  strategy.title = tank.strategy.sha256;
  if (publicServer && !ownerToken('tanks', tank.id)) {
    card.append(top, strategy);
    return card;
  }
  const form = el('form', 'name-form'), label = el('label', '', '显示名称'), name = el('input');
  name.value = tank.name; name.required = true; name.maxLength = 36; label.append(name);
  const save = el('button', 'arena-button', '保存');
  save.type = 'submit'; form.append(label, save);
  const upload = el('div', 'upload-line'), file = el('input'), fileLabel = el('label', 'upload-action', '上传头像');
  file.id = 'avatar-' + tank.id; file.type = 'file'; file.accept = 'image/png,image/jpeg,image/webp';
  fileLabel.htmlFor = file.id;
  upload.append(file, fileLabel, 'PNG / JPEG / WebP');
  const status = el('p', 'arena-status'); status.setAttribute('role', 'status');

  function replace(next, message) {
    tanks = tanks.map(old => old.id === next.id ? next : old);
    const replacement = tankCard(next);
    card.replaceWith(replacement);
    replacement.querySelector('[role=status]').textContent = message;
    updateSelection();
  }

  form.onsubmit = async event => {
    event.preventDefault(); save.disabled = true; file.disabled = true;
    const options = json('PATCH', { name: name.value });
    Object.assign(options.headers, ownerHeaders('tanks', tank.id));
    try { replace(await request('tanks/' + tank.id, options), '名称已保存'); }
    catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; file.disabled = false; }
  };
  file.onchange = async () => {
    if (!file.files.length) return;
    save.disabled = true; file.disabled = true;
    try { replace(await request('tanks/' + tank.id + '/avatar', {
      method: 'PUT', headers: ownerHeaders('tanks', tank.id), body: file.files[0],
    }), '头像已更新'); }
    catch (error) { status.textContent = error.message; }
    finally { file.value = ''; save.disabled = false; file.disabled = false; }
  };
  card.append(top, strategy, form, upload, status);
  return card;
}

async function loadTanks() {
  try {
    tanks = await request('tanks');
    if (!loaded) {
      tanks.slice(0, 4).forEach(tank => selected.add(tank.id));
      loaded = true;
    }
    $('tank-list').replaceChildren(...tanks.map(tankCard));
    updateSelection(); $('roster-status').textContent = '';
  } catch (error) { $('roster-status').textContent = error.message; }
}

function matchCard(match) {
  const card = el('article', 'match-item');
  const caption = match.bots.length === 2 ? match.bots.map(bot => bot.name).join(' vs ') : match.bots.length + ' 人混战';
  const state = match.status === 'queued' ? '排队中' : match.status === 'running' ? '进行中 ' + match.done + ' / ' + match.count
    : match.status === 'failed' ? '失败' : '已完成 · ' + match.count + ' 局';
  const mode = match.mode === 'human' ? '真人 · ' : '';
  card.append(el('strong', '', caption), el('div', 'match-meta', mode + state + ' · ' + new Date(match.startedAt).toLocaleString('zh-CN')));
  const actions = el('div', 'match-actions');
  if (match.status === 'complete') {
    const replay = el('a', '', '看回放'), report = el('a', '', '看战报');
    replay.href = match.replay; report.href = match.replay + '&view=report';
    if (match.mode === 'human') {
      const result = el('a', '', '看结算');
      result.href = '/play.html?match=' + encodeURIComponent(match.id);
      actions.append(result);
    }
    actions.append(replay, report);
  }
  if (match.mode === 'human' && match.status === 'running') {
    const play = el('a', '', '进入真人对局');
    play.href = match.play; actions.append(play);
  }
  if ((match.status === 'complete' || match.status === 'failed') && (!publicServer || ownerToken('training', match.id))) {
    const remove = el('button', 'text-button match-delete', '删除');
    remove.type = 'button'; remove.disabled = deleting.has(match.id);
    remove.onclick = () => deleteMatch(match, remove);
    actions.append(remove);
  }
  if (actions.childElementCount) card.append(actions);
  if (match.error) card.append(el('div', 'match-error', match.error));
  return card;
}

async function deleteMatch(match, button) {
  const prompt = match.status === 'complete' ? '删除这场比赛的战报与全部回放？' : '删除这条失败记录？';
  if (!window.confirm(prompt)) return;
  deleting.add(match.id);
  button.disabled = true;
  const status = $('match-status');
  status.textContent = '';
  try {
    await request('matches/' + match.id, { method: 'DELETE', headers: ownerHeaders('training', match.id) });
    localStorage.removeItem(ownerKey('training', match.id));
    status.textContent = '记录已删除';
  } catch (error) { status.textContent = error.message; }
  finally {
    await matchesRequest;
    deleting.delete(match.id);
    await loadMatches();
  }
}

function loadMatches() {
  matchesRequest ??= request('matches').then(matches => {
    $('matches').replaceChildren(...(matches.length ? matches.map(matchCard) : [el('div', 'match-meta', '还没有比赛')]));
  }).catch(error => { $('matches').replaceChildren(el('div', 'match-error', error.message)); })
    .finally(() => { matchesRequest = null; });
  return matchesRequest;
}

$('refresh-tanks').onclick = loadTanks;
$('refresh-matches').onclick = loadMatches;
$('human-driver').onchange = updateDriver;
$('create-tank').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget, data = Object.fromEntries(new FormData(form));
  const button = form.querySelector('button'); button.disabled = true;
  try {
    const tank = await request('tanks', json('POST', data));
    rememberOwner('tanks', tank);
    tanks.push(tank); $('tank-list').append(tankCard(tank)); updateSelection();
    form.reset(); $('create-status').textContent = ''; $('create-details').open = false;
  } catch (error) { $('create-status').textContent = error.message; }
  finally { button.disabled = false; }
};
$('start-match').onsubmit = async event => {
  event.preventDefault();
  if (launching) return;
  launching = true; $('launch').disabled = true;
  const data = new FormData(event.currentTarget);
  const seed = data.get('seed');
  const human = data.get('human');
  try {
    if (human && publicServer) { location.assign('/rooms.html'); return; }
    const settings = { tanks: [...selected], seed: seed === '' ? undefined : Number(seed) };
    if (human) {
      const run = await request('live', json('POST', { ...settings, human }));
      location.assign(run.play);
      return;
    }
    const run = await request('matches', json('POST', { ...settings, rounds: Number(data.get('rounds')) }));
    rememberOwner('training', run);
    $('launch-status').textContent = (run.status === 'queued' ? '已进入队列' : '比赛已启动') + ' · ' + run.count + ' 局 · 种子 ' + run.seed;
    await loadMatches();
  } catch (error) { $('launch-status').textContent = error.message; }
  finally { launching = false; updateSelection(); }
};

$('launch').disabled = true;
async function init() {
  ({ publicServer } = await request('access'));
  await Promise.all([loadTanks(), loadMatches()]);
  setInterval(() => { if (!document.hidden) void loadMatches(); }, 2500);
}
void init().catch(error => { $('roster-status').textContent = error.message; });
