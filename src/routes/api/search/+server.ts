import type { RequestHandler } from '@sveltejs/kit';
import type { CatalogCandidate } from '#lib/catalog.ts';
import { jsonError } from '#lib/server/api.ts';
import { findSearchProviders } from '#lib/server/media-providers.ts';
import '#lib/server/providers.ts';
import { db } from '#lib/server/db.ts';
import { filterBlockedCandidates } from '#lib/server/candidate-blocks.ts';
import { withAdministrator } from '#lib/server/admin.ts';

export const GET: RequestHandler = async ({ url, locals }) => {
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
  const includeBlocked = url.searchParams.get('includeBlocked') === 'true';
  if (includeBlocked) {
    const authorized = await withAdministrator(
      locals.user!.id,
      async () => new Response(null, { status: 204 })
    );
    if (!authorized.ok) return authorized;
  }
  if (providers.length === 1) {
    const candidates = await providers[0].search(q, format);
    return Response.json(
      includeBlocked ? candidates : await filterBlockedCandidates(db, candidates)
    );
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
  return Response.json(includeBlocked ? results : await filterBlockedCandidates(db, results));
};
