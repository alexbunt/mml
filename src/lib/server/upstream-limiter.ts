export type RequestLane = 'interactive' | 'background';

export type EndpointBucketPolicy = {
  requestsPerSecond: number;
  burst: number;
  maxConcurrent?: number;
};

export type ProviderRatePolicy = {
  maxConcurrent: number;
  backgroundConcurrent: number;
  requestsPerSecond: number;
  burst: number;
  interactiveReserveTokens: number;
  minBackgroundIntervalMs: number;
  endpoints?: Record<string, EndpointBucketPolicy>;
};

export type ProviderLimiterSnapshot = {
  provider: string;
  activeInteractive: number;
  activeBackground: number;
  waitingInteractive: number;
  waitingBackground: number;
  cooldownUntil: string | null;
  policy: {
    maxConcurrent: number;
    backgroundConcurrent: number;
    requestsPerSecond: number;
    burst: number;
    interactiveReserveTokens: number;
    minBackgroundIntervalMs: number;
  };
};

type TokenBucket = {
  tokens: number;
  lastRefillMs: number;
  capacity: number;
  refillPerMs: number;
};

type Waiter = {
  lane: RequestLane;
  endpoint: string;
  resolve: (lane: RequestLane) => void;
  reject: (err: unknown) => void;
  cleanup?: () => void;
};

type ProviderState = {
  policy: ProviderRatePolicy;
  bucket: TokenBucket;
  endpointBuckets: Map<string, TokenBucket>;
  endpointActive: Map<string, number>;
  activeInteractive: number;
  activeBackground: number;
  lastBackgroundStartMs: number;
  cooldownUntilMs: number;
  waiters: Waiter[];
  timer?: ReturnType<typeof setTimeout>;
};

const DEFAULT_POLICY: ProviderRatePolicy = {
  maxConcurrent: 4,
  backgroundConcurrent: 1,
  requestsPerSecond: 5,
  burst: 5,
  interactiveReserveTokens: 1,
  minBackgroundIntervalMs: 300
};

export const DEFAULT_PROVIDER_POLICIES: Record<string, ProviderRatePolicy> = {
  tmdb: {
    maxConcurrent: 16,
    backgroundConcurrent: 8,
    requestsPerSecond: 40,
    burst: 40,
    interactiveReserveTokens: 10,
    minBackgroundIntervalMs: 0
  }
};

function makeBucket(requestsPerSecond: number, burst: number, nowMs: number): TokenBucket {
  return {
    tokens: burst,
    lastRefillMs: nowMs,
    capacity: burst,
    refillPerMs: requestsPerSecond / 1000
  };
}

function refillBucket(bucket: TokenBucket, nowMs: number) {
  if (nowMs <= bucket.lastRefillMs) return;
  const elapsed = nowMs - bucket.lastRefillMs;
  bucket.tokens = Math.min(bucket.capacity, bucket.tokens + elapsed * bucket.refillPerMs);
  bucket.lastRefillMs = nowMs;
}

function msUntilTokens(bucket: TokenBucket, required: number, nowMs: number): number {
  refillBucket(bucket, nowMs);
  const target = Math.min(required, bucket.capacity);
  if (bucket.tokens >= target) return 0;
  return Math.ceil((target - bucket.tokens) / bucket.refillPerMs);
}

export class UpstreamLimiter {
  private states = new Map<string, ProviderState>();
  private policies = new Map<string, ProviderRatePolicy>();
  private now: () => number;

  constructor(
    policies: Record<string, ProviderRatePolicy> = DEFAULT_PROVIDER_POLICIES,
    now: () => number = () => Date.now()
  ) {
    this.now = now;
    for (const [provider, policy] of Object.entries(policies)) {
      this.policies.set(provider, policy);
    }
  }

  registerProvider(provider: string, policy: ProviderRatePolicy) {
    this.policies.set(provider, policy);
    const existing = this.states.get(provider);
    if (existing) {
      const nowMs = this.now();
      existing.policy = policy;
      existing.bucket = makeBucket(policy.requestsPerSecond, policy.burst, nowMs);
      existing.endpointBuckets.clear();
      this.pump(provider);
    }
  }

  knownProviders(): string[] {
    return [...new Set([...this.policies.keys(), ...this.states.keys()])].sort();
  }

  getPolicy(provider: string): ProviderRatePolicy {
    return this.policies.get(provider) ?? DEFAULT_POLICY;
  }

