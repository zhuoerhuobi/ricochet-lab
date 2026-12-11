import { describe, expect, it } from 'vitest';
import { createGame, observe } from '@ricochet/engine';
import { packAction, randomFrom } from '@ricochet/engine/sdk';
import { checkSingleFile, hostedBot, loadModuleBot, sha256Hex, STRATEGY_MAX_BYTES } from '@ricochet/runtime';

const view = observe(createGame({ seed: 2 }))[0]!;
describe('single-file source', () => {
  it.each([
    "import 'other'", "import { x } from './a.js'", "export * from 'other'", "export * as ns from 'other'",
    "export { default as x } from 'other'", "export default () => () => import('a')",
  ])('rejects external syntax in %s', source => expect(() => checkSingleFile(source)).toThrow(/single file/i));
  it('accepts local exports, comments and strings containing import syntax', () => {
    checkSingleFile("/* import 'absent' */ const decide = () => ({ text: \"import('x')\" }); export { decide as default }");
  });
  it('enforces the inclusive UTF-8 byte limit and hashes raw bytes', () => {
    const prefix = "export default () => ({}); //";
    const exact = prefix.padEnd(STRATEGY_MAX_BYTES, 'x');
    expect(() => checkSingleFile(exact)).not.toThrow();
    expect(() => checkSingleFile(exact.slice(0, -1) + '界')).toThrow(/256 KiB/);
    expect(sha256Hex(new Uint8Array([97, 98, 99]))).toBe(sha256Hex('abc'));
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('QuickJS seat', () => {
  it('persists private memory, copies the observation and starts a fresh RNG for every seat', async () => {
    const source = `export default (obs, memory, random) => {
      obs.self.x = -1;
      memory.n = (memory.n ?? 0) + 1;
      return { move: random() * 2 - 1, turn: Math.random(), fire: memory.n % 2 === 0 };
    }`;
    const a = await hostedBot(source, 'a', 17), b = await hostedBot(source, 'b', 17);
    try {
      const random = randomFrom(17);
      const expected = [false, true, false].map(fire => packAction({ move: random() * 2 - 1, turn: random(), fire }));
      for (const bot of [a, b]) {
        expect(expected.map(() => bot.packed(view))).toEqual(expected);
        expect(bot.sha256).toBe(sha256Hex(source));
      }
      expect(view.self.x).toBeGreaterThan(0);
    } finally { a.dispose(); b.dispose(); }
    a.dispose();
    expect(() => a.packed(view)).toThrow(/disposed/);
  });
  it.each([
    ['syntax', 'export default ( =>', /unexpected|syntax/i],
    ['missing default', 'export const name = "no bot"', /default export/i],
    ['non-function default', 'export default 2', /default export/i],
    ['async decide', 'export default async () => ({})', /async|synchronous/i],
    ['init interrupt', 'while (true) {} export default () => ({})', /timed out \(100 ms\)/],
    ['hosted import', "export default () => import('anything')", /single file/i],
  ] as const)('rejects %s at initialization', async (_id, source, message) => {
    await expect(hostedBot(source, 'test', 0)).rejects.toThrow(message);
  });
  it.each([
    ['decision interrupt', 'while (true) {}', /timed out \(25 ms\)/],
    ['sparse memory bomb', 'new Array(1e8); return {}', /memory limit/i],
    ['WASM heap exhaustion', 'new ArrayBuffer(32 * 1024 * 1024); return {}', /out of memory|allocation/i],
    ['stack exhaustion', 'function recurse() { return 1 + recurse() } recurse()', /stack/i],
    ['Promise result', 'return Promise.resolve({})', /synchronously/i],
    ['thenable result', 'return { then() {} }', /synchronously/i],
  ] as const)('rejects %s and still disposes the runtime', async (_id, body, message) => {
    const bot = await hostedBot('export default () => {' + body + '}', 'test', 0);
    try { expect(() => bot.packed(view)).toThrow(message); } finally { bot.dispose(); }
  });
});

it('only loads shipped native modules', async () => {
  await expect(loadModuleBot('packages/runtime/dist/index.js', 'upload', 1)).rejects.toThrow(/trusted built-in/);
  const bot = await loadModuleBot('bots/easy.mjs', 'Practice', 1);
  try { expect(Number.isInteger(bot.packed(view))).toBe(true); } finally { bot.dispose(); }
});
