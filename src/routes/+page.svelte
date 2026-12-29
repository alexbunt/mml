<script lang="ts">
  import { onMount } from 'svelte';
  import { authClient, loginProvider, type Session } from '#lib/auth-client.ts';
  import * as Alert from '#lib/components/ui/alert/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import { Label } from '#lib/components/ui/label/index.js';
  import { Separator } from '#lib/components/ui/separator/index.js';
  import { ArrowRight, KeyRound, LoaderCircle } from '@lucide/svelte';
  import './app.css';

  const idPrefix = $props.id();

  let session = $state.raw<Session>();
  let register = $state(false);
  let sessionCheck = $state<'initial' | 'retry' | null>('initial');
  let pendingAuth = $state<string>();
  let busy = $derived(pendingAuth !== undefined);
  let message = $state('');
  let name = $state('');
  let email = $state('');
  let password = $state('');
  let nameInput = $state<HTMLInputElement | null>(null);
  let emailInput = $state<HTMLInputElement | null>(null);

  function focusField(input: HTMLInputElement) {
    input.focus();
    if (input.value) input.select();
  }

  $effect(() => {
    if (!session?.password) return;
    const target = register ? nameInput : emailInput;
    if (target) focusField(target);
  });

  async function refresh() {
    try {
      const res = await fetch('/api/session', { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error('Cannot reach account service.');
      session = await res.json();
    } catch {
      message = 'Connect to the server to sign in.';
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
    {#await import('#lib/Dashboard.svelte')}
      <main class="m-8 flex items-center gap-2 text-muted-foreground" role="status">
        <LoaderCircle size={18} class="motion-safe:animate-spin" aria-hidden="true" />
        Loading library…
      </main>
    {:then { default: Dashboard }}
      <Dashboard {session} user={session.user} />
    {:catch}
      <main class="m-8">
        <Alert.Root variant="destructive">
          <Alert.Description>Could not load the library.</Alert.Description>
        </Alert.Root>
        <Button class="mt-4" onclick={() => location.reload()}>Reload page</Button>
      </main>
    {/await}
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
            <div
              class="session-status flex items-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <LoaderCircle size={18} class="motion-safe:animate-spin" aria-hidden="true" />
              Checking session…
            </div>
          {:else}
            {#if message}
              <Alert.Root variant="destructive" class="mb-4">
                <Alert.Description>{message}</Alert.Description>
              </Alert.Root>
            {/if}
            <Button
              size="lg"
              class="h-12 w-full font-bold"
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
            </Button>
          {/if}
        {:else}
          <h2 class="text-[28px] tracking-[-0.05em] sm:text-[34px]">
            {register ? 'Create your account' : 'Welcome back'}
          </h2>
          <p class="mt-2 mb-8 text-[15px]">
            {register
              ? 'Start building your private movie library.'
              : 'Sign in to your media library.'}
          </p>
          {#each session.providers as provider (provider.id)}
            <Button
              variant="secondary"
              size="lg"
              class="mb-3 h-11 w-full"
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
            </Button>
          {/each}
          {#if session.providers.length && session.password}
            <div class="my-5 flex items-center gap-3 text-xs text-muted-foreground">
              <Separator class="flex-1" />
              <span>or</span>
              <Separator class="flex-1" />
            </div>
          {/if}
          {#if session.password}
            <form
              class="grid gap-5"
              onsubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              {#if register}
                <div class="grid gap-1.5">
                  <Label for={`${idPrefix}-name`}>Display name</Label>
                  <Input
                    id={`${idPrefix}-name`}
                    bind:ref={nameInput}
                    class="h-12 bg-card px-3"
                    autocomplete="name"
                    required
                    pattern=".*\S.*"
                    maxlength={80}
                    bind:value={name}
                    placeholder="Your name"
                  />
                </div>
              {/if}
              <div class="grid gap-1.5">
                <Label for={`${idPrefix}-email`}>Email address</Label>
                <Input
                  id={`${idPrefix}-email`}
                  bind:ref={emailInput}
                  class="h-12 bg-card px-3"
                  type="email"
                  autocomplete="email"
                  bind:value={email}
                  placeholder="you@example.com"
                  required
                />
              </div>
              <div class="grid gap-1.5">
                <Label for={`${idPrefix}-password`}>Password</Label>
                <Input
                  id={`${idPrefix}-password`}
                  class="h-12 bg-card px-3"
                  type="password"
                  autocomplete={register ? 'new-password' : 'current-password'}
                  minlength={8}
                  maxlength={128}
                  bind:value={password}
                  required
                  placeholder={register ? 'At least 8 characters' : 'Enter your password'}
                />
              </div>
              <Button
                type="submit"
                size="lg"
                class="mt-1 h-12 w-full font-bold"
                aria-busy={pendingAuth === 'password'}
                disabled={busy}
              >
                {#if pendingAuth === 'password'}
                  {register ? 'Creating account…' : 'Signing in…'}
                  <LoaderCircle size={18} class="motion-safe:animate-spin" aria-hidden="true" />
                {:else}
                  {register ? 'Create account' : 'Sign in'}
                  <ArrowRight size={18} />
                {/if}
              </Button>
            </form>
            {#if session.registration}
              <div class="mt-7 text-center text-sm text-muted-foreground">
                {register ? 'Already have an account?' : 'New to MML?'}
                <Button
                  variant="link"
                  class="h-auto p-1 font-medium"
                  disabled={busy}
                  onclick={() => {
                    if (busy) return;
                    register = !register;
                    message = '';
                  }}
                >
                  {register ? 'Sign in' : 'Create account'}
                </Button>
              </div>
            {/if}
          {/if}
          {#if message}
            <Alert.Root variant="destructive" class="mt-4">
              <Alert.Description>{message}</Alert.Description>
            </Alert.Root>
          {/if}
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
  }
</style>
