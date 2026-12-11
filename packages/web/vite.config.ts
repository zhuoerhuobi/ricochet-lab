import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const backend = '127.0.0.1:' + (process.env.PORT || '4173');
const http = { target: 'http://' + backend, changeOrigin: false };
// Zod documents esbuild's annotation with a backtick-quoted example. Rollup
// reads those two prose comments as directives. Leave actual annotations intact.
function zodComments(): Plugin {
  return {
    name: 'zod-documentation-comments',
    apply: 'build',
    transform(code, id) {
      if (/\/zod\/v4\/core\/(util|regexes)\.js$/.test(id)) return code.replaceAll('`@__PURE__`', 'pure');
    },
  };
}
export default defineConfig({
  plugins: [react(), tailwind(), zodComments()],
  worker: { plugins: () => [zodComments()] },
  resolve: { alias: { '@agents': fileURLToPath(new URL('../../agents', import.meta.url)) } },
  server: {
    proxy: {
      '/api': http,
      '/avatars': http,
      '/skills': http,
      '/ws': { target: 'ws://' + backend, ws: true, changeOrigin: false },
    },
  },
});