  private getState(provider: string): ProviderState {
    let state = this.states.get(provider);
    if (!state) {
      const policy = this.policies.get(provider) ?? DEFAULT_POLICY;
      const nowMs = this.now();
      state = {
        policy,
        bucket: makeBucket(policy.requestsPerSecond, policy.burst, nowMs),
        endpointBuckets: new Map(),
        endpointActive: new Map(),
        activeInteractive: 0,
        activeBackground: 0,
        lastBackgroundStartMs: 0,
        cooldownUntilMs: 0,
        waiters: []
      };
      this.states.set(provider, state);
    }
    return state;
  }

  private endpointBucketFor(state: ProviderState, endpoint: string): TokenBucket | undefined {
    const epPolicy = state.policy.endpoints?.[endpoint];
    if (!epPolicy) return undefined;
    let bucket = state.endpointBuckets.get(endpoint);
    if (!bucket) {
      bucket = makeBucket(epPolicy.requestsPerSecond, epPolicy.burst, this.now());
      state.endpointBuckets.set(endpoint, bucket);
    }
    return bucket;
  }

  setCooldown(provider: string, untilMs: number) {
    const state = this.getState(provider);
    if (untilMs > state.cooldownUntilMs) {
      state.cooldownUntilMs = untilMs;
    }
    this.pump(provider);
  }

  clearCooldown(provider: string) {
    const state = this.states.get(provider);
    if (!state) return;
    state.cooldownUntilMs = 0;
    this.pump(provider);
  }

  getCooldownUntil(provider: string): number {
    const state = this.states.get(provider);
    if (!state) return 0;
    return state.cooldownUntilMs > this.now() ? state.cooldownUntilMs : 0;
  }

  snapshot(provider: string): ProviderLimiterSnapshot {
    const state = this.getState(provider);
    const nowMs = this.now();
    let waitingInteractive = 0;
    let waitingBackground = 0;
    for (const waiter of state.waiters) {
      if (waiter.lane === 'interactive') waitingInteractive++;
      else waitingBackground++;
    }
    return {
      provider,
      activeInteractive: state.activeInteractive,
      activeBackground: state.activeBackground,
      waitingInteractive,
      waitingBackground,
      cooldownUntil:
        state.cooldownUntilMs > nowMs ? new Date(state.cooldownUntilMs).toISOString() : null,
      policy: {
        maxConcurrent: state.policy.maxConcurrent,
        backgroundConcurrent: state.policy.backgroundConcurrent,
        requestsPerSecond: state.policy.requestsPerSecond,
        burst: state.policy.burst,
        interactiveReserveTokens: state.policy.interactiveReserveTokens,
        minBackgroundIntervalMs: state.policy.minBackgroundIntervalMs
      }
    };
  }

  private canStart(
    state: ProviderState,
    lane: RequestLane,
    endpoint: string,
    hasWaitingInteractive: boolean,
    nowMs: number
  ): { ok: true } | { ok: false; waitMs: number | null } {
    if (state.cooldownUntilMs > nowMs) {
      return { ok: false, waitMs: state.cooldownUntilMs - nowMs };
    }
    const totalActive = state.activeInteractive + state.activeBackground;
    if (totalActive >= state.policy.maxConcurrent) {
      return { ok: false, waitMs: null };
    }
    const epPolicy = state.policy.endpoints?.[endpoint];
    if (epPolicy?.maxConcurrent !== undefined) {
      if ((state.endpointActive.get(endpoint) ?? 0) >= epPolicy.maxConcurrent) {
        return { ok: false, waitMs: null };
      }
    }
    if (lane === 'background') {
      if (hasWaitingInteractive) return { ok: false, waitMs: null };
      if (state.activeBackground >= state.policy.backgroundConcurrent) {
        return { ok: false, waitMs: null };
      }
      const sinceBg = nowMs - state.lastBackgroundStartMs;
      if (state.lastBackgroundStartMs > 0 && sinceBg < state.policy.minBackgroundIntervalMs) {
        return { ok: false, waitMs: state.policy.minBackgroundIntervalMs - sinceBg };
      }
    }
    const requiredTokens =
      lane === 'background' ? 1 + Math.max(0, state.policy.interactiveReserveTokens) : 1;
    const providerWait = msUntilTokens(state.bucket, requiredTokens, nowMs);
    if (providerWait > 0) return { ok: false, waitMs: providerWait };
    const epBucket = this.endpointBucketFor(state, endpoint);
    if (epBucket) {
      const epWait = msUntilTokens(epBucket, 1, nowMs);
      if (epWait > 0) return { ok: false, waitMs: epWait };
    }
    return { ok: true };
  }

