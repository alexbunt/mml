import type { RequestHandler } from '@sveltejs/kit';
import type { CatalogCandidate } from '#lib/catalog.ts';
import { jsonError } from '#lib/server/api.ts';
import { findSearchProviders } from '#lib/server/media-providers.ts';
import '#lib/server/providers.ts';

export const GET: RequestHandler = async ({ url }) => {
  const q = url.searchParams.get('q')?.trim();
  if (!q || q.length > 200) return jsonError('Enter a title.', 400);
  const format = url.searchParams.get('format')?.trim() || 'all';
  const providerId = url.searchParams.get('provider')?.trim() || undefined;
  const providers = findSearchProviders(format, providerId);
  if (!providers) {
    return jsonError(
      providerId ? 'Unknown or unsupported search provider.' : 'Invalid search format.',
      400
    );
  }
  if (!providers.length) return Response.json([]);
  if (providers.length === 1) {
    return Response.json(await providers[0].search(q, format));
  }
  const settled = await Promise.allSettled(providers.map((p) => p.search(q, format)));
  const results: CatalogCandidate[] = [];
  let firstError: unknown;
  let anySucceeded = false;
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') {
      anySucceeded = true;
      results.push(...outcome.value);
    } else if (firstError === undefined) {
      firstError = outcome.reason;
    }
  }
  if (!anySucceeded && firstError !== undefined) throw firstError;
  return Response.json(results);
};
