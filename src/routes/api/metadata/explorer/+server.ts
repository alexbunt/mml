import type { RequestHandler } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { unblockedCatalogCondition } from '#lib/server/catalog-visibility.ts';
import { db } from '#lib/server/db.ts';
import type { SharedMetadataByEntry } from '#lib/library.svelte.ts';

export const GET: RequestHandler = async () => {
  const rows = await db.execute<{
    entryId: string;
    type: 'company' | 'person' | 'franchise';
    name: string;
  }>(sql`
    select distinct mr.entry_id as "entryId", mi.type,
      coalesce(mi.override_name, canonical.name) as name
    from metadata_relationships mr
    join catalog on catalog.id = mr.entry_id
    join metadata_sources ms on ms.id = mr.source_id
    join metadata_identities mi on mi.id = ms.identity_id
    join lateral (
      select name from metadata_sources
      where identity_id = mi.id
      order by linked_at, id
      limit 1
    ) canonical on true
    where mi.type in ('company', 'person', 'franchise') and ${unblockedCatalogCondition}
    order by "entryId", mi.type, name
  `);
  const result: SharedMetadataByEntry = {};
  for (const row of rows) {
    const entry = (result[row.entryId] ??= { companies: [], people: [], franchises: [] });
    const values =
      row.type === 'company'
        ? entry.companies
        : row.type === 'person'
          ? entry.people
          : entry.franchises;
    values.push(row.name);
  }
  return Response.json(result);
};
