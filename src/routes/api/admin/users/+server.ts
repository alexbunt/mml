import type { RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { withAdministrator } from '#lib/server/admin.ts';
import { jsonError } from '#lib/server/api.ts';
import { user } from '#lib/server/auth-schema.ts';

const fields = { id: user.id, name: user.name, email: user.email, admin: user.admin };
const roleChange = z.strictObject({ id: z.string().min(1), admin: z.boolean() });

export const GET: RequestHandler = ({ locals }) =>
  withAdministrator(locals.user!.id, async (tx) =>
    Response.json(await tx.select(fields).from(user).orderBy(user.email))
  );

export const PUT: RequestHandler = async ({ locals, request }) => {
  const input = roleChange.safeParse(await request.json().catch(() => null));
  try {
    return await withAdministrator(
      locals.user!.id,
      async (tx) => {
        if (!input.success) return jsonError(input.error.issues[0].message, 400);
        const [updated] = await tx
          .update(user)
          .set({ admin: input.data.admin })
          .where(eq(user.id, input.data.id))
          .returning(fields);
        return updated ? Response.json(updated) : jsonError('Account not found.', 404);
      },
      { exclusive: true }
    );
  } catch (e) {
    const error = e as { cause?: { code?: string; constraint_name?: string } };
    if (error.cause?.code !== '23514' || error.cause.constraint_name !== 'mml_last_administrator')
      throw e;
    return jsonError('The last administrator cannot be demoted.', 409);
  }
};
