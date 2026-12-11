import { currentKey, request, tankKey, tankToken, challenge } from './garage.mjs';
import { designPrompt, extractStrategy, repairPrompt, reviewPrompt } from './coach.mjs';
import { reasonNames } from './result.mjs';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const recovery = location.hash.slice(1);
if (recovery) history.replaceState(null, '', location.pathname + location.search);
const workshop = id => '/api/tanks/' + encodeURIComponent(id) + '/workshop';
const saved = (key, id = mine.id) => 'ricochet.workshop.' + id + '.' + key;
let rules, tanks, mine, rival, source, trialSource, lastError, editing, photo, timer;
let opponent = 'practice-easy', reviewing;

function notify(text) {
  const notice = $('notice');
  (document.querySelector('dialog[open]') ?? document.body).append(notice);
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { notice.hidden = true; }, 3800);
}

async function copy(value, message) {
  try {
    await navigator.clipboard.writeText(value);
    notify(message);
  } catch {
    $('selection').value = value;
    $('manual').showModal();
    $('selection').focus();
    $('selection').select();
  }
}
$('manual').onclose = () => { $('selection').value = ''; };
document.querySelectorAll('[data-close]').forEach(button => {
  button.onclick = () => button.closest('dialog').close();
});

function avatar(badge, url, fallback) {
  badge.textContent = Array.from(fallback)[0];
  if (url) {
    const image = new Image();
    image.src = url;
    image.alt = '';
    badge.replaceChildren(image);
  }
}

function openTank(id) {
  const url = new URL('/workshop.html', location.origin);
  url.searchParams.set('tank', id);
  if (rival && rival.id !== id) url.searchParams.set('challenge', rival.id);
  location.assign(url);
}

function tankForm(edit) {
  editing = edit;
  photo = null;
  $('workspace').hidden = $('my-tank').hidden = true;
  $('register').hidden = false;
  $('register').querySelector('h2').textContent = edit ? '编辑坦克' : '创建你的坦克';
  $('register').querySelector('p').hidden = edit;
  $('nickname').value = edit ? mine.name : '';
  $('photo').value = '';
  avatar($('preview'), edit && mine.avatar, '+');
  $('save').textContent = edit ? '保存修改' : '创建坦克';
  $('cancel').hidden = !mine;
  $('restore').hidden = Boolean(mine);
}

// Compress phone photos before uploading, so the original photo and its metadata stay local.
async function crop(file) {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const edge = Math.min(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 320;
    canvas.getContext('2d').drawImage(image, (image.naturalWidth - edge) / 2, (image.naturalHeight - edge) / 2,
      edge, edge, 0, 0, 320, 320);
    return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  } finally { URL.revokeObjectURL(image.src); }
}

$('photo').onchange = async () => {
  const file = $('photo').files[0];
  if (!file) return;
  $('save').disabled = true;
  try {
    photo = await crop(file);
    const url = URL.createObjectURL(photo);
    avatar($('preview'), url, '+');
    $('preview').querySelector('img').onload = () => URL.revokeObjectURL(url);
  } catch { notify('图片无法读取，请换一张照片'); }
  finally { $('save').disabled = false; }
};
$('register').onsubmit = async event => {
  event.preventDefault();
  const name = $('nickname').value.trim();
  if (!name) return notify('请给坦克起个名字');
  if ($('save').disabled) return;
  $('save').disabled = true;
  try {
    if (!editing) {
      const id = 'tank-' + Array.from(crypto.getRandomValues(new Uint8Array(7)), byte => byte.toString(16).padStart(2, '0')).join('');
      const created = await request('/api/tanks', { id, name });
      localStorage.setItem(tankKey(id), created.ownerToken);
      localStorage.setItem(currentKey, id);
      mine = created;
      editing = true;
    } else if (mine.name !== name) {
      mine = await request('/api/tanks/' + mine.id, { name }, tankToken(mine.id), 'PATCH');
    }
    if (photo) {
      await request('/api/tanks/' + mine.id + '/avatar', photo, tankToken(mine.id), 'PUT');
    }
    openTank(mine.id);
  } catch (error) {
    if (editing && photo) {
      $('cancel').hidden = false;
      $('save').textContent = '重试保存';
    }
    notify(error.message);
    $('save').disabled = false;
  }
};
$('edit').onclick = () => tankForm(true);
$('cancel').onclick = () => openTank(mine.id);
$('add').onclick = () => { $('picker').close(); tankForm(false); };
$('switch').onclick = () => {
  const options = tanks.filter(tank => tankToken(tank.id)).map(tank => {
    const option = document.createElement('button');
    option.textContent = tank.name;
    if (tank.id === mine.id) option.setAttribute('aria-current', 'true');
    option.onclick = () => openTank(tank.id);
    return option;
  });
  $('tank-options').replaceChildren(...options);
  $('picker').showModal();
};

