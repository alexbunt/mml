import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { jsonError, parseIdempotentBody, uuidSchema } from '#lib/server/api.ts';
import { accessibleEntry } from '#lib/server/catalog-visibility.ts';
import { db } from '#lib/server/db.ts';
import { trackingMutations } from '#lib/server/movie-schema.ts';
import { lockTrackingOwner, readNotes, updateNotes } from '#lib/server/notes.ts';

const inputSchema = z.strictObject({
  entryId: uuidSchema,
  notes: z.string().max(20000),
  version: z.int32().nonnegative()
});

export const GET: RequestHandler = async ({ url, locals }) => {
  const entryId = uuidSchema.safeParse(url.searchParams.get('entryId'));
  if (!entryId.success) return jsonError('Invalid entry ID.', 400);
  return db.transaction(async (tx) => {
    if (!(await accessibleEntry(tx, entryId.data))) return jsonError('Entry not found.', 404);
    return Response.json(await readNotes(tx, locals.user!.id, entryId.data));
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const parsed = await parseIdempotentBody(request, inputSchema);
  if (!parsed.ok) return parsed.response;
  const userId = locals.user!.id;
  const { key, data, payload } = parsed;
  const { entryId, notes, version } = data;
  return db.transaction(async (tx) => {
    const entry = await accessibleEntry(tx, entryId);
    await lockTrackingOwner(tx, userId);
    if (!entry) return jsonError('Entry not found.', 404);
    const [previous] = await tx
      .select()
      .from(trackingMutations)
      .where(and(eq(trackingMutations.userId, userId), eq(trackingMutations.id, key)));
    if (previous) {
      if (previous.kind !== 'notes' || previous.payload !== payload)
        return jsonError('Mutation ID already used for a different operation.', 409);
      return Response.json(await readNotes(tx, userId, entryId));
    }
    const current = await readNotes(tx, userId, entryId);
    if (current.version !== version) return Response.json(current, { status: 409 });
    const saved = await updateNotes(tx, userId, entryId, notes, version);
    await tx
      .insert(trackingMutations)
      .values({ userId, id: key, kind: 'notes', payload, entryIds: [entryId] });
    return Response.json(saved);
  });
};
