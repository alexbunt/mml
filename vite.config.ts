import adapter from '@sveltejs/adapter-bun';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    tailwindcss(),
    sveltekit({ adapter: adapter({ serverOptions: { idleTimeout: 130 } }) })
  ],
  server: {
    strictPort: true,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.devenv/**', '**/.direnv/**'] },
    watch: { ignored: ['**/.devenv/**'] }
  }
});