function restoreDialog(link = '') {
  $('picker').close();
  $('restore-link').value = link;
  $('recovery-error').textContent = '';
  $('recover').showModal();
}
$('import').onclick = $('restore').onclick = () => restoreDialog();
$('recover').onclose = () => { $('restore-link').value = ''; };
$('recover-now').onclick = async () => {
  const match = /#restore=([a-z0-9-]{1,32})\.([\w-]{43})$/.exec($('restore-link').value.trim());
  if (!match) { $('recovery-error').textContent = '请使用换机备份里的恢复链接'; return; }
  const [, id, token] = match;
  $('recover-now').disabled = true;
  try {
    await request(workshop(id), undefined, token);
    localStorage.setItem(tankKey(id), token);
    openTank(id);
  } catch (error) {
    $('recovery-error').textContent = '无法恢复 · ' + error.message;
    $('recover-now').disabled = false;
  }
};

async function showCard(isBackup) {
  const url = new URL('/workshop.html', location.origin);
  if (isBackup) url.hash = 'restore=' + mine.id + '.' + tankToken(mine.id);
  else url.searchParams.set('challenge', mine.id);
  try {
    const { qrcode } = await import('/qrcode.mjs');
    const qr = qrcode(0, 'M');
    qr.addData(url.href);
    qr.make();
    const size = qr.getModuleCount(), scale = 12;
    const canvas = document.createElement('canvas');
    canvas.width = (size + 8) * scale;
    canvas.height = canvas.width + 168;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Bake the warning into the downloaded image, so the two codes remain distinct in Photos.
    ctx.fillStyle = isBackup ? '#ffad68' : '#e3fa75';
    ctx.fillRect(0, 0, canvas.width, 88);
    ctx.fillStyle = '#191c18';
    ctx.textAlign = 'center';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText(isBackup ? '私密恢复码 · 请勿转发' : '折线竞技场 · 好友挑战', canvas.width / 2, 56, canvas.width - 28);
    ctx.font = 'bold 38px sans-serif';
    ctx.fillText(mine.name, canvas.width / 2, canvas.height - 38, canvas.width - 40);
    ctx.fillStyle = 'black';
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (qr.isDark(y, x)) ctx.fillRect((x + 4) * scale, 88 + (y + 4) * scale, scale, scale);
    }
    $('code').src = canvas.toDataURL();
    $('download-code').href = $('code').src;
    $('download-code').download = mine.id + (isBackup ? '-私密备份' : '-好友挑战') + '.png';
    $('card-title').textContent = isBackup ? '私密恢复码' : '好友挑战名片';
    $('card').classList.toggle('private', isBackup);
    $('card-note').textContent = isBackup ? '新手机扫码恢复。持码人可查看和修改战术，请勿转发。' : '好友扫码就能挑战你的坦克';
    $('copy-url').textContent = isBackup ? '复制私密恢复链接' : '复制挑战链接';
    $('copy-url').onclick = () => copy(url.href, isBackup ? '恢复链接已复制，请妥善保存' : '挑战链接已复制，发给朋友吧');
    $('card').showModal();
  } catch { notify('二维码加载失败，请刷新重试'); }
}
$('card').onclose = () => {
  $('code').removeAttribute('src');
  $('download-code').removeAttribute('href');
  $('copy-url').onclick = null;
};
$('backup').onclick = () => showCard(true);
$('share').onclick = () => showCard(false);

async function duel(bot) {
  $('versus').disabled = $('drive').disabled = true;
  try { await challenge(rival, bot); }
  catch (error) {
    notify(error.message);
    $('versus').disabled = $('drive').disabled = false;
  }
}
$('drive').onclick = () => duel(null);
$('versus').onclick = () => {
  if (mine) void duel(mine);
  else $('nickname').focus();
};

