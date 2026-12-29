import type { RequestHandler } from '@sveltejs/kit';
import { withAdministrator } from '#lib/server/admin.ts';
import { catalogBaseColumns, hydrateCatalogEntries } from '#lib/server/catalog.ts';
import { catalog } from '#lib/server/movie-schema.ts';

export const GET: RequestHandler = async ({ locals }) =>
  withAdministrator(locals.user!.id, async (tx) => {
    const rows = await tx
      .select({ entry: catalogBaseColumns, blocked: catalog.blocked })
      .from(catalog)
      .orderBy(catalog.id);
    const entries = await hydrateCatalogEntries(
      tx,
      rows.map((row) => row.entry),
      { fullTable: true }
    );
    return Response.json(
      rows.map((row, index) => ({ entry: entries[index], blocked: row.blocked }))
    );
  });
