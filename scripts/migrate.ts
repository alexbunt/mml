import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { db, client } from '../src/lib/server/db';

try {
  await migrate(db, { migrationsFolder: 'drizzle' });
} finally {
  await client.end();
}
