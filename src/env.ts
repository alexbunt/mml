import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
  TMDB_TOKEN: { schema: (value) => value?.trim() }
});
