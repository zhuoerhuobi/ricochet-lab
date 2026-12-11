import { DefaultIntrinsics, newQuickJSWASMModule, type QuickJSHandle, type QuickJSWASMModule, type VmCallResult } from 'quickjs-emscripten';
import { packAction, randomFrom } from '@ricochet/engine/sdk';
import { checkSingleFile, sha256Hex } from './source.js';
import type { BotHandle } from './types.js';

const HEAP = 16 * 1024 * 1024;
const INIT_MS = 100, DECISION_MS = 25;

export async function hostedBot(source: string, name: string, seed: number): Promise<BotHandle> {
  checkSingleFile(source);
  let seat: Pick<BotHandle, 'packed' | 'dispose'> | undefined = initialize(await newQuickJSWASMModule(), source, name, seed);
  function dispose() {
    const owned = seat;
    seat = undefined;
    owned?.dispose();
  }
  return { name, sha256: sha256Hex(source), dispose, packed(view) {
    if (!seat) throw new Error(name + ': strategy has been disposed');
    try { return seat.packed(view); } catch (error) { dispose(); throw error; }
  } };
}

function initialize(wasm: QuickJSWASMModule, source: string, name: string, seed: number): Pick<BotHandle, 'packed' | 'dispose'> {
  const rt = wasm.newRuntime();
  rt.setMemoryLimit(HEAP);
  rt.setMaxStackSize(384 * 1024);
  const vm = rt.newContext({ intrinsics: { ...DefaultIntrinsics, Date: false } });
  let budget = INIT_MS, deadline = performance.now() + budget, interrupted = false;
  rt.setInterruptHandler(() => (interrupted ||= performance.now() >= deadline));
  const handles: QuickJSHandle[] = [];
  let formatError: QuickJSHandle | undefined, trapped = false;
  function enter<T>(call: () => T): T {
    try { return call(); } catch (cause) {
      // A native Wasm trap can unwind past QuickJS's C cleanup (e.g. a small host stack).
      // Its private Wasm instance must be dropped as a unit. Other seats never share this heap.
      trapped = true;
      throw new Error(name + ': ' + (cause instanceof Error ? cause.message : 'QuickJS VM trapped'), { cause });
    }
  }
  function keep(handle: QuickJSHandle) { handles.push(handle); return handle; }
  function dispose() {
    if (trapped) return;
    while (handles.length) handles.pop()!.dispose();
    vm.dispose();
    rt.dispose();
  }
  function timeout() { return new Error(name + ': strategy timed out (' + budget + ' ms)'); }
  function take(result: VmCallResult<QuickJSHandle>): QuickJSHandle {
    if (!result.error) {
      if (!interrupted && performance.now() < deadline) return result.value;
      result.value.dispose();
      throw timeout();
    }
    try {
      if (interrupted || performance.now() >= deadline) throw timeout();
      let message = 'Strategy execution failed (QuickJS memory limit is 16 MiB)';
      // Never dump a guest object or its stack into the host. Even error accessors run under the deadline.
      if (formatError) {
        const formatted = enter(() => vm.callFunction(formatError!, vm.undefined, result.error));
        if (formatted.error) formatted.error.dispose();
        else {
          try { message = vm.getString(formatted.value) || message; } finally { formatted.value.dispose(); }
        }
      }
      if (interrupted) throw timeout();
      throw new Error(name + ': ' + message);
    } finally { if (!trapped) result.error.dispose(); }
  }
  try {
    formatError = keep(take(vm.evalCode(`(() => {
      const slice = Function.call.bind(String.prototype.slice);
      return e => { const m = typeof e === 'string' ? e : e?.message; return typeof m === 'string' ? slice(m, 0, 240) : ''; };
    })()`)));
    // Capture the adapter's intrinsics before evaluating the module. Only JSON and a packed number cross the boundary.
    const bind = keep(take(vm.evalCode(`(() => {
      const { round, min, max, imul } = globalThis.Math;
      const Math = { round, min, max, imul }, Number = { isFinite: globalThis.Number.isFinite };
      const parse = JSON.parse, pack = (${packAction}), random = (${randomFrom})(${seed >>> 0});
      const memory = Object.create(null), proto = Object.getPrototypeOf, asyncProto = proto(async () => {});
      const isArray = Array.isArray;
      globalThis.Math.random = random;
      // QuickJS can represent a huge sparse Array without charging for its elements until a later fill.
      const check = args => {
        if (args.length === 1 && typeof args[0] === 'number' && args[0] > ${HEAP / 8})
          throw new RangeError('Array length exceeds the 16 MiB memory limit');
      };
      globalThis.Array = new Proxy(Array, {
        apply(target, self, args) { check(args); return Reflect.apply(target, self, args); },
        construct(target, args, ctor) { check(args); return Reflect.construct(target, args, ctor); },
      });
      return decide => {
        if (typeof decide !== 'function') throw new TypeError('Expected a default export of a synchronous decide function');
        if (proto(decide) === asyncProto) throw new TypeError('Async decide is not supported');
        return input => {
          const action = decide(parse(input), memory, random);
          if (!action || typeof action !== 'object' || isArray(action) || typeof action.then === 'function')
            throw new TypeError('decide must synchronously return an action object (no Promise or thenable)');
          return pack(action);
        };
      };
    })()`)));
    const module = keep(take(enter(() => vm.evalCode(source, 'strategy.mjs', { type: 'module' }))));
    const decide = keep(vm.getProp(module, 'default'));
    const call = keep(take(enter(() => vm.callFunction(bind, vm.undefined, decide))));
    return { dispose, packed(view) {
      const input = vm.newString(JSON.stringify(view));
      try {
        budget = DECISION_MS;
        deadline = performance.now() + budget;
        interrupted = false;
        const value = take(enter(() => vm.callFunction(call, vm.undefined, input)));
        try { return vm.getNumber(value); } finally { value.dispose(); }
      } finally { if (!trapped) input.dispose(); }
    } };
  } catch (error) { dispose(); throw error; }
}
