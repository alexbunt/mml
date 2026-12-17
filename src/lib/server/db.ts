import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as auth from './auth-schema';
import * as media from './movie-schema';

// With no URL, postgres.js uses the shell's PGHOST Unix socket and PGDATABASE.
const options = { idle_timeout: 20 };
export const client = process.env.DATABASE_URL
  ? postgres(process.env.DATABASE_URL, options)
  : postgres(options);
export const db = drizzle(client, { schema: { ...auth, ...media } });
