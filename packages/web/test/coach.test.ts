import { describe, expect, it } from 'vitest';
import { describeRules } from '@ricochet/engine';
import type { EliminationReason, MatchReportV2 } from '@ricochet/shared';
import {
  buildDesignPrompt,
  buildRepairPrompt,
  buildReviewPrompt,
  extractStrategy,
  reviewData,
} from '../src/lib/coach';

const rules = describeRules(),
  js = 'export default function decide(obs, memory, random) { return { fire: !!obs.enemy }; }';
const named = 'function decide() { return {}; }',
  arrow = 'const decide = obs => ({ fire: !!obs.enemy });';
const fence = String.fromCharCode(96).repeat(3);
describe('external AI strategy extraction', () => {
  it.each([fence, '~~~', fence + String.fromCharCode(96)])(
    'accepts a complete %s block surrounded by prose',
    f => {
      expect(extractStrategy(['这是回答。', f + 'javascript', js, f, '祝顺利！'].join('\r\n'))).toBe(js);
    },
  );
  it.each([named, arrow])('exports a named entry in raw or fenced code', code => {
    expect(extractStrategy(code)).toBe(code + '\nexport default decide;');
    expect(extractStrategy('~~~mjs\n' + code + '\n~~~')).toBe(code + '\nexport default decide;');
  });
  it('retains raw helpers, leading comments and an existing default export', () => {
    const source = '// keep\nconst ratio = 0.4;\n' + named + '\nexport default decide;';
    expect(extractStrategy('这是一份策略。\n' + source + '\n说明：完整替换即可。')).toBe(source);
  });
  it('accepts an anonymous default or a named export alias', () => {
    expect(extractStrategy('export default obs => ({ move: 1 });')).toBe(
      'export default obs => ({ move: 1 });',
    );
    const source = named + '\nexport { decide as default };';
    expect(extractStrategy(source)).toBe(source);
  });
  it('ignores comments, literals and a non-strategy example when finding the entry', () => {
    const code = '/* export default fake */\nconst doc = "function decide() {}";\n' + arrow;
    expect(extractStrategy('~~~json\n{"example": "export default x"}\n~~~\n~~~js\n' + code + '\n~~~')).toBe(
      code + '\nexport default decide;',
    );
  });
  it('rejects ambiguous solutions including named arrow functions', () => {
    expect(() => extractStrategy('~~~js\n' + js + '\n~~~\n' + fence + 'js\n' + arrow + '\n' + fence)).toThrow(
      /多份/,
    );
  });
  it.each(['~~~js\n' + js, '~~~~js\n' + js + '\n~~~', '~~~js\n' + js + '\n' + fence])(
    'rejects an incomplete or mismatched fence',
    raw => {
      expect(() => extractStrategy(raw)).toThrow(/未闭合/);
    },
  );
  it.each([
    '',
    '继续进攻',
    '~~~js\nconst other = 1;\n~~~',
    '// export default x\nconst msg = "function decide() {}";',
  ])('rejects an absent entry', raw => {
    expect(() => extractStrategy(raw)).toThrow(/策略入口/);
  });
});
describe('v2 design and repair contracts', () => {
  it('embeds the full live descriptor including changed mode configuration and clock', () => {
    const live = describeRules(undefined, { captureTicks: 777 });
    live.rules.decisionTicks = 7;
    const prompt = buildDesignPrompt(live, '  优先抢点  ');
    expect(prompt).toContain(JSON.stringify(live));
    expect(prompt).toContain('每 7 帧');
    expect(prompt.endsWith('优先抢点')).toBe(true);
  });
  it('documents sandbox limits, action shape, nullable enemies and v2 observation fields', () => {
    const p = buildDesignPrompt(rules, ' ');
    for (const s of [
      '.mjs',
      'export default function decide(obs, memory, random)',
      'import',
      'require',
      'async',
      'Date',
      '计时器',
      '网络',
      '25 ms',
      '16 MiB',
      '{ move, turn, fire }',
      'obs.version',
      'obs.mode',
      'obs.tick',
      'obs.rules',
      'obs.self',
      'obs.enemy',
      'obs.enemies',
      'obs.tanks',
      'team',
      'maxShots',
      'shotsPerFire',
      'effects',
      'stats',
      "obs.zones.find(z => z.kind === 'control_point')",
      'x, y, cell, level, radius, occupant, contested, heldTicks, targetTicks',
      'obs.pickups[]',
      'obs.bullets[]',
      'obs.map',
      'walls',
      'links',
      'rows',
      'cols',
      'obs.settling',
      '稳健走位',
    ])
      expect(p).toContain(s);
    expect(p).not.toContain('obs.controlPoint');
  });
  it('carries the design, original reply and verbatim diagnostic into repair', () => {
    const p = buildRepairPrompt(rules, '避弹', '原回答\n' + js, 'Unexpected token (4:8)');
    expect(p.startsWith(buildDesignPrompt(rules, '避弹'))).toBe(true);
    expect(p).toContain('原回答\n' + js);
    expect(p).toContain('Unexpected token (4:8)');
  });
});

