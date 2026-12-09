import { HZ } from '../engine/game.mjs';

export const reasonNames = {
  direct: '直接命中', ricochet: '反弹命中', self: '反弹自伤', mutual: '全员出局', timeout: '限时平局',
};

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Both the live server and saved rounds identify the winner by seat, including seat zero.
export function showRoundResult(panel, { winner, reason, ticks, stats }, bots, human = -1) {
  const victor = winner === null ? null : bots[winner];
  const personal = human >= 0 && human < bots.length;
  let title = '本局平局';
  if (victor) title = personal ? (winner === human ? '你获胜了' : '本局战败') : victor.name + ' 获胜';
  panel.dataset.outcome = victor ? (personal && winner !== human ? 'loss' : 'win') : 'draw';

  const identity = element('div', 'result-identity');
  const badge = element('span', 'result-badge', victor ? Array.from(victor.name)[0] : '=');
  badge.setAttribute('aria-hidden', 'true');
  if (victor?.avatar) {
    const image = element('img');
    image.src = victor.avatar; image.alt = '';
    badge.replaceChildren(image);
  }
  const copy = element('div', 'result-copy');
  const meta = [reasonNames[reason], (ticks / HZ).toFixed(1) + ' 秒'];
  if (victor && personal) meta.unshift('胜者 ' + victor.name);
  const heading = element('h2', '', title);
  heading.id = panel.id + '-title';
  panel.setAttribute('aria-labelledby', heading.id);
  copy.append(heading, element('p', '', meta.filter(Boolean).join(' · ')));
  identity.append(badge, copy);

  const pilot = personal ? stats[human] : victor && stats[winner];
  const metrics = element('dl', 'result-stats');
  const numbers = pilot ? [
    [personal ? '你的击毁' : '胜者击毁', pilot.kills],
    [personal ? '你的发射弹数' : '胜者发射弹数', pilot.shots],
    ['终局等级', pilot.level],
  ] : [
    ['参赛坦克', bots.length],
    ['总发射弹数', stats.reduce((sum, tank) => sum + tank.shots, 0)],
  ];
  for (const [label, value] of numbers) {
    if (value === undefined) continue;
    const metric = element('div');
    metric.append(element('dt', '', label), element('dd', '', value));
    metrics.append(metric);
  }
  panel.querySelector('.result-content').replaceChildren(identity, metrics);
  panel.hidden = false;
}
