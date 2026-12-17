import solid from '@solidjs/vite-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    allowOnly: false,
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          include: ['tests/**/*.test.ts'],
          exclude: ['tests/web/**/*.test.ts'],
        },
      },
      {
        plugins: [solid()],
        resolve: {
          conditions: ['browser', 'development'],
        },
        ssr: {
          noExternal: ['solid-js', '@solidjs/signals', '@solidjs/web'],
          resolve: {
            conditions: ['browser', 'development'],
          },
        },
        test: {
          name: 'web',
          environment: 'node',
          include: ['tests/web/**/*.test.ts'],
        },
      },
    ],
  },
});
