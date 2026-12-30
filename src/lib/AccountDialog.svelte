<script lang="ts">
  import { Download, LoaderCircle, LogOut, X } from '@lucide/svelte';
  import { authClient, loginProvider, type Session } from './auth-client';
  import type { Library } from './library.svelte';
  import Administrators from './Administrators.svelte';
  import DisplayPreferencesForm from './DisplayPreferencesForm.svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Button } from './components/ui/button/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import { Separator } from './components/ui/separator/index.js';

  let {
    open = $bindable(false),
    session,
    user,
    library
  }: {
    open: boolean;
    session: Session;
    user: NonNullable<Session['user']>;
    library: Library;
  } = $props();

  let closeAccount = $state<HTMLButtonElement | null>(null);
  let accountError = $state('');
  let signingOut = $state(false);
  let linkingProvider = $state('');

  function download() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(library.items, null, 2)], { type: 'application/json' })
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mml-library.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function linkProvider(provider: string) {
    if (linkingProvider || signingOut) return;
    accountError = '';
    linkingProvider = provider;
    try {
      await loginProvider(provider, true);
    } catch (e) {
      accountError = e instanceof Error ? e.message : 'Could not connect to provider.';
    } finally {
      linkingProvider = '';
    }
  }

  async function signOut() {
    if (signingOut || linkingProvider || library.pending) return;
    accountError = '';
    signingOut = true;
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error();
      await library.destroy().catch(() => {});
      location.replace('/');
    } catch {
      accountError = 'Connect to the server to sign out.';
    } finally {
      signingOut = false;
    }
  }
</script>

<Dialog.Root
  bind:open
  onOpenChange={(next) => {
    if (!next) accountError = '';
  }}
>
  <Dialog.Content
    showCloseButton={false}
    class="max-h-[92dvh] gap-4 overflow-y-auto sm:max-w-[600px]"
  >
    <Dialog.Header class="flex flex-row items-start justify-between gap-3 space-y-0">
      <div class="grid min-w-0 gap-1">
        <Dialog.Title class="font-display text-xl font-extrabold tracking-tight">
          Account settings
        </Dialog.Title>
        <Dialog.Description class="truncate text-sm font-medium text-foreground">
          {user.name}
        </Dialog.Description>
        <p class="truncate text-xs text-muted-foreground">{user.email}</p>
      </div>
      <Button
        bind:ref={closeAccount}
        variant="ghost"
        size="icon-sm"
        class="shrink-0 text-muted-foreground hover:text-foreground"
        onclick={() => {
          open = false;
          accountError = '';
        }}
        aria-label="Close"
      >
        <X size={20} />
      </Button>
    </Dialog.Header>
    {#if user.admin === true}
      {#key user.id}
        <Administrators
          {library}
          userId={user.id}
          visible={true}
          disabled={signingOut || !!linkingProvider}
          focusAccount={() => closeAccount?.focus()}
        />
      {/key}
    {/if}
    {#if session.providers.length}
      <div class="grid gap-2">
        {#each session.providers as provider (provider.id)}
          <Button
            variant="secondary"
            class="w-full"
            aria-busy={linkingProvider === provider.id}
            disabled={!!linkingProvider || signingOut || session.linked.includes(provider.id)}
            onclick={() => linkProvider(provider.id)}
          >
            {#if linkingProvider === provider.id}
              <LoaderCircle class="motion-safe:animate-spin" size={16} />{provider.name} · Linking…
            {:else}
              {provider.name} · {session.linked.includes(provider.id) ? 'Linked' : 'Link account'}
            {/if}
          </Button>
        {/each}
      </div>
    {/if}
    <Separator />
    <DisplayPreferencesForm
      formatting={library.displayFormatting}
      pending={library.preferencesPending}
      error={library.preferencesError}
      retryable={library.preferencesRetryable}
      onChange={(next) => void library.updateDisplayFormatting(next)}
      onRetry={() => void library.retryDisplayFormatting()}
    />
    <Separator />
    <div class="between">
      <Button variant="secondary" disabled={library.loading} onclick={download}>
        <Download size={16} />Export JSON
      </Button>
      <Button
        variant="link"
        class="h-auto px-1"
        aria-busy={signingOut}
        disabled={signingOut || !!linkingProvider || library.pending}
        onclick={() => signOut()}
      >
        {#if signingOut}<LoaderCircle class="motion-safe:animate-spin" size={16} />Signing out…
        {:else}<LogOut size={16} />Sign out{/if}
      </Button>
    </div>
    {#if accountError}
      <Alert.Root variant="destructive">
        <Alert.Description>{accountError}</Alert.Description>
      </Alert.Root>
    {/if}
    <small class="text-xs text-muted-foreground">
      This product uses the TMDB API but is not endorsed or certified by TMDB.
    </small>
  </Dialog.Content>
</Dialog.Root>