function tab(train) {
  $('design').hidden = train;
  $('training').hidden = !train;
  $('design-tab').setAttribute('aria-pressed', String(!train));
  $('train-tab').setAttribute('aria-pressed', String(train));
}
$('design-tab').onclick = () => tab(false);
$('train-tab').onclick = () => tab(true);
$('idea').oninput = () => localStorage.setItem(saved('idea'), $('idea').value);
document.querySelectorAll('[data-idea]').forEach(button => {
  button.onclick = () => {
    $('idea').value = button.dataset.idea;
    $('idea').oninput();
  };
});
$('copy-design').onclick = () => {
  $('paste-guide').hidden = false;
  void copy(designPrompt(rules, $('idea').value), '已复制，去豆包粘贴发送');
};
function clearTrial() {
  trialSource = lastError = '';
  $('trial-result').hidden = $('equip').hidden = $('repair').hidden = true;
  $('trial').hidden = false;
  $('trial').disabled = !$('reply').value.trim();
}
$('reply').oninput = () => {
  clearTrial();
  sessionStorage.setItem(saved('reply'), $('reply').value);
};
$('paste').onclick = async () => {
  try {
    const answer = await navigator.clipboard.readText();
    if (!answer.trim()) throw Error();
    $('reply').value = answer;
    $('reply').oninput();
  } catch {
    $('reply').focus();
    notify('请长按回答框，选择粘贴');
  }
};
function trialBusy(busy) {
  $('trial').disabled = $('paste').disabled = $('equip').disabled = $('reply').readOnly = busy;
  $('trial').textContent = busy ? '正在试跑…' : '校验并试跑';
}
function trialError(error) {
  lastError = error.message;
  $('trial-result').dataset.error = 'true';
  $('trial-result').textContent = lastError;
  $('trial-result').hidden = $('repair').hidden = false;
}
$('trial').onclick = async () => {
  clearTrial();
  trialBusy(true);
  try {
    const draft = extractStrategy($('reply').value);
    const result = await request(workshop(mine.id), draft, tankToken(mine.id));
    const outcome = result.winner === 0 ? '胜' : result.winner === null ? '平' : '负';
    trialSource = draft;
    $('trial-result').textContent = '试跑通过 · 对简单陪练（' + outcome + '） · ' + reasonNames[result.reason] +
      ' · ' + (result.ticks / rules.rules.hz).toFixed(1) + ' 秒';
    $('trial-result').dataset.error = 'false';
    $('trial-result').hidden = $('equip').hidden = false;
    $('trial').hidden = true;
  } catch (error) { trialError(error); }
  finally {
    trialBusy(false);
    $('trial-result').scrollIntoView({ block: 'nearest' });
  }
};
$('repair').onclick = () => copy(repairPrompt(rules, $('idea').value, $('reply').value, lastError), '已复制报错和回答，发给豆包修复');
$('equip').onclick = async () => {
  if (!trialSource) return;
  trialBusy(true);
  try {
    mine = await request(workshop(mine.id), trialSource, tankToken(mine.id), 'PUT');
    source = trialSource;
    $('reply').value = '';
    $('reply').oninput();
    $('paste-guide').hidden = true;
    $('equipped').textContent = '已装备 · 自定义战术';
    tab(true);
    updateReview();
    $('workspace').scrollIntoView({ block: 'nearest' });
    notify('战术已装备，选个对手试试');
  } catch (error) { trialError(error); }
  finally { trialBusy(false); $('trial').disabled = !$('reply').value.trim(); }
};

function choose(id) {
  opponent = id;
  let preset = false;
  for (const level of document.querySelectorAll('[data-id]')) {
    if (level.dataset.id === id) preset = true;
    level.setAttribute('aria-pressed', String(level.dataset.id === id));
  }
  $('opponent').value = preset ? '' : id;
}
for (const level of document.querySelectorAll('[data-id]')) level.onclick = () => choose(level.dataset.id);
$('opponent').onchange = () => choose($('opponent').value || 'practice-easy');

function updateReview() {
  if (!reviewing) return;
  const { report, side } = reviewing;
  const include = source && report.bots[side].sha256 === mine.strategy.sha256;
  $('source-hint').textContent = include ? '将复制本车战术代码和战绩，供豆包改进。' : '本次使用默认或旧版战术，仅复制战绩。';
  $('copy-review').onclick = () => {
    void copy(reviewPrompt(rules, report, side, include ? source : null, $('idea').value), '复盘已复制，发给豆包后粘贴新回答');
    tab(false);
    $('paste-guide').hidden = false;
  };
}

