import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  resolve: {
    alias: [
      { find: '@ricochet/engine/sdk', replacement: source('./packages/engine/src/sdk.ts') },
      { find: '@ricochet/engine', replacement: source('./packages/engine/src/index.ts') },
      { find: '@ricochet/shared', replacement: source('./packages/shared/src/index.ts') },
    ],
  },
  test: { include: ['packages/*/test/**/*.test.ts'] },
});
