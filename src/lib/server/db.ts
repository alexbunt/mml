import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as auth from './auth-schema';
import * as customFields from './custom-fields-schema';
import * as media from './movie-schema';

// With no URL, postgres.js uses the shell's PGHOST Unix socket and PGDATABASE.
const options = { idle_timeout: 20 };
export const client = process.env.DATABASE_URL
  ? postgres(process.env.DATABASE_URL, options)
  : postgres(options);
export const db = drizzle(client, { schema: { ...auth, ...media, ...customFields } });

export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbExecutor = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

export async function lockCatalogRemoval(tx: Pick<DbExecutor, 'execute'>, exclusive = false) {
  if (exclusive)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('catalog:removal', 0))`);
  else
    await tx.execute(
      sql`select pg_advisory_xact_lock_shared(hashtextextended('catalog:removal', 0))`
    );
}

export async function lockAdvisory(tx: Pick<DbExecutor, 'execute'>, key: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}
