import solid from '@solidjs/vite-plugin';
import { defineConfig } from 'vite';
import { localServerUrl, resolvePortConfig } from './src/server/defaults.ts';

const SERVER_ORIGIN = localServerUrl(resolvePortConfig().port);

export default defineConfig({
  root: '.',
  plugins: [solid()],
  build: {
    outDir: 'dist/web',
  },
  server: {
    proxy: {
      '/api': SERVER_ORIGIN,
      '/ws': { target: SERVER_ORIGIN, ws: true },
    },
  },
});
