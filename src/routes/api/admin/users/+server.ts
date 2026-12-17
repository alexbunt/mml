import type { RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { administration, user } from '#lib/server/auth-schema.ts';
import { db } from '#lib/server/db.ts';

const fields = { id: user.id, name: user.name, email: user.email, admin: user.admin };
const roleChange = z.strictObject({ id: z.string().min(1), admin: z.boolean() });
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function withAdministrator(userId: string, action: (tx: Transaction) => Promise<Response>) {
  return db.transaction(
    async (tx) => {
      // Check the live role only after acquiring the lock used by role changes.
      await tx.select({ singleton: administration.singleton }).from(administration).for('update');
      const [actor] = await tx.select({ admin: user.admin }).from(user).where(eq(user.id, userId));
      if (!actor?.admin)
        return Response.json({ message: 'Administrator access required.' }, { status: 403 });
      return action(tx);
    },
    { isolationLevel: 'read committed' }
  );
}

export const GET: RequestHandler = ({ locals }) =>
  withAdministrator(locals.user!.id, async (tx) =>
    Response.json(await tx.select(fields).from(user).orderBy(user.email))
  );

export const PUT: RequestHandler = async ({ locals, request }) => {
  const input = roleChange.safeParse(await request.json().catch(() => null));
  try {
    return await withAdministrator(locals.user!.id, async (tx) => {
      if (!input.success)
        return Response.json({ message: input.error.issues[0].message }, { status: 400 });
      const [updated] = await tx
        .update(user)
        .set({ admin: input.data.admin })
        .where(eq(user.id, input.data.id))
        .returning(fields);
      return updated
        ? Response.json(updated)
        : Response.json({ message: 'Account not found.' }, { status: 404 });
    });
  } catch (e) {
    const error = e as { cause?: { code?: string; constraint_name?: string } };
    if (error.cause?.code !== '23514' || error.cause.constraint_name !== 'mml_last_administrator')
      throw e;
    return Response.json({ message: 'The last administrator cannot be demoted.' }, { status: 409 });
  }
};
