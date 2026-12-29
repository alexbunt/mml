import { error } from '@sveltejs/kit';
import type { z } from 'zod';
import type { FetchHandlerResult } from './fetch-queue';
import { upstreamLimiter, type RequestLane } from './upstream-limiter';

export type UpstreamFetchResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      kind: 'unconfigured' | 'not_found' | 'rate_limited' | 'upstream' | 'invalid';
      retryAfterMs?: number;
      message: string;
    };

export type UpstreamFailureKind = Extract<UpstreamFetchResult<unknown>, { ok: false }>['kind'];

export const DEFAULT_INTERACTIVE_TIMEOUT_MS = 8_000;
const DEFAULT_FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_COOLDOWN_MS = 10_000;

export function retryAfterDelay(header: string | null, nowMs: number): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const delay = Number(value) * 1000;
    // Keep the resulting cooldown within JavaScript's Date range.
    return delay <= 8.64e15 - nowMs ? delay : undefined;
  }
  // HTTP dates start with a weekday; the obsolete asctime format omits GMT.
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:[a-z]*,| )/i.test(value)) return undefined;
  const date = Date.parse(value.includes(',') ? value : `${value} GMT`);
  return Number.isNaN(date) ? undefined : Math.max(0, date - nowMs);
}

export async function upstreamFetchJson<T>({
  provider,
  endpoint,
  url,
  schema,
  init,
  lane = 'interactive',
  promote,
  interactiveTimeoutMs = DEFAULT_INTERACTIVE_TIMEOUT_MS,
  fetchTimeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  defaultCooldownMs = DEFAULT_COOLDOWN_MS,
  messages
}: {
  provider: string;
  endpoint: string;
  url: string;
  schema: z.ZodType<T>;
  init?: RequestInit;
  lane?: RequestLane;
  promote?: AbortSignal;
  interactiveTimeoutMs?: number;
  fetchTimeoutMs?: number;
  defaultCooldownMs?: number;
  messages?: {
    unavailable?: string;
    rateLimited?: string;
    notFound?: string;
    invalid?: string;
  };
}): Promise<UpstreamFetchResult<T>> {
  const label = provider.toUpperCase();
  const unavailable = {
    ok: false,
    kind: 'upstream',
    message: messages?.unavailable ?? `${label} is unavailable. Try again later.`
  } as const;
  const signal = lane === 'interactive' ? AbortSignal.timeout(interactiveTimeoutMs) : undefined;

  try {
    return await upstreamLimiter.schedule<UpstreamFetchResult<T>>(
      provider,
      endpoint,
      lane,
      async () => {
        const fetchSignal = signal ?? AbortSignal.timeout(fetchTimeoutMs);
        const response = await fetch(url, { ...init, signal: fetchSignal }).catch(() => null);
        if (!response) return unavailable;
        if (response.status === 429) {
          const nowMs = Date.now();
          const retryAfterMs = retryAfterDelay(response.headers.get('Retry-After'), nowMs);
          upstreamLimiter.setCooldown(provider, nowMs + (retryAfterMs ?? defaultCooldownMs));
          return {
            ok: false,
            kind: 'rate_limited',
            retryAfterMs,
            message: messages?.rateLimited ?? `${label} rate limit exceeded.`
          };
        }
        if (response.status === 404) {
          return {
            ok: false,
            kind: 'not_found',
            message: messages?.notFound ?? `${label} resource not found.`
          };
        }
        if (!response.ok) return unavailable;
        const raw = await response.json().catch(() => null);
        if (fetchSignal.aborted) return unavailable;
        const data = schema.safeParse(raw);
        if (!data.success) {
          return {
            ok: false,
            kind: 'invalid',
            message: messages?.invalid ?? `Unexpected ${label} data.`
          };
        }
        return { ok: true, data: data.data };
      },
      { signal, promote }
    );
  } catch (cause) {
    if (signal?.aborted && cause === signal.reason) return unavailable;
    throw cause;
  }
}

export function unwrapUpstreamResult<T>(result: UpstreamFetchResult<T>): T {
  if (result.ok) return result.data;
  error(result.kind === 'unconfigured' ? 503 : 502, result.message);
}

export function upstreamFailureToHandlerResult(result: {
  kind?: UpstreamFailureKind | 'conflict' | 'stale';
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
