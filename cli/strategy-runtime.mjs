import { getQuickJS } from 'quickjs-emscripten';
import { parse } from 'acorn';
import { simple } from 'acorn-walk';
import { randomFrom } from '../engine/maze.mjs';
import { packAction } from '../engine/game.mjs';

export function checkSingleFile(source) {
  const tree = parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
  function rejectImport() { throw new Error('策略必须是自包含的单文件，请先打包所有依赖'); }
  simple(tree, {
    ImportDeclaration: rejectImport, ImportExpression: rejectImport, ExportAllDeclaration: rejectImport,
    ExportNamedDeclaration(node) { if (node.source) rejectImport(); },
  });
}

export async function hostedBot(source, name, seed) {
  const wasm = await getQuickJS();
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(384 * 1024);
  let deadline = performance.now() + 100;
  runtime.setInterruptHandler(() => performance.now() > deadline);
  const vm = runtime.newContext();
  const retained = [];
  function take(result) {
    if (result.error) {
      result.error.dispose();
      throw new Error(name + ' 策略执行失败或超出运行预算');
    }
    return result.value;
  }
  function keep(handle) { retained.push(handle); return handle; }
  function dispose() {
    while (retained.length) retained.pop().dispose();
    vm.dispose();
    runtime.dispose();
  }
  try {
    // Only JSON input and a packed numeric action cross the WebAssembly boundary.
    const adapter = keep(take(vm.evalCode(`((decide) => {
      const memory = Object.create(null), random = (${randomFrom})(${seed >>> 0});
      const parse = JSON.parse, pack = (${packAction});
      return (input) => {
        const action = decide(parse(input), memory, random);
        if (!action || typeof action !== 'object' || typeof action.then === 'function') throw new Error('invalid action');
        return pack(action);
      };
    })`)));
    const module = keep(take(vm.evalCode(source, 'strategy.mjs', { type: 'module' })));
    const decide = keep(vm.getProp(module, 'default'));
    if (vm.typeof(decide) !== 'function') throw new Error('请默认导出同步 decide 函数');
    const call = keep(take(vm.callFunction(adapter, vm.undefined, decide)));
    return { name, dispose, packed(view) {
      const input = vm.newString(JSON.stringify(view));
      try {
        deadline = performance.now() + 25;
        const value = take(vm.callFunction(call, vm.undefined, input));
        try { return vm.getNumber(value); } finally { value.dispose(); }
      } finally { input.dispose(); }
    } };
  } catch (error) { dispose(); throw error; }
}
