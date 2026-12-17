import { options, auth } from '#lib/server/auth.ts';
import type { RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { user } from '#lib/server/auth-schema.ts';
import { db } from '#lib/server/db.ts';

export const GET: RequestHandler = async ({ locals, request }) => {
  const account = locals.user
    ? (
        await db
          .select({ id: user.id, name: user.name, email: user.email, admin: user.admin })
          .from(user)
          .where(eq(user.id, locals.user.id))
      )[0]
    : null;
  const accounts = account ? await auth.api.listUserAccounts({ headers: request.headers }) : [];
  return Response.json({
    ...options,
    linked: accounts.map((a) => a.providerId),
    user: account ?? null
  });
};
