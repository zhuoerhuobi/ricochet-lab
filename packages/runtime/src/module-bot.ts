import { readFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packAction, randomFrom } from '@ricochet/engine/sdk';
import { sha256Hex } from './source.js';
import type { BotHandle } from './types.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const builtinPaths = new Set([
  ...['easy', 'medium', 'hard', 'ember', 'vector'].map(id => 'bots/' + id + '.mjs'),
  ...['gpt-astra', 'gpt-sol', 'gemini-carbon', 'gemini-neon'].map(id => 'agents/' + id + '.mjs'),
].map(path => resolve(root, path)));

/** Native ESM is privileged. Only the shipped files may enter this path, never an upload. */
export async function loadModuleBot(modulePath: string, name: string, seed: number): Promise<BotHandle> {
  const path = resolve(root, modulePath.startsWith('file:') ? fileURLToPath(modulePath) : modulePath);
  if (!builtinPaths.has(path) || await realpath(path) !== path) throw new Error('Expected a trusted built-in module path');
  const source = await readFile(path);
  const { default: decide } = await import(pathToFileURL(path).href);
  if (typeof decide !== 'function') throw new Error(name + ': expected a default decide function');
  const random = randomFrom(seed);
  let memory: Record<string, unknown> | undefined = Object.create(null);
  return { name, sha256: sha256Hex(source), dispose() { memory = undefined; }, packed(view) {
    if (!memory) throw new Error(name + ': strategy has been disposed');
    const action = decide(view, memory, random);
    if (!action || typeof action !== 'object' || Array.isArray(action) || typeof action.then === 'function') {
      throw new Error(name + ': decide must synchronously return an action object');
    }
    return packAction(action);
  } };
}
