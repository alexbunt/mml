import { createHash } from 'node:crypto';
import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '#lib/server/db.ts';
import { catalog, trackingMutations } from '#lib/server/movie-schema.ts';
import { lockNotesOwner, readNotes, updateNotes } from '#lib/server/notes.ts';

const uuid = z.uuid().toLowerCase();
const inputSchema = z.strictObject({
  entryId: uuid,
  notes: z.string().max(20000),
  version: z.int32().nonnegative()
});
const error = (message: string, status: number) => Response.json({ message }, { status });

export const GET: RequestHandler = async ({ url, locals }) => {
  const entryId = uuid.safeParse(url.searchParams.get('entryId'));
  if (!entryId.success) return error('Invalid entry ID.', 400);
  return db.transaction(async (tx) => {
    const [entry] = await tx
      .select({ id: catalog.id })
      .from(catalog)
      .where(and(eq(catalog.id, entryId.data), eq(catalog.blocked, false)))
      .for('share');
    if (!entry) return error('Entry not found.', 404);
    return Response.json(await readNotes(tx, locals.user!.id, entryId.data));
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const key = uuid.safeParse(request.headers.get('Idempotency-Key'));
  if (!key.success) return error('Invalid mutation ID.', 400);
  const input = inputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return error(input.error.issues[0].message, 400);
  const userId = locals.user!.id;
  const { entryId, notes, version } = input.data;
  const payload = createHash('sha256').update(JSON.stringify(input.data)).digest('hex');
  return db.transaction(async (tx) => {
    await lockNotesOwner(tx, userId);
    const [entry] = await tx
      .select({ id: catalog.id })
      .from(catalog)
      .where(and(eq(catalog.id, entryId), eq(catalog.blocked, false)))
      .for('share');
    if (!entry) return error('Entry not found.', 404);
    const [previous] = await tx
      .select()
      .from(trackingMutations)
      .where(and(eq(trackingMutations.userId, userId), eq(trackingMutations.id, key.data)));
    if (previous) {
      if (previous.kind !== 'notes' || previous.payload !== payload)
        return error('Mutation ID already used for a different operation.', 409);
      return Response.json(await readNotes(tx, userId, entryId));
    }
    const current = await readNotes(tx, userId, entryId);
    if (current.version !== version) return Response.json(current, { status: 409 });
    const saved = await updateNotes(tx, userId, entryId, notes, version);
    await tx
      .insert(trackingMutations)
      .values({ userId, id: key.data, kind: 'notes', payload, entryIds: [entryId] });
    return Response.json(saved);
  });
};
