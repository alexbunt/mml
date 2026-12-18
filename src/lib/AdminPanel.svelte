<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    ArrowUp,
    LoaderCircle,
    Pause,
    Play,
    RefreshCw,
    RotateCcw,
    Trash2
  } from '@lucide/svelte';
  import { z } from 'zod';
  import type { Library } from './library.svelte';

  const countsSchema = z.strictObject({
    queued: z.int().nonnegative(),
    running: z.int().nonnegative(),
    failed: z.int().nonnegative()
  });

  const providerSchema = z.strictObject({
    provider: z.string(),
    paused: z.boolean(),
    cooldownUntil: z.string().nullable(),
    lastError: z.string().nullable(),
    counts: countsSchema,
    limiter: z.strictObject({
      provider: z.string(),
      activeInteractive: z.int().nonnegative(),
      activeBackground: z.int().nonnegative(),
      waitingInteractive: z.int().nonnegative(),
      waitingBackground: z.int().nonnegative(),
      cooldownUntil: z.string().nullable(),
      policy: z.strictObject({
        maxConcurrent: z.int().positive(),
        backgroundConcurrent: z.int().positive(),
        requestsPerSecond: z.number().positive(),
        burst: z.number().positive(),
        interactiveReserveTokens: z.number().nonnegative(),
        minBackgroundIntervalMs: z.number().nonnegative()
      })
    })
  });

  const jobSchema = z.strictObject({
    id: z.string(),
    dedupeKey: z.string(),
    provider: z.string(),
    endpoint: z.string(),
    kind: z.string(),
    label: z.string(),
    priority: z.int(),
    status: z.enum(['queued', 'running', 'failed']),
    attempts: z.int().nonnegative(),
    maxAttempts: z.int().positive(),
    nextAttemptAt: z.string(),
    leasedUntil: z.string().nullable(),
    lastError: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string()
  });

  const queueSnapshotSchema = z.strictObject({
    counts: countsSchema,
    providers: z.array(providerSchema),
    jobs: z.array(jobSchema)
  });

  type QueueSnapshot = z.infer<typeof queueSnapshotSchema>;
  type AdminSubPage = 'queue' | 'users';
  type StatusFilter = '' | 'queued' | 'running' | 'failed';

  let {
    library,
    onRevoked
  }: {
    library: Pick<Library, 'request' | 'offline'>;
    onRevoked?: () => void;
  } = $props();

  let subPage = $state<AdminSubPage>('queue');
  let snapshot = $state.raw<QueueSnapshot | null>(null);
  let statusFilter = $state<StatusFilter>('');
  let providerFilter = $state('');
  let loading = $state(false);
  let pendingAction = $state<string | null>(null);
  let error = $state('');
  let revoked = $state(false);
  let generation = 0;

  let busy = $derived(loading || pendingAction !== null);

  function priorityLabel(priority: number): string {
    if (priority >= 100) return 'Interactive';
    if (priority >= 50) return 'Import';
    return 'Refresh';
  }

  function formatTime(iso: string | null): string {
    if (!iso) return '—';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  async function loadQueue() {
    if (revoked) return;
    if (library.offline) {
      error = 'Queue management requires a connection.';
      return;
    }
    const current = ++generation;
    loading = true;
    error = '';
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (providerFilter) params.set('provider', providerFilter);
      const query = params.toString();
      const response = await library.request(`admin/queue${query ? `?${query}` : ''}`);
      if (current !== generation) return;
      if (!response.ok) {
        if (response.status === 403) {
          revoked = true;
          snapshot = null;
          error = 'You no longer have administrator access.';
          onRevoked?.();
          return;
        }
        error = 'Could not load fetch queue.';
        return;
      }
      snapshot = queueSnapshotSchema.parse(await response.json());
    } catch {
      if (current !== generation) return;
      error = 'Could not load fetch queue.';
    } finally {
      if (current === generation) loading = false;
    }
  }

  async function runAction(key: string, body: Record<string, unknown>) {
    if (busy || revoked) return;
    if (library.offline) {
      error = 'Queue management requires a connection.';
      return;
    }
    const current = ++generation;
    pendingAction = key;
    error = '';
    try {
      const response = await library.request('admin/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (current !== generation) return;
      if (!response.ok) {
        if (response.status === 403) {
          revoked = true;
          snapshot = null;
          error = 'You no longer have administrator access.';
          onRevoked?.();
          return;
        }
        const data = (await response.json().catch(() => null)) as { message?: string } | null;
        error = data?.message ?? 'Could not update fetch queue.';
        return;
      }
      if (statusFilter || providerFilter) {
        pendingAction = null;
        await loadQueue();
        return;
      }
      snapshot = queueSnapshotSchema.parse(await response.json());
    } catch {
      if (current !== generation) return;
      error = 'Could not update fetch queue.';
    } finally {
      if (current === generation) pendingAction = null;
    }
  }

  $effect(() => {
    if (subPage === 'queue') {
      // Track filters so changing them reloads automatically.
      void statusFilter;
      void providerFilter;
      void loadQueue();
    }
  });

  onDestroy(() => {
    generation++;
  });
</script>

<section class="admin-panel" aria-label="Admin panel">
  <div class="subtabs mb-6" role="tablist" aria-label="Admin sections">
    <button
      type="button"
      role="tab"
      class={{ active: subPage === 'queue' }}
      aria-selected={subPage === 'queue'}
      onclick={() => (subPage = 'queue')}
    >
      Queue
    </button>
    <button
      type="button"
      role="tab"
      class={{ active: subPage === 'users' }}
      aria-selected={subPage === 'users'}
      onclick={() => (subPage = 'users')}
    >
      Manage users
    </button>
  </div>

  {#if subPage === 'users'}
    <section class="panel-card">
      <h2>Manage users</h2>
      <p class="mt-2">
        User management is not included in this release. Administrator roles can still be managed
        from Account settings.
      </p>
    </section>
  {:else}
    {#if error}
      <p role="alert" class="mb-4">{error}</p>
    {/if}

    {#if snapshot}
      <div class="summary-grid mb-6">
        <div class="stat-card">
          <small>Queued</small>
          <strong>{snapshot.counts.queued}</strong>
        </div>
        <div class="stat-card">
          <small>Running</small>
          <strong>{snapshot.counts.running}</strong>
        </div>
        <div class="stat-card">
          <small>Failed</small>
          <strong>{snapshot.counts.failed}</strong>
        </div>
      </div>

      <section class="mb-6" aria-label="Upstream providers">
        <div class="between mb-3">
          <h2>Upstream providers</h2>
          <button
            type="button"
            class="secondary"
            disabled={busy}
            aria-busy={loading}
            onclick={() => void loadQueue()}
          >
            <RefreshCw class={loading ? 'motion-safe:animate-spin' : ''} size={15} />Refresh
          </button>
        </div>
        <div class="provider-grid">
          {#each snapshot.providers as prov (prov.provider)}
            {@const toggling = pendingAction === `provider:${prov.provider}`}
            <div class="panel-card">
              <div class="between mb-2">
                <div class="line">
                  <strong class="uppercase">{prov.provider}</strong>
                  {#if prov.paused}
                    <span class="pill warn">Paused</span>
                  {:else if prov.cooldownUntil}
                    <span class="pill warn">Cooldown until {formatTime(prov.cooldownUntil)}</span>
                  {:else}
                    <span class="pill ok">Active</span>
                  {/if}
                </div>
                <button
                  type="button"
                  class="secondary"
                  disabled={busy}
                  aria-busy={toggling}
                  onclick={() =>
                    void runAction(`provider:${prov.provider}`, {
                      action: prov.paused ? 'resume_provider' : 'pause_provider',
                      provider: prov.provider
                    })}
                >
                  {#if toggling}
                    <LoaderCircle class="motion-safe:animate-spin" size={14} />
                  {:else if prov.paused}
                    <Play size={14} />Resume
                  {:else}
                    <Pause size={14} />Pause
                  {/if}
                </button>
              </div>
              <p class="text-sm">
                {prov.counts.queued} queued · {prov.counts.running} running · {prov.counts.failed}
                failed
              </p>
              <p class="text-sm">
                Limit: {prov.limiter.policy.requestsPerSecond} req/s ({prov.limiter.policy
                  .interactiveReserveTokens} reserved for interactive) · max
                {prov.limiter.policy.maxConcurrent} concurrent ({prov.limiter.activeInteractive}
                interactive, {prov.limiter.activeBackground}/{prov.limiter.policy
                  .backgroundConcurrent} background active;
                {prov.limiter.waitingInteractive + prov.limiter.waitingBackground} waiting)
              </p>
              {#if prov.lastError}
                <p class="text-sm error-text mt-2">{prov.lastError}</p>
              {/if}
            </div>
          {/each}
        </div>
      </section>

      <section aria-label="Fetch jobs">
        <div class="toolbar mb-4">
          <h2 class="mr-auto">Jobs</h2>
          <select aria-label="Filter jobs by status" bind:value={statusFilter} disabled={busy}>
            <option value="">All statuses</option>
            <option value="queued">Queued</option>
            <option value="running">Running</option>
            <option value="failed">Failed</option>
          </select>
          <select aria-label="Filter jobs by provider" bind:value={providerFilter} disabled={busy}>
            <option value="">All providers</option>
            {#each snapshot.providers as prov (prov.provider)}
              <option value={prov.provider}>{prov.provider}</option>
            {/each}
          </select>
          {#if snapshot.counts.failed > 0}
            <button
              type="button"
              class="secondary"
              disabled={busy}
              onclick={() =>
                void runAction('retry_failed', {
                  action: 'retry_failed',
                  ...(providerFilter ? { provider: providerFilter } : {})
                })}
            >
              <RotateCcw size={14} />Retry failed
            </button>
            <button
              type="button"
              class="secondary"
              disabled={busy}
              onclick={() =>
                void runAction('clear_failed', {
                  action: 'clear_failed',
                  ...(providerFilter ? { provider: providerFilter } : {})
                })}
            >
              <Trash2 size={14} />Clear failed
            </button>
          {/if}
        </div>

        {#if snapshot.jobs.length === 0}
          <p>No jobs in the queue.</p>
        {:else}
          <div class="job-list">
            {#each snapshot.jobs as job (job.id)}
              <div class="job-row">
                <div class="min-w-0 grow">
                  <div class="line flex-wrap">
                    <strong class="truncate">{job.label || job.dedupeKey}</strong>
                    <span class="pill">{job.provider}:{job.endpoint}</span>
                    <span class="pill">{priorityLabel(job.priority)}</span>
                    <span
                      class={[
                        'pill',
                        { ok: job.status === 'running', err: job.status === 'failed' }
                      ]}
                    >
                      {job.status}
                    </span>
                  </div>
                  <p class="text-sm mt-1">
                    {job.kind} · Attempts {job.attempts}/{job.maxAttempts} · Next
                    {formatTime(job.nextAttemptAt)}
                    {#if job.leasedUntil}· Lease until {formatTime(job.leasedUntil)}{/if}
                  </p>
                  {#if job.lastError}
                    <p class="text-sm error-text mt-1">{job.lastError}</p>
                  {/if}
                </div>
                <div class="line shrink-0">
                  {#if job.status === 'queued' && job.priority < 100}
                    <button
                      type="button"
                      class="icon"
                      aria-label={`Prioritize ${job.label || job.dedupeKey}`}
                      title="Prioritize"
                      disabled={busy}
                      onclick={() =>
                        void runAction(`bump:${job.id}`, {
                          action: 'bump_priority',
                          id: job.id
                        })}
                    >
                      <ArrowUp size={16} />
                    </button>
                  {/if}
                  {#if job.status === 'failed'}
                    <button
                      type="button"
                      class="icon"
                      aria-label={`Retry ${job.label || job.dedupeKey}`}
                      title="Retry"
                      disabled={busy}
                      onclick={() =>
                        void runAction(`retry:${job.id}`, {
                          action: 'retry_job',
                          id: job.id
                        })}
                    >
                      <RotateCcw size={16} />
                    </button>
                  {/if}
                  {#if job.status !== 'running'}
                    <button
                      type="button"
                      class="icon danger"
                      aria-label={`Cancel ${job.label || job.dedupeKey}`}
                      title="Cancel"
                      disabled={busy}
                      onclick={() =>
                        void runAction(`cancel:${job.id}`, {
                          action: 'cancel_job',
                          id: job.id
                        })}
                    >
                      <Trash2 size={16} />
                    </button>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </section>
    {:else if loading}
      <p class="line" role="status">
        <LoaderCircle class="motion-safe:animate-spin" size={18} />Loading fetch queue…
      </p>
    {/if}
  {/if}
</section>

<style>
  .subtabs {
    display: inline-flex;
    gap: 4px;
    padding: 4px;
    border-radius: 10px;
    background: var(--panel);
    border: 1px solid var(--line);
  }
  .subtabs button {
    padding: 8px 14px;
    color: var(--muted);
  }
  .subtabs button.active {
    color: var(--accent);
    background: #b4befe16;
  }
  .summary-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 12px;
  }
  .stat-card,
  .panel-card {
    padding: 16px;
    border-radius: 12px;
    background: var(--panel);
    border: 1px solid var(--line);
  }
  .stat-card {
    display: grid;
    gap: 4px;
  }
  .stat-card strong {
    font-size: 24px;
  }
  .provider-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: 12px;
  }
  .toolbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
  .toolbar select {
    width: auto;
  }
  .job-list {
    display: grid;
    gap: 10px;
  }
  .job-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 14px 16px;
    border-radius: 12px;
    background: var(--panel);
    border: 1px solid var(--line);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 12px;
    background: var(--surface);
    color: var(--muted);
  }
  .pill.ok {
    color: #a6e3a1;
  }
  .pill.warn {
    color: #f9e2af;
  }
  .pill.err {
    color: var(--red);
  }
  .error-text {
    color: var(--red);
  }
</style>
