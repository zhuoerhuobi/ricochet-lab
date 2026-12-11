import type { EliminationReason, MatchReportV2, RulesDescriptorDto } from '@ricochet/shared';

export function buildDesignPrompt(rules: RulesDescriptorDto, idea: string): string {
  return [
    '请为《折线竞技场》编写战术。只输出一个含完整 JavaScript 源码的代码块，可直接装备。',
    '提交单文件 UTF-8 .mjs，最大 256 KiB。入口为 export default function decide(obs, memory, random) { ... }。',
    '仅使用同步 JavaScript。禁止 import、require、async/await、网络、计时器、Date 及 Node 或浏览器 API。',
    'QuickJS 每次决策限时 25 ms，堆上限 16 MiB。每局独立的 memory 初始为空对象。随机选择只用 random()，范围 [0, 1)。',
    '每次返回 { move, turn, fire }。move、turn 在 [-1, 1] 内，正值分别为前进和顺时针，fire 为布尔值。',
    'ObservationV2 为只读快照。obs.version 是引擎版本。obs.mode 含 id、name、config。obs.tick 是当前物理帧，obs.rules 给出本场参数，每 ' +
      rules.rules.decisionTicks +
      ' 帧决策一次。',
    'obs.self 是己车。obs.enemy 是最近的存活对手，可能为 null。obs.enemies 为按距离排序的存活对手。obs.tanks 包含所有车，包括出局者。',
    '坦克字段有 id、team（可为 null）、x、y、angle、heading、vx、vy、speed、cooldown、alive、level、maxShots、shotsPerFire、effects 和 stats（shots、bounces、selfHits、kills、upgrades、distance）。',
    "从 obs.zones.find(z => z.kind === 'control_point') 取得据点，先判断是否存在。字段有 x, y, cell, level, radius, occupant, contested, heldTicks, targetTicks。occupant 为座次或 null。",
    'obs.pickups[] 为道具，可为空。obs.bullets[] 含 owner、team、x、y、vx、vy、age、bounces、armed。留意反弹后的己方炮弹。',
    'obs.map 包含 walls、links、rows、cols、cell、width、height。walls 是 {x1,y1,x2,y2,horizontal} 矩形，links[行 * cols + 列] 给出可通行邻格。原点在左上。',
    'obs.settling 非 null 时是残弹清算截止帧，仍需处理来弹。obs.eliminations 记录出局事件。',
    '本场规则（GET /api/v2/rules）',
    JSON.stringify(rules),
    '我的战术要求',
    idea.trim() || '稳健走位，争取据点升级，规避来弹后反击。',
  ].join('\n');
}

export function buildRepairPrompt(
  rules: RulesDescriptorDto,
  idea: string,
  previousReply: string,
  errorMessage: string,
): string {
  return [
    buildDesignPrompt(rules, idea),
    '请保留原打法，按以下校验或试跑错误修复，输出完整替换文件。',
    '实际错误',
    errorMessage,
    '上次回答或实际试跑源码',
    previousReply,
  ].join('\n');
}

