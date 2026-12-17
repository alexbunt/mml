<script lang="ts">
  import { onMount } from 'svelte';
  import { authClient, loginProvider, type Session } from '#lib/auth-client.ts';
  import Dashboard from '#lib/Dashboard.svelte';
  import { ArrowRight, KeyRound, LoaderCircle } from '@lucide/svelte';
  import './app.css';

  let session = $state<Session>();
  let register = $state(false);
  let sessionCheck = $state<'initial' | 'retry' | null>('initial');
  let pendingAuth = $state<string>();
  let busy = $derived(pendingAuth !== undefined);
  let message = $state('');
  let name = $state('');
  let email = $state('');
  let password = $state('');

  function focusField(input: HTMLInputElement) {
    input.focus();
    if (input.value) input.select();
  }

  function readCachedSession(): Session | null {
    const raw = localStorage.getItem('mml-session');
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.user &&
        typeof parsed.user.id === 'string' &&
        Array.isArray(parsed.providers) &&
        Array.isArray(parsed.linked)
      ) {
        return parsed as Session;
      }
    } catch {
      /* fall through and clear corrupt entry */
    }
    localStorage.removeItem('mml-session');
    return null;
  }

  async function refresh() {
    try {
      const res = await fetch('/api/session', { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error('Cannot reach account service.');
      const current: Session = await res.json();
      if (current.user) localStorage.setItem('mml-session', JSON.stringify(current));
      else localStorage.removeItem('mml-session');
      session = current;
    } catch {
      const cached = readCachedSession();
      if (cached) session = cached;
      else message = 'Connect to the server to sign in.';
    } finally {
      sessionCheck = null;
    }
  }

  function retry() {
    if (sessionCheck) return;
    sessionCheck = 'retry';
    message = '';
    void refresh();
  }

  onMount(() => {
    if (new URLSearchParams(location.search).has('error'))
      message = 'Account connection failed. Try another sign-in method.';
    void refresh();
    const changed = (e: StorageEvent) => {
      if (e.key === 'mml-session') location.reload();
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  });

  async function submit(provider?: string) {
    if (busy) return;
    pendingAuth = provider ?? 'password';
    message = '';
    try {
      if (provider !== undefined) {
        await loginProvider(provider);
        return;
      }
      const result = register
        ? await authClient.signUp.email({ name: name.trim(), email, password })
        : await authClient.signIn.email({ email, password });
      if (result.error) throw new Error(result.error.message || 'Sign-in failed.');
      password = '';
      await refresh();
    } catch (e) {
      message = e instanceof Error ? e.message : 'Sign-in failed.';
    } finally {
      pendingAuth = undefined;
    }
  }
</script>

{#if session?.user}
  {#key session.user.id}
    <Dashboard {session} user={session.user} />
  {/key}
{:else}
  <main class="welcome">
    <div class="landscape">
      <div class="brand"><img src="/mark.svg" width="37" alt="" />mml</div>
      <div class="caption">
        <h1>My Media List</h1>
        <p>Your library, watchlist and viewing history.</p>
      </div>
    </div>
    <section class="access">
      <div class="signin">
        {#if !session}
          {#if sessionCheck === 'initial'}
            <div class="session-status" role="status">
              <LoaderCircle size={18} class="motion-safe:animate-spin" aria-hidden="true" />
              Checking session…
            </div>
          {:else}
            {#if message}<p role="alert">{message}</p>{/if}
            <button
              class="primary"
              aria-busy={sessionCheck === 'retry'}
              disabled={sessionCheck === 'retry'}
              onclick={retry}
            >
              {#if sessionCheck === 'retry'}
                <LoaderCircle size={18} class="motion-safe:animate-spin" aria-hidden="true" />
                Retrying…
              {:else}
                Retry
              {/if}
            </button>
          {/if}
        {:else}
          <h2>{register ? 'Create your account' : 'Welcome back'}</h2>
          <p>
            {register
              ? 'Start building your private movie library.'
              : 'Sign in to your media library.'}
          </p>
          {#each session.providers as provider (provider.id)}
            <button
              class="secondary w-full mb-3"
              aria-busy={pendingAuth === provider.id}
              disabled={busy}
              onclick={() => submit(provider.id)}
            >
              {#if pendingAuth === provider.id}
                <LoaderCircle size={17} class="motion-safe:animate-spin" aria-hidden="true" />
                Connecting to {provider.name}…
              {:else}
                <KeyRound size={17} /> Continue with {provider.name}
              {/if}
            </button>
          {/each}
          {#if session.providers.length && session.password}<div class="divider">or</div>{/if}
          {#if session.password}
            <form
              onsubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              {#if register}<label>
                  Display name<input
                    autocomplete="name"
                    required
                    pattern=".*\S.*"
                    maxlength="80"
                    bind:value={name}
                    {@attach focusField}
                    placeholder="Your name"
                  />
                </label>{/if}
              <label>
                Email address<input
                  type="email"
                  autocomplete="email"
                  bind:value={email}
                  {@attach !register && focusField}
                  placeholder="you@example.com"
                  required
                />
              </label>
              <label>
                Password<input
                  type="password"
                  autocomplete={register ? 'new-password' : 'current-password'}
                  minlength="8"
                  maxlength="128"
                  bind:value={password}
                  required
                  placeholder={register ? 'At least 8 characters' : 'Enter your password'}
                />
              </label>
              <button class="primary" aria-busy={pendingAuth === 'password'} disabled={busy}>
                {#if pendingAuth === 'password'}
                  {register ? 'Creating account…' : 'Signing in…'}
                  <LoaderCircle size={18} class="motion-safe:animate-spin" aria-hidden="true" />
                {:else}
                  {register ? 'Create account' : 'Sign in'}
                  <ArrowRight size={18} />
                {/if}
              </button>
            </form>
            {#if session.registration}
              <div class="switcher">
                {register ? 'Already have an account?' : 'New to MML?'}
                <button
                  class="link"
                  disabled={busy}
                  onclick={() => {
                    if (busy) return;
                    register = !register;
                    message = '';
                  }}
                >
                  {register ? 'Sign in' : 'Create account'}
                </button>
              </div>
            {/if}
          {/if}
          {#if message}<p role="alert">{message}</p>{/if}
        {/if}
      </div>
    </section>
  </main>
{/if}

<style>
  .welcome {
    min-height: 100svh;
    display: grid;
    grid-template-columns: 48% auto;
  }
  .landscape {
    position: relative;
    background: url('/night.svg') center / cover;
    padding: 6vh 5vw 8vh;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    color: #f5f5ff;
  }
  .caption h1 {
    font: 800 clamp(38px, 4vw, 76px)/1.15 var(--display);
    letter-spacing: -0.055em;
  }
  .caption p {
    font-size: clamp(14px, 1.2vw, 20px);
    margin-top: 12px;
    color: #d6d7f0;
  }
  .access {
    display: grid;
    place-items: center;
    padding: 48px 24px;
  }
  .signin {
    width: min(386px, 100%);
  }
  .session-status {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  h2 {
    font-size: 34px;
    letter-spacing: -0.05em;
  }
  .signin > p {
    margin: 8px 0 34px;
    font-size: 15px;
  }
  form {
    display: grid;
    gap: 22px;
  }
  input {
    height: 48px;
  }
  .primary {
    height: 48px;
    margin-top: 5px;
  }
  .switcher {
    margin-top: 28px;
    text-align: center;
    color: var(--muted);
  }
  .divider {
    margin: 12px 0 22px;
    display: flex;
    align-items: center;
    gap: 12px;
    color: var(--muted);
  }
  .divider:before,
  .divider:after {
    content: '';
    flex: 1;
    border-top: 1px solid var(--line);
  }
  @media (max-width: 760px) {
    .welcome {
      display: block;
    }
    .landscape {
      height: 29svh;
      min-height: 170px;
      padding: 20px 26px;
      background-position: center 48%;
      box-shadow: inset 0 -100px 65px -55px #181825;
    }
    .caption h1 {
      font-size: 30px;
    }
    .caption p {
      display: none;
    }
    .access {
      padding: 32px 24px;
    }
    h2 {
      font-size: 28px;
    }
  }
</style>
