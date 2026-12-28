import type { FetchHandlerResult } from './fetch-queue';
import type { TmdbFetchResult } from './tmdb';

type TmdbFailureKind = Extract<TmdbFetchResult<unknown>, { ok: false }>['kind'];

export function fetchFailure(result: {
  kind?: TmdbFailureKind | 'conflict' | 'stale';
  message: string;
  retryAfterMs?: number;
}): FetchHandlerResult {
  if (result.kind === 'unconfigured') return { kind: 'unconfigured', message: result.message };
  if (result.kind === 'rate_limited')
    return { kind: 'rate_limited', message: result.message, retryAfterMs: result.retryAfterMs };
  if (result.kind === 'not_found' || result.kind === 'conflict')
    return { kind: 'permanent', message: result.message };
  return { kind: 'retryable', message: result.message };
}