// Mask comments and quoted literals when looking for declarations. Never execute a pasted answer.
function signature(code: string) {
  return code.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60/g,
    ' ',
  );
}
const hasDefault = /\bexport\s+(?:default\b|\{[^}]*\bas\s+default\b[^}]*\})/;
const definesDecide =
  /(?:^|[;}\n])\s*(?:export\s+)?(?:function\s+decide\s*\(|(?:const|let|var)\s+decide\s*=)/;
const entry = (s: string) => hasDefault.test(signature(s)) || definesDecide.test(signature(s));

export function extractStrategy(reply: string): string {
  const raw = reply.replace(/\r\n?/g, '\n').trim();
  const blocks: string[] = [];
  let fence = '',
    lines: string[] = [];
  for (const line of raw.split('\n')) {
    if (fence) {
      const end = line.trim();
      if (end.length >= fence.length && [...end].every(c => c === fence[0])) {
        blocks.push(lines.join('\n').trim());
        fence = '';
      } else lines.push(line);
    } else {
      const opening = line.match(/^\s*(\x60{3,}|~{3,})[^\n]*$/);
      if (opening) {
        fence = opening[1]!;
        lines = [];
      }
    }
  }
  if (fence) throw new Error('代码块未闭合，请粘贴完整回答。');
  let code: string;
  if (blocks.length) {
    const candidates = blocks.filter(entry);
    if (candidates.length > 1) throw new Error('找到多份战术，请只保留要装备的一份。');
    code = candidates[0] ?? '';
  } else {
    const start = raw.search(
      /^[ \t]*(?:export\b|(?:const|let|var|function|class|async|import)\s+|\/\/|\/\*|["']use strict["'])/m,
    );
    code =
      start < 0
        ? ''
        : raw
            .slice(start)
            .replace(
              /([};])\s*\n[ \t]*(?:说明[：:]|提示[：:]|以上|这[份段个]|希望|Explanation:|This (?:strategy|code)\b)[^\n]*$/i,
              '$1',
            )
            .trim();
  }
  if (!entry(code)) throw new Error('没有找到策略入口，请复制含默认导出或 decide 定义的完整源码。');
  return hasDefault.test(signature(code)) ? code : code + '\nexport default decide;';
}

type Round = MatchReportV2['rounds'][number];
export function reviewData(rules: RulesDescriptorDto, report: MatchReportV2, side: number) {
  const bot = report.bots[side];
  if (!bot) throw new Error('战报中找不到这个座次');
  const result = (r: Round) => (r.outcome.winner === null ? '平' : r.outcome.winner === side ? '胜' : '负');
  const mine = (r: Round) => r.eliminations.find(e => e.target === side);
  const cause = (r: Round) => mine(r)?.reason ?? r.outcome.reason;
  const order = ['负', '平', '胜'].flatMap(outcome => report.rounds.filter(r => result(r) === outcome));
  const samples: Round[] = [],
    causes = new Set<string>();
  for (const r of order) {
    if (!causes.has(cause(r))) {
      samples.push(r);
      causes.add(cause(r));
    }
    if (samples.length === 4) break;
  }
  for (const r of order) {
    if (samples.length === 4) break;
    if (!samples.includes(r)) samples.push(r);
  }
  const eliminations: Record<EliminationReason, number> = { direct: 0, ricochet: 0, self: 0 };
  for (const r of report.rounds) {
    const hit = mine(r);
    if (hit) eliminations[hit.reason]++;
  }
  const wins = report.summary.wins[side]!,
    draws = report.summary.draws;
  return {
    matchId: report.id,
    mode: report.modeId,
    engine: report.version,
    seed: report.seed,
    side,
    tank: bot.name,
    matchStrategySha256: bot.strategySha256 ?? null,
    entrants: report.bots.map(b => b.name),
    rounds: report.count,
    wins,
    draws,
    losses: report.count - wins - draws,
    totals: report.summary.totals[side],
    eliminations,
    examples: samples.map(r => ({
      round: r.roundIndex + 1,
      seed: r.seed,
      rotation: r.rotation,
      map: r.mapStyle,
      result: result(r),
      winner: r.outcome.winner,
      reason: r.outcome.reason,
      seconds: +(r.ticks / rules.rules.hz).toFixed(2),
      stats: r.stats[side],
      elimination: mine(r) ?? null,
    })),
  };
}
export function buildReviewPrompt(
  rules: RulesDescriptorDto,
  report: MatchReportV2,
  side: number,
  source: string | null,
  idea = '',
): string {
  return [
    buildDesignPrompt(rules, idea || '保留有效打法，优先改进最常见的出局原因。'),
    '根据战报在代码开头用注释说明改动，区分样例和全场统计。座次从 0 开始。',
    JSON.stringify(reviewData(rules, report, side)),
    source === null
      ? '没有可用的当前源码，请根据战报设计一份新战术。'
      : '当前装备源码（可能与参赛版本不同）\n' + source,
  ].join('\n');
}
