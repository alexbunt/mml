import { error, type RequestHandler } from '@sveltejs/kit';
import { resolveDetailProvider } from '#lib/server/media-providers.ts';
import '#lib/server/providers.ts';

export const GET: RequestHandler = async ({ params, url }) => {
  const format = url?.searchParams.get('format')?.trim() || 'movie';
  const providerId = url?.searchParams.get('provider')?.trim() || undefined;
  const provider = resolveDetailProvider(format, providerId);
  if (!provider?.fetchDetail) {
    error(400, providerId ? 'Unknown or unsupported search provider.' : 'Invalid media format.');
  }
  return Response.json(await provider.fetchDetail(params.id ?? '', format));
};
