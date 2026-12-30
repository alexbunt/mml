<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { ArrowUp, LoaderCircle, Pause, Play, RefreshCw, RotateCcw, Trash2 } from '@lucide/svelte';
  import { z } from 'zod';
  import type { Library } from './library.svelte';
  import CandidateManagement from './CandidateManagement.svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import * as Card from './components/ui/card/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import * as Tabs from './components/ui/tabs/index.js';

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
  type AdminSubPage = 'queue' | 'users' | 'candidates';
  type StatusFilter = '' | 'queued' | 'running' | 'failed';

  let {
    library,
    onRevoked
  }: {
    library: Pick<Library, 'request'>;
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

  function isTogglingProvider(provider: string): boolean {
    return pendingAction === `provider:${provider}`;
  }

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
      untrack(() => void loadQueue());
    }
  });

  onDestroy(() => {
    generation++;
  });
</script>

<section aria-label="Admin panel">
  <Tabs.Root bind:value={subPage}>
    <Tabs.List aria-label="Admin sections" class="mb-6">
      <Tabs.Trigger value="queue">Queue</Tabs.Trigger>
      <Tabs.Trigger value="users">Manage users</Tabs.Trigger>
      <Tabs.Trigger value="candidates">Candidates</Tabs.Trigger>
    </Tabs.List>

    <Tabs.Content value="candidates">
      <CandidateManagement {library} />
    </Tabs.Content>

    <Tabs.Content value="users">
      <Card.Root size="sm">
        <Card.Header>
          <Card.Title><h2>Manage users</h2></Card.Title>
          <Card.Description>
            User management is not included in this release. Administrator roles can still be
            managed from Account settings.
          </Card.Description>
        </Card.Header>
      </Card.Root>
    </Tabs.Content>

    <Tabs.Content value="queue">
      {#if error}
        <Alert.Root
          variant="destructive"
          class="mb-4 flex flex-wrap items-center justify-between gap-3"
        >
          <Alert.Description>
            {error}{#if snapshot}
              Data may be stale.{/if}
          </Alert.Description>
          <Button
            variant="link"
            size="sm"
            class="h-auto p-0"
            disabled={busy}
            onclick={() => void loadQueue()}
          >
            Retry
          </Button>
        </Alert.Root>
      {/if}

      {#if snapshot}
        <div class="mb-6 grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-3">
          <Card.Root size="sm" class="py-4">
            <Card.Content class="gap-1">
              <small class="text-xs text-muted-foreground">Queued</small>
              <strong class="text-2xl font-bold tracking-tight">{snapshot.counts.queued}</strong>
            </Card.Content>
          </Card.Root>
          <Card.Root size="sm" class="py-4">
            <Card.Content class="gap-1">
              <small class="text-xs text-muted-foreground">Running</small>
              <strong class="text-2xl font-bold tracking-tight">{snapshot.counts.running}</strong>
            </Card.Content>
          </Card.Root>
          <Card.Root size="sm" class="py-4">
            <Card.Content class="gap-1">
              <small class="text-xs text-muted-foreground">Failed</small>
              <strong class="text-2xl font-bold tracking-tight">{snapshot.counts.failed}</strong>
            </Card.Content>
          </Card.Root>
        </div>

        <section class="mb-6" aria-label="Upstream providers">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2>Upstream providers</h2>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              aria-busy={loading}
              onclick={() => void loadQueue()}
            >
              <RefreshCw class={loading ? 'motion-safe:animate-spin' : ''} size={15} />Refresh
            </Button>
          </div>
          <div class="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-3">
            {#each snapshot.providers as prov (prov.provider)}
              <Card.Root size="sm" class="py-4">
                <Card.Content class="gap-2">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-2">
                      <strong class="uppercase">{prov.provider}</strong>
                      {#if prov.paused}
                        <Badge
                          variant="outline"
                          class="border-amber-400/30 bg-amber-400/10 text-[var(--rating,#f9e2af)]"
                        >
                          Paused
                        </Badge>
                      {:else if prov.cooldownUntil}
                        <Badge
                          variant="outline"
                          class="border-amber-400/30 bg-amber-400/10 text-[var(--rating,#f9e2af)]"
                        >
                          Cooldown until {formatTime(prov.cooldownUntil)}
                        </Badge>
                      {:else}
                        <Badge
                          variant="outline"
                          class="border-emerald-400/30 bg-emerald-400/10 text-[var(--success,#a6e3a1)]"
                        >
                          Active
                        </Badge>
                      {/if}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      aria-busy={isTogglingProvider(prov.provider)}
                      aria-label={isTogglingProvider(prov.provider)
                        ? prov.paused
                          ? 'Resuming provider'
                          : 'Pausing provider'
                        : undefined}
                      onclick={() =>
                        void runAction(`provider:${prov.provider}`, {
                          action: prov.paused ? 'resume_provider' : 'pause_provider',
                          provider: prov.provider
                        })}
                    >
                      {#if isTogglingProvider(prov.provider)}
                        <LoaderCircle class="motion-safe:animate-spin" size={14} />
                      {:else if prov.paused}
                        <Play size={14} />Resume
                      {:else}
                        <Pause size={14} />Pause
                      {/if}
                    </Button>
                  </div>
                  <p class="text-sm">
                    {prov.counts.queued} queued · {prov.counts.running} running · {prov.counts
                      .failed}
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
                    <p class="mt-1 text-sm text-destructive">{prov.lastError}</p>
                  {/if}
                </Card.Content>
              </Card.Root>
            {/each}
          </div>
        </section>

        <section aria-label="Fetch jobs">
          <div class="mb-4 flex flex-wrap items-center gap-2.5">
            <h2 class="mr-auto">Jobs</h2>
            <NativeSelect
              aria-label="Filter jobs by status"
              size="sm"
              class="w-auto"
              bind:value={statusFilter}
              disabled={busy}
            >
              <option value="">All statuses</option>
              <option value="queued">Queued</option>
              <option value="running">Running</option>
              <option value="failed">Failed</option>
            </NativeSelect>
            <NativeSelect
              aria-label="Filter jobs by provider"
              size="sm"
              class="w-auto"
              bind:value={providerFilter}
              disabled={busy}
            >
              <option value="">All providers</option>
              {#each snapshot.providers as prov (prov.provider)}
                <option value={prov.provider}>{prov.provider}</option>
              {/each}
            </NativeSelect>
            {#if snapshot.counts.failed > 0}
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onclick={() =>
                  void runAction('retry_failed', {
                    action: 'retry_failed',
                    ...(providerFilter ? { provider: providerFilter } : {})
                  })}
              >
                <RotateCcw size={14} />Retry failed
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onclick={() =>
                  void runAction('clear_failed', {
                    action: 'clear_failed',
                    ...(providerFilter ? { provider: providerFilter } : {})
                  })}
              >
                <Trash2 size={14} />Clear failed
              </Button>
            {/if}
          </div>

          {#if snapshot.jobs.length === 0}
            <p class="text-sm text-muted-foreground">No jobs in the queue.</p>
          {:else}
            <div class="grid gap-2.5">
              {#each snapshot.jobs as job (job.id)}
                <Card.Root size="sm" class="py-3.5">
                  <Card.Content class="flex-row items-center justify-between gap-3.5">
                    <div class="min-w-0 grow">
                      <div class="flex flex-wrap items-center gap-2">
                        <strong class="truncate">{job.label || job.dedupeKey}</strong>
                        <Badge variant="secondary">{job.provider}:{job.endpoint}</Badge>
                        <Badge variant="secondary">{priorityLabel(job.priority)}</Badge>
                        {#if job.status === 'running'}
                          <Badge
                            variant="outline"
                            class="border-emerald-400/30 bg-emerald-400/10 text-[var(--success,#a6e3a1)]"
                          >
                            {job.status}
                          </Badge>
                        {:else if job.status === 'failed'}
                          <Badge variant="destructive">{job.status}</Badge>
                        {:else}
                          <Badge variant="secondary">{job.status}</Badge>
                        {/if}
                      </div>
                      <p class="mt-1 text-sm">
                        {job.kind} · Attempts {job.attempts}/{job.maxAttempts} · Next
                        {formatTime(job.nextAttemptAt)}
                        {#if job.leasedUntil}· Lease until {formatTime(job.leasedUntil)}{/if}
                      </p>
                      {#if job.lastError}
                        <p class="mt-1 text-sm text-destructive">{job.lastError}</p>
                      {/if}
                    </div>
                    <div class="flex shrink-0 items-center gap-1">
                      {#if job.status === 'queued' && job.priority < 100}
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          class="text-muted-foreground hover:text-foreground"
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
                        </Button>
                      {/if}
                      {#if job.status === 'failed'}
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          class="text-muted-foreground hover:text-foreground"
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
                        </Button>
                      {/if}
                      {#if job.status !== 'running'}
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          class="text-destructive hover:bg-destructive/10 hover:text-destructive"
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
                        </Button>
                      {/if}
                    </div>
                  </Card.Content>
                </Card.Root>
              {/each}
            </div>
          {/if}
        </section>
      {:else if loading}
        <p class="flex items-center gap-2 text-muted-foreground" role="status">
          <LoaderCircle class="motion-safe:animate-spin" size={18} />Loading fetch queue…
        </p>
      {/if}
    </Tabs.Content>
  </Tabs.Root>
</section>