function showReport(report) {
  const side = report.bots.findIndex(bot => bot.id === mine.id && bot.control !== 'human');
  if (side < 0) throw Error('这辆坦克没有参加该场比赛');
  reviewing = { report, side };
  const { wins, draws } = report.summary;
  const losses = report.count - wins[side] - draws;
  $('rate').textContent = Math.round(wins[side] * 100 / report.count) + '%';
  $('wins').textContent = wins[side];
  $('draws').textContent = draws;
  $('losses').textContent = losses;
  const rivals = report.bots.filter((_, index) => index !== side).map(bot => bot.name);
  $('results-title').textContent = '对阵 ' + rivals.join('、') + ' · ' + report.count + ' 局';
  const link = (text, suffix) => {
    const a = document.createElement('a');
    a.href = '/?run=' + encodeURIComponent(report.id) + suffix;
    a.textContent = text;
    $('links').append(a);
  };
  $('links').replaceChildren();
  const win = report.rounds.find(r => r.winner === side);
  const loss = report.rounds.find(r => r.winner !== null && r.winner !== side);
  if (win) link('胜局回放', '&round=' + win.id);
  if (loss) link('败局回放', '&round=' + loss.id);
  if (!win && !loss) link('平局回放', '&round=1');
  link('完整战报', '&view=report');
  updateReview();
  $('summary').hidden = false;
}

async function track(id) {
  $('once').disabled = $('hundred').disabled = true;
  $('progress').hidden = false;
  $('summary').hidden = true;
  try {
    for (;;) {
      const state = await request('/api/matches/' + encodeURIComponent(id));
      if (state.status === 'complete') {
        const report = await request(state.report);
        showReport(report);
        $('progress').hidden = true;
        break;
      }
      if (state.status === 'failed') throw Error(state.error || '训练未完成');
      $('progress').textContent = (state.status === 'queued' ? '排队中' : '训练中') + ' · ' + state.done + ' / ' + state.count;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  } catch (error) {
    $('progress').textContent = '读取战绩失败 · ' + error.message;
  } finally {
    $('once').disabled = $('hundred').disabled = false;
  }
}
async function train(rounds) {
  $('once').disabled = $('hundred').disabled = true;
  $('progress').hidden = false;
  $('progress').textContent = '正在安排对局…';
  try {
    const job = await request('/api/training', { tanks: [mine.id, opponent], rounds });
    history.replaceState(null, '', '/workshop.html?' + new URLSearchParams({ tank: mine.id, review: job.id }));
    localStorage.setItem(saved('match'), job.id);
    if (job.ownerToken) localStorage.setItem('ricochet.owner.training.' + job.id, job.ownerToken);
    await track(job.id);
  } catch (error) {
    $('progress').textContent = error.message;
    $('once').disabled = $('hundred').disabled = false;
  }
}
$('once').onclick = () => train(1);
$('hundred').onclick = () => train(100);

async function init() {
  [rules, tanks] = await Promise.all([request('/api/rules'), request('/api/tanks')]);
  const garage = tanks.filter(tank => tankToken(tank.id));
  mine = garage.find(tank => tank.id === params.get('tank')) ??
    garage.find(tank => tank.id === localStorage.getItem(currentKey)) ?? garage[0];
  rival = tanks.find(tank => tank.id === params.get('challenge'));
  if (rival && rival.id !== mine?.id) {
    avatar($('rival-avatar'), rival.avatar, rival.name);
    $('rival-name').textContent = rival.name;
    $('versus').textContent = mine ? '派我的坦克' : '先创建坦克';
    $('duel').hidden = false;
  }
  if (recovery) restoreDialog('#' + recovery);
  if (!mine) {
    $('load').hidden = true;
    tankForm(false);
    return;
  }
  const state = await request(workshop(mine.id), undefined, tankToken(mine.id));
  mine = state.tank;
  source = state.source;
  localStorage.setItem(currentKey, mine.id);
  avatar($('avatar'), mine.avatar, mine.name);
  $('tank-name').textContent = mine.name;
  $('equipped').textContent = source ? '已装备 · 自定义战术' : '已装备 · 默认战术';
  $('idea').value = localStorage.getItem(saved('idea')) || '';
  $('reply').value = sessionStorage.getItem(saved('reply')) || '';
  clearTrial();
  const others = tanks.filter(tank => tank.id !== mine.id && !['practice-easy','practice-medium','practice-hard'].includes(tank.id));
  $('opponent').replaceChildren(new Option('选择对手', ''), ...others.map(tank => new Option(tank.name, tank.id)));
  $('load').hidden = true;
  $('my-tank').hidden = $('workspace').hidden = false;
  const lastMatch = params.get('review') || localStorage.getItem(saved('match'));
  if (lastMatch) {
    if (params.has('review')) tab(true);
    await track(lastMatch);
  }
}

init().catch(error => {
  $('load').textContent = '车库打开失败 · ' + error.message;
  $('load').hidden = false;
  $('restore').hidden = false;
  $('load').after($('restore'));
});