  private claimSlot(state: ProviderState, lane: RequestLane, endpoint: string, nowMs: number) {
    refillBucket(state.bucket, nowMs);
    state.bucket.tokens = Math.max(0, state.bucket.tokens - 1);
    const epBucket = this.endpointBucketFor(state, endpoint);
    if (epBucket) {
      refillBucket(epBucket, nowMs);
      epBucket.tokens = Math.max(0, epBucket.tokens - 1);
    }
    if (lane === 'interactive') {
      state.activeInteractive++;
    } else {
      state.activeBackground++;
      state.lastBackgroundStartMs = nowMs;
    }
    state.endpointActive.set(endpoint, (state.endpointActive.get(endpoint) ?? 0) + 1);
  }

  private releaseSlot(provider: string, lane: RequestLane, endpoint: string) {
    const state = this.states.get(provider);
    if (!state) return;
    if (lane === 'interactive') state.activeInteractive = Math.max(0, state.activeInteractive - 1);
    else state.activeBackground = Math.max(0, state.activeBackground - 1);
    const nextEp = (state.endpointActive.get(endpoint) ?? 1) - 1;
    if (nextEp <= 0) state.endpointActive.delete(endpoint);
    else state.endpointActive.set(endpoint, nextEp);
    this.pump(provider);
  }

  private pump(provider: string) {
    const state = this.states.get(provider);
    if (!state) return;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = undefined;
    }

    const nowMs = this.now();
    let soonestWait: number | null = null;

    let i = 0;
    while (i < state.waiters.length) {
      const hasWaitingInteractive = state.waiters.some((w) => w.lane === 'interactive');
      const waiter = state.waiters[i];
      const check = this.canStart(
        state,
        waiter.lane,
        waiter.endpoint,
        hasWaitingInteractive,
        nowMs
      );
      if (check.ok) {
        state.waiters.splice(i, 1);
        waiter.cleanup?.();
        this.claimSlot(state, waiter.lane, waiter.endpoint, nowMs);
        waiter.resolve(waiter.lane);
        continue;
      }
      if (check.waitMs !== null) {
        soonestWait = soonestWait === null ? check.waitMs : Math.min(soonestWait, check.waitMs);
      }
      i++;
    }

    if (state.waiters.length > 0 && soonestWait !== null) {
      state.timer = setTimeout(
        () => {
          state.timer = undefined;
          this.pump(provider);
        },
        Math.min(2_147_483_647, Math.max(1, soonestWait))
      );
      state.timer.unref?.();
    }
  }

  async schedule<T>(
    provider: string,
    endpoint: string,
    lane: RequestLane,
    fn: () => Promise<T>,
    options?: { signal?: AbortSignal; promote?: AbortSignal }
  ): Promise<T> {
    const { signal, promote } = options ?? {};
    signal?.throwIfAborted();
    if (promote?.aborted) lane = 'interactive';

    const state = this.getState(provider);
    const nowMs = this.now();
    const hasWaitingInteractive = state.waiters.some((w) => w.lane === 'interactive');
    const hasWaitingAhead =
      lane === 'interactive' ? hasWaitingInteractive : state.waiters.length > 0;
    const immediate = !hasWaitingAhead
      ? this.canStart(state, lane, endpoint, hasWaitingInteractive, nowMs)
      : { ok: false as const, waitMs: null };

    if (immediate.ok) {
      this.claimSlot(state, lane, endpoint, nowMs);
    } else {
      const { promise, resolve, reject } = Promise.withResolvers<RequestLane>();
      const waiter: Waiter = { lane, endpoint, resolve, reject };
      const enqueue = () => {
        const firstBg =
          waiter.lane === 'interactive'
            ? state.waiters.findIndex((w) => w.lane === 'background')
            : -1;
        if (firstBg === -1) state.waiters.push(waiter);
        else state.waiters.splice(firstBg, 0, waiter);
      };
      const onAbort = () => {
        const idx = state.waiters.indexOf(waiter);
        if (idx === -1) return;
        state.waiters.splice(idx, 1);
        waiter.cleanup?.();
        reject(signal?.reason);
        this.pump(provider);
      };
      const onPromote = () => {
        const idx = state.waiters.indexOf(waiter);
        if (idx === -1) return;
        state.waiters.splice(idx, 1);
        waiter.lane = 'interactive';
        enqueue();
        this.pump(provider);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (lane === 'background') promote?.addEventListener('abort', onPromote, { once: true });
      waiter.cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
        promote?.removeEventListener('abort', onPromote);
      };
      enqueue();
      this.pump(provider);
      lane = await promise;
    }

    try {
      signal?.throwIfAborted();
      return await fn();
    } finally {
      this.releaseSlot(provider, lane, endpoint);
    }
  }
}

export const upstreamLimiter = new UpstreamLimiter();
