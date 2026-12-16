import solid from '@solidjs/vite-plugin';
import { defineConfig } from 'vite';

const SERVER_ORIGIN = `http://127.0.0.1:${process.env.WB_PORT || '43817'}`;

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
