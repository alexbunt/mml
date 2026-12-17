import { svelte } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';
import { defineConfig, type Plugin } from 'vitest/config';

const virtualEnvPrivate: Plugin = {
  name: 'mml-vitest-env-private',
  resolveId(id) {
    if (id === '$app/env/private') return '\0$app/env/private';
  },
  load(id) {
    if (id === '\0$app/env/private')
      return 'export const TMDB_TOKEN = process.env.TMDB_TOKEN ?? "";';
  }
};

export default defineConfig({
  plugins: [virtualEnvPrivate, svelte({ configFile: false }), svelteTesting()],
  resolve: {
    conditions: ['browser']
  },
  test: {
    environment: 'jsdom',
    include: ['test/vitest/**/*.vitest.ts'],
    setupFiles: ['./test/vitest/setup.ts'],
    clearMocks: true,
    restoreMocks: true
  }
});
