import type { RequestHandler } from '@sveltejs/kit';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { catalogEntrySchema, type CatalogEntry } from '#lib/catalog.ts';
import { withAdministrator } from '#lib/server/admin.ts';
import { jsonError, uuidSchema } from '#lib/server/api.ts';
import { catalogEntryColumns, lockCatalogClaims } from '#lib/server/catalog.ts';
import { catalog } from '#lib/server/movie-schema.ts';

const correction = z.strictObject({
  title: z.unknown().optional(),
  year: z.unknown().optional(),
  poster: z.unknown().optional(),
  overview: z.unknown().optional(),
  classifications: z.unknown().optional(),
  metadata: z.record(z.string(), z.unknown()).optional()
});

const metadataFields: Record<CatalogEntry['format'], readonly string[]> = {
  movie: ['runtime', 'releaseDate'],
  series: ['seriesStatus', 'airDate'],
  season: ['airDate', 'episodeCount'],
  episode: ['runtime', 'airDate'],
  volume: ['pages'],
  chapter: ['pages'],
  issue: ['pages']
};

function handler(method: 'GET' | 'PATCH' | 'DELETE'): RequestHandler {
  return async ({ locals, params, request }) => {
    const id = uuidSchema.safeParse(params.id);
    const body =
      method === 'PATCH' ? correction.safeParse(await request.json().catch(() => null)) : null;
    return withAdministrator(locals.user!.id, async (tx) => {
      if (!id.success) return jsonError('Entry not found.', 404);
      if (body && !body.success) return jsonError('Invalid correction.', 400);
      await lockCatalogClaims(tx, [id.data], []);
      const [row] = await tx
        .select({ entry: catalogEntryColumns, overrides: catalog.corrections })
        .from(catalog)
        .where(eq(catalog.id, id.data))
        .for('update');
      if (!row) return jsonError('Entry not found.', 404);
      if (method === 'GET') return Response.json({ overrides: row.overrides });
      let overrides: Record<string, unknown> = {};
      if (body?.success) {
        const patch = body.data;
        if (
          Object.keys(patch.metadata ?? {}).some(
            (key) => !metadataFields[row.entry.format].includes(key)
          )
        )
          return jsonError('Invalid correction metadata.', 400);
        overrides = { ...row.overrides, ...patch };
        if (patch.metadata) {
          overrides.metadata = {
            ...(row.overrides.metadata as object | undefined),
            ...patch.metadata
          };
        }
        const parsed = catalogEntrySchema.safeParse({
          ...row.entry,
          ...patch,
          metadata: { ...row.entry.metadata, ...patch.metadata }
        });
        if (!parsed.success) return jsonError('Invalid correction.', 400);
        // Persist normalized values, including trimmed titles and classification names.
        for (const key of Object.keys(patch)) {
          if (key === 'metadata') {
            const metadata = overrides.metadata as Record<string, unknown>;
            for (const field of Object.keys(patch.metadata!))
              metadata[field] = (parsed.data.metadata as Record<string, unknown>)[field];
          } else {
            overrides[key] = (parsed.data as unknown as Record<string, unknown>)[key];
          }
        }
      }
      await tx
        .update(catalog)
        .set({ corrections: overrides, revision: sql`${catalog.revision} + 1` })
        .where(eq(catalog.id, id.data));
      const [entry] = await tx
        .select(catalogEntryColumns)
        .from(catalog)
        .where(eq(catalog.id, id.data));
      return Response.json({ entry, overrides });
    });
  };
}

export const GET = handler('GET');
export const PATCH = handler('PATCH');
export const DELETE = handler('DELETE');
