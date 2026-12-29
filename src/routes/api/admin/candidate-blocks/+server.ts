import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { catalogTitle, catalogYear, providerReferenceSchema } from '#lib/catalog.ts';
import { withAdministrator } from '#lib/server/admin.ts';
import { jsonError } from '#lib/server/api.ts';
import { candidateBlocks, catalogBlockEvents } from '#lib/server/candidate-blocks-schema.ts';
import { normalizeCandidateTitle } from '#lib/server/candidate-blocks.ts';
import { lockCatalogRemoval } from '#lib/server/db.ts';
import { catalogReferences } from '#lib/server/movie-schema.ts';

const createSchema = providerReferenceSchema.extend({ title: catalogTitle, year: catalogYear });
const updateSchema = providerReferenceSchema.extend({ allowManual: z.boolean() });
const identity = (ref: z.infer<typeof providerReferenceSchema>) =>
  and(
    eq(candidateBlocks.provider, ref.provider),
    eq(candidateBlocks.mediaType, ref.mediaType),
    eq(candidateBlocks.externalId, ref.externalId)
  );
const columns = {
  provider: candidateBlocks.provider,
  mediaType: candidateBlocks.mediaType,
  externalId: candidateBlocks.externalId,
  title: candidateBlocks.title,
  year: candidateBlocks.year,
  allowManual: candidateBlocks.allowManual
};

async function body(request: Request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export const GET: RequestHandler = ({ locals }) =>
  withAdministrator(locals.user!.id, async (tx) =>
    Response.json(await tx.select(columns).from(candidateBlocks).orderBy(candidateBlocks.title))
  );

export const POST: RequestHandler = async ({ request, locals }) => {
  const parsed = createSchema.safeParse(await body(request));
  if (!parsed.success) return jsonError('Invalid candidate.', 400);
  return withAdministrator(locals.user!.id, async (tx) => {
    await lockCatalogRemoval(tx, true);
    const [existing] = await tx
      .select({ id: catalogReferences.catalogId })
      .from(catalogReferences)
      .where(
        and(
          eq(catalogReferences.provider, parsed.data.provider),
          eq(catalogReferences.mediaType, parsed.data.mediaType),
          eq(catalogReferences.externalId, parsed.data.externalId)
        )
      );
    if (existing)
      return jsonError(
        'This result is already in the Catalog. Block it in Catalog management.',
        409
      );
    const inserted = await tx
      .insert(candidateBlocks)
      .values({ ...parsed.data, normalizedTitle: normalizeCandidateTitle(parsed.data.title) })
      .onConflictDoNothing()
      .returning({ provider: candidateBlocks.provider });
    if (inserted.length)
      await tx.insert(catalogBlockEvents).values({
        provider: parsed.data.provider,
        mediaType: parsed.data.mediaType,
        externalId: parsed.data.externalId
      });
    const [block] = await tx.select(columns).from(candidateBlocks).where(identity(parsed.data));
    return Response.json(block);
  });
};

export const PATCH: RequestHandler = async ({ request, locals }) => {
  const parsed = updateSchema.safeParse(await body(request));
  if (!parsed.success) return jsonError('Invalid candidate.', 400);
  return withAdministrator(locals.user!.id, async (tx) => {
    await lockCatalogRemoval(tx, true);
    const [block] = await tx
      .update(candidateBlocks)
      .set({ allowManual: parsed.data.allowManual })
      .where(identity(parsed.data))
      .returning(columns);
    return block ? Response.json(block) : jsonError('Block not found.', 404);
  });
};

export const DELETE: RequestHandler = async ({ request, locals }) => {
  const parsed = providerReferenceSchema.safeParse(await body(request));
  if (!parsed.success) return jsonError('Invalid candidate.', 400);
  return withAdministrator(locals.user!.id, async (tx) => {
    await lockCatalogRemoval(tx, true);
    await tx.delete(candidateBlocks).where(identity(parsed.data));
    return Response.json({ ok: true });
  });
};
