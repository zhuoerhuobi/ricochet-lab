import { createHash } from 'node:crypto';
import { parse } from 'acorn';
import { simple } from 'acorn-walk';

export const STRATEGY_MAX_BYTES = 256 * 1024;
export function checkSize(source: string): void {
  if (typeof source !== 'string' || source.length > STRATEGY_MAX_BYTES || Buffer.byteLength(source, 'utf8') > STRATEGY_MAX_BYTES) {
    throw new Error('Strategy must be a UTF-8 string of at most 256 KiB');
  }
}

export function checkSingleFile(source: string): void {
  checkSize(source);
  const tree = parse(source, { sourceType: 'module', ecmaVersion: 'latest' });
  function external(): never { throw new Error('Strategy must be a single file. Bundle imports and re-exports first.'); }
  simple(tree, {
    ImportDeclaration: external, ImportExpression: external, ExportAllDeclaration: external,
    ExportNamedDeclaration(node) { if (node.source) external(); },
  });
}

export function sha256Hex(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}
