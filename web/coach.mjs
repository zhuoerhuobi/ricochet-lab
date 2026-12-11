import { reasonNames } from './result.mjs';

function instructions(rules) {
  return [
    '请为《折线竞技场》编写一份可直接装备的 JavaScript 坦克策略。只回复一个完整的 js 代码块，不用写操作步骤。',
    '只用标准 JS，单文件，不要 import、require、网络、计时器、异步、Node 或浏览器 API。请默认导出同步函数 export default function decide(obs, memory, random) { ... }。',
    '每轮 memory 是空对象，局内可保存状态；用 random() 取 [0,1) 随机数。每次调用都要返回 {move, turn, fire}，move 和 turn 为 -1 到 1 的数，正值前进/顺时针，fire 为布尔值。QuickJS 每决策 25ms，堆 16MiB，避免无界搜索。',
    'obs.tick 是帧号，obs.rules 是参数，obs.self 是自己，obs.enemy 为最近存活对手（可能为 null），obs.enemies 按距离排序，obs.tanks 是所有车。坦克字段有 id,x,y,angle,vx,vy,speed,cooldown,alive,level,maxShots,shotsPerFire。冷却、弹龄以帧计。obs.bullets 每个有 owner（车 id）, x,y,vx,vy,age,bounces,armed。留意自己的反弹弹，残局也要返回动作。',
    'obs.map 有 width,height,rows,cols,cell，walls 为 {x1,y1,x2,y2} 矩形数组，links[行*cols+列] 为可通行邻格编号数组。格中心为 (列+0.5,行+0.5) 乘 cell。优先用 links 寻路，提前考虑墙壁碰撞。',
    'obs.controlPoint 有 x,y,cell,level,occupant,heldTicks,contested，清算期 obs.settling 非空。每 ' + rules.rules.decisionTicks + ' 帧决策一次。',
    '本局规则和物理参数如下。' + JSON.stringify({
      engine: rules.engine, units: rules.units, rules: rules.rules, players: rules.players,
      loadouts: rules.loadouts, combat: rules.combat, control: rules.control, outcome: rules.outcome,
    }),
  ].join('\n');
}

export function designPrompt(rules, idea) {
  return instructions(rules) + '\n我的战术要求：' + (idea.trim() || '稳健走位，躲避来弹，争取据点升级，择机反击。');
}

export function repairPrompt(rules, idea, reply, error) {
  return designPrompt(rules, idea) + '\n上次战术未通过试跑，请解决以下问题，保留原来的打法。\n' +
    error + '\n上次的回答：\n' + reply;
}

export function extractStrategy(reply) {
  const raw = reply.trim().replace(/\r\n?/g, '\n');
  const blocks = [...raw.matchAll(/(```|~~~)[^\n]*\n([\s\S]*?)\1/g)].map(match => match[2].trim());
  const candidates = blocks.filter(code => /\bexport\s+default\b|\bfunction\s+decide\b/.test(code));
  if (candidates.length > 1) throw Error('找到多份战术，请只粘贴想用的那一份。');
  let code = candidates[0] ?? (blocks.length === 1 ? blocks[0] : '');
  if (!code) {
    if (raw.includes('```') || raw.includes('~~~')) throw Error('代码块不完整，请让豆包重新输出完整战术。');
    const first = raw.search(/^\s*(?:export\s+default\b|(?:const|let|var|function|class|import)\s+|\/\/|\/\*)/m);
    if (first < 0) throw Error('没找到策略代码，请复制豆包的完整回答。');
    code = raw.slice(first).replace(/([};])\s*\n\s*[\u4e00-\u9fff【#][^{};]*$/, '$1').trim();
  }
  if (!/\bexport\s+default\b/.test(code) && /^\s*(?:function\s+decide\b|const\s+decide\s*=)/m.test(code)) {
    code += '\nexport default decide;';
  }
  return code;
}

export function reviewPrompt(rules, report, side, source, idea) {
  const { count, summary, rounds, bots, hz } = report;
  const losses = rounds.filter(r => r.winner !== null && r.winner !== side);
  const mine = r => r.eliminations.find(e => e.target === side);
  const examples = [];
  const types = new Set();
  for (const r of [...losses, ...rounds.filter(r => r.winner === null), ...rounds]) {
    const event = mine(r);
    const cause = event?.reason ?? r.reason;
    if (types.has(cause)) continue;
    types.add(cause);
    examples.push({
      局号: r.id, 地图: r.mapStyle, 种子: r.seed, 出生轮换: r.rotation,
      结局: r.winner === null ? '平' : r.winner === side ? '胜' : '负',
      耗时秒: +(r.ticks / hz).toFixed(2), 我的数据: r.stats[side],
      我的出局: event ? { 秒: +(event.tick / hz).toFixed(2), 原因: reasonNames[event.reason], 击毁者座次: event.owner } : '存活',
    });
    if (examples.length === 4) break;
  }
  const data = {
    引擎: report.engine, 我方座次从零开始: side, 参赛车数: bots.length, 场次: count,
    胜: summary.wins[side], 平: summary.draws, 负: losses.length, 我方累计: summary.totals[side],
    出局原因: rounds.reduce((counts, r) => {
      const hit = mine(r);
      if (hit) counts[hit.reason] = (counts[hit.reason] ?? 0) + 1;
      return counts;
    }, {}),
    典型对局: examples,
  };
  const strategy = source ? '\n我参赛时的策略源码：\n' + source : '\n这次只有战报，请根据数据设计一份新战术。';
  return designPrompt(rules, idea || '保留有效的打法，改进最常见的失败原因。') +
    '\n请先分析战报里的问题，在代码开头用几行注释说明改法，输出完整替换版本。\n' + JSON.stringify(data) + strategy;
}
