import { building } from '$app/env';
import type { Handle } from '@sveltejs/kit/hooks';
import { auth } from '#lib/server/auth.ts';
import { ensureFetchQueueStarted } from '#lib/server/fetch-queue.ts';
import '#lib/server/tmdb-season-handler.ts';
import '#lib/server/tmdb-refresh-handler.ts';

function withNoStore(response: Response): Response {
  try {
    response.headers.set('cache-control', 'private, no-store');
    return response;
  } catch {
    const headers = new Headers(response.headers);
    headers.set('cache-control', 'private, no-store');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
}

export const handle: Handle = async ({ event, resolve }) => {
  if (!building) ensureFetchQueueStarted();
  const { pathname } = event.url;
  if (pathname.startsWith('/api/auth/')) return withNoStore(await auth.handler(event.request));
  if (!pathname.startsWith('/api/')) return resolve(event);
  const session = await auth.api.getSession({ headers: event.request.headers });
  event.locals.user = session?.user ?? null;
  if (
    pathname !== '/api/session' &&
    (!session || event.request.headers.get('X-MML-User') !== session.user.id)
  ) {
    return Response.json(
      { message: 'Please sign in again.' },
      { status: 401, headers: { 'cache-control': 'private, no-store' } }
    );
  }
  return withNoStore(await resolve(event));
};
