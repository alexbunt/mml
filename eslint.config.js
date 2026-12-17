import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import ts from 'typescript-eslint';

export default ts.config(
  {
    ignores: [
      '.devenv/**',
      '.direnv/**',
      '.svelte-kit/**',
      'build/**',
      'drizzle/**',
      'node_modules/**'
    ]
  },
  js.configs.recommended,
  ...ts.configs.recommended,
  ...svelte.configs.recommended,
  prettier,
  ...svelte.configs.prettier,
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node
      }
    },
    rules: {
      // TypeScript handles undefined identifiers (including ambient SvelteKit and Bun types).
      'no-undef': 'off',
      // Ephemeral Date/Map instances inside async IndexedDB transactions are not reactive state.
      'svelte/prefer-svelte-reactivity': 'off'
    }
  },
  {
    files: ['src/service-worker/**/*.ts'],
    languageOptions: {
      globals: {
        ...globals.serviceworker
      }
    }
  },
  {
    files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
    languageOptions: {
      parserOptions: {
        extraFileExtensions: ['.svelte'],
        parser: ts.parser
      }
    }
  }
);