const stats = { shots: 3, bounces: 1, selfHits: 0, kills: 1, upgrades: 2, distance: 4.5 };
function round(
  index: number,
  winner: number | null,
  cause: EliminationReason,
): MatchReportV2['rounds'][number] {
  return {
    roundIndex: index,
    seed: index + 20,
    rotation: index % 2,
    mapStyle: 'courtyard',
    ticks: 300,
    digest: 'abcdef01',
    outcome: { winner, winnerTeam: null, reason: winner === null ? 'mutual' : cause, tick: 300 },
    stats: [0, 1].map(i => ({ ...stats, level: 2, alive: winner === i })),
    eliminations: [0, 1]
      .filter(i => i !== winner)
      .map(target => ({
        tick: 240,
        owner: cause === 'self' ? target : 1 - target,
        target,
        reason: cause,
        x: 8,
        y: 7,
        bulletId: 2,
        bounces: cause === 'direct' ? 0 : 1,
      })),
  };
}
const report: MatchReportV2 = {
  id: 'batch',
  version: '2.0',
  modeId: rules.mode.id,
  seed: 20,
  startedAt: '2026-12-10T12:00:00Z',
  bots: ['Blue', 'Red'].map(name => ({
    id: name,
    name,
    avatar: null,
    kind: 'bot',
    strategySha256: 'a'.repeat(64),
  })),
  count: 6,
  rounds: [
    round(0, 0, 'direct'),
    round(1, 1, 'ricochet'),
    round(2, 1, 'ricochet'),
    round(3, 1, 'self'),
    round(4, 1, 'direct'),
    round(5, null, 'self'),
  ],
  summary: { wins: [1, 4], draws: 1, totals: [stats, stats] },
};
describe('AI review of a match from a specific seat', () => {
  it('counts W/D/L and only the selected seat’s eliminations', () => {
    const a = reviewData(rules, report, 0),
      b = reviewData(rules, report, 1);
    expect(a).toMatchObject({
      wins: 1,
      draws: 1,
      losses: 4,
      eliminations: { direct: 1, ricochet: 2, self: 2 },
    });
    expect(b).toMatchObject({
      tank: 'Red',
      wins: 4,
      draws: 1,
      losses: 1,
      eliminations: { direct: 1, ricochet: 0, self: 1 },
    });
  });
  it('prefers distinct losing causes and fills the four examples with another loss', () => {
    const { examples } = reviewData(rules, report, 0);
    expect(examples.map(r => r.round)).toEqual([2, 4, 5, 3]);
    expect(examples[0]).toMatchObject({
      seed: 21,
      seconds: 5,
      rotation: 1,
      result: '负',
      elimination: { tick: 240, reason: 'ricochet' },
    });
  });
  it('does not invent extra rounds for a one-round draw', () => {
    const one = {
      ...report,
      rounds: [round(0, null, 'self')],
      count: 1,
      summary: { ...report.summary, draws: 1, wins: [0, 0] },
    };
    const result = reviewData(rules, one, 1);
    expect(result.examples).toHaveLength(1);
    expect(result.examples[0]?.result).toBe('平');
  });
  it('includes the current source and identifies the SHA used at match time separately', () => {
    const p = buildReviewPrompt(rules, report, 1, js, '继续抢点');
    expect(p).toContain(JSON.stringify(reviewData(rules, report, 1)));
    expect(p).toContain('继续抢点');
    expect(p).toContain('当前装备源码');
    expect(p.endsWith(js)).toBe(true);
  });
  it('handles unavailable source and refuses an unknown seat', () => {
    expect(buildReviewPrompt(rules, report, 0, null)).toContain('没有可用的当前源码');
    expect(() => buildReviewPrompt(rules, report, 4, null)).toThrow(/座次/);
  });
});
