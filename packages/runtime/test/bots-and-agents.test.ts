import { readFile } from 'node:fs/promises';
import { parse } from 'acorn';
import { simple } from 'acorn-walk';
import { expect, it } from 'vitest';
import { Replay, fingerprint } from '@ricochet/engine';
import { runBatchMatch, type RuntimeEntrant } from '@ricochet/runtime';

const flagship = ['gpt-astra', 'gpt-sol', 'gemini-carbon', 'gemini-neon'];
const practice = ['easy', 'medium', 'hard', 'ember', 'vector'];
const modulePath = (id: string) => (flagship.includes(id) ? 'agents/' : 'bots/') + id + '.mjs';
const rosters = [
  ['easy', 'medium'], ['hard', 'ember'], ['vector', 'gemini-carbon'], ['gpt-astra', 'gemini-neon'], ['gpt-sol', 'hard'],
  ['easy', 'medium', 'hard', 'ember'], ['vector', 'easy', 'medium', 'hard'], flagship,
];

it('resolves every shipped strategy and compatibility entry exclusively through the browser-safe SDK', async () => {
  for (const id of [...practice, ...flagship, 'sdk', 'navigation']) {
    const source = await readFile(new URL('../../../' + modulePath(id), import.meta.url), 'utf8');
    const deps: unknown[] = [];
    simple(parse(source, { sourceType: 'module', ecmaVersion: 'latest' }), {
      ImportDeclaration(node) { deps.push(node.source.value); },
      ExportNamedDeclaration(node) { if (node.source) deps.push(node.source.value); },
      ExportAllDeclaration(node) { deps.push(node.source.value); },
      ImportExpression() { throw new Error('Unexpected dynamic import in ' + id); },
    });
    expect(deps.length).toBeGreaterThan(0);
    expect(deps.every(dep => dep === '@ricochet/engine/sdk' || dep === 'ricochet-lab/bot')).toBe(true);
  }
});

it.each(rosters.map(ids => ({ label: ids.join(' / '), ids })))('runs two reproducible rounds of $label', async ({ ids }) => {
  const entrants: RuntimeEntrant[] = ids.map(id => ({ kind: 'bot', runtime: 'module', id, name: id, modulePath: modulePath(id) }));
  const options = { id: 'smoke', startedAt: '2026-12-11T00:00:00Z', entrants, seed: 42017, rounds: 2 };
  const parallel = await runBatchMatch({ ...options, jobs: 2 });
  expect(await runBatchMatch({ ...options, jobs: 1 })).toEqual(parallel);
  let upgrades = 0;
  for (const round of parallel.rounds) {
    const replay = new Replay(round);
    expect(fingerprint(replay.seek(round.ticks))).toBe(round.digest);
    const events = replay.events.filter(e => e.type === 'upgrade');
    expect(events.length).toBe(round.stats.reduce((total, t) => total + t.upgrades, 0));
    upgrades += events.length;
  }
  if (ids === flagship) expect(upgrades).toBeGreaterThan(0);
}, 30_000);
