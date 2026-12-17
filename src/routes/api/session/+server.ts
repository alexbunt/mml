import { options, auth } from '#lib/server/auth.ts';
import type { RequestHandler } from '@sveltejs/kit';

export const GET: RequestHandler = async ({ locals, request }) => {
  const user = locals.user;
  const accounts = user ? await auth.api.listUserAccounts({ headers: request.headers }) : [];
  return Response.json({
    ...options,
    linked: accounts.map((a) => a.providerId),
    user: user && { id: user.id, name: user.name, email: user.email }
  });
};
