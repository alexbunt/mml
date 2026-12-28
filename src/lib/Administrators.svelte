<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Shield, X } from '@lucide/svelte';
  import { z } from 'zod';
  import type { Library } from './library.svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import * as Table from './components/ui/table/index.js';

  const accountSchema = z.strictObject({
    id: z.string().min(1),
    name: z.string(),
    email: z.string(),
    admin: z.boolean()
  });
  const accountsSchema = z
    .array(accountSchema)
    .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length);
  type Account = z.infer<typeof accountSchema>;

  let {
    library,
    userId,
    visible,
    disabled,
    focusAccount
  }: {
    library: Library;
    userId: string;
    visible: boolean;
    disabled: boolean;
    focusAccount: () => void;
  } = $props();
  const labelId = $props.id();
  let dialogOpen = $state(false);
  let closeButton = $state<HTMLButtonElement | null>(null);
  let accounts = $state.raw<Account[]>();
  let pending = $state<'load' | 'update'>();
  let revoked = $state(false);
  let error = $state('');
  let status = $state('');
  let generation = 0;

  onDestroy(() => {
    generation++;
  });

  function open() {
    if (disabled || revoked) return;
    pending = undefined;
    accounts = undefined;
    dialogOpen = true;
    void request();
  }

  function close() {
    if (pending === 'update') return;
    dialogOpen = false;
    closed();
  }

  function closed() {
    if (dialogOpen) return;
    generation++;
    accounts = undefined;
    pending = undefined;
    if (revoked) focusAccount();
  }

  function accountIdentity(index: number): string {
    return `${labelId}-account-${index}`;
  }

  function clearAccounts() {
    accounts = undefined;
    closeButton?.focus();
  }

  async function request(change?: { id: string; admin: boolean }) {
    if (pending || revoked || !dialogOpen) return;
    const current = ++generation;
    const isCurrent = () => current === generation && dialogOpen;
    const fallback = change
      ? 'Could not update the administrator role.'
      : 'Could not load accounts.';
    pending = change ? 'update' : 'load';
    error = '';
    status = change ? 'Updating administrator role…' : 'Loading accounts…';
    try {
      const response = await library.request(
        'admin/users',
        change && {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(change)
        }
      );
      if (!isCurrent()) return;
      if (!response.ok) {
        if (response.status === 403) revoked = true;
        error =
          response.status === 403
            ? 'You no longer have administrator access.'
            : response.status === 409 && change
              ? 'The last administrator cannot be demoted.'
              : fallback;
        clearAccounts();
        return;
      }
      const body: unknown = await response.json();
      if (!isCurrent()) return;
      if (!change) {
        const rows = accountsSchema.parse(body);
        if (rows.some((row) => row.id === userId && !row.admin)) {
          revoked = true;
          error = 'You no longer have administrator access.';
          clearAccounts();
        } else {
          accounts = rows;
        }
        return;
      }
      const account = accountSchema.parse(body);
      if (account.id !== change.id || account.admin !== change.admin) throw new Error(fallback);
      if (account.id === userId && !account.admin) {
        revoked = true;
        status = 'You are no longer an administrator.';
        clearAccounts();
      } else {
        accounts = accounts?.map((row) => (row.id === account.id ? account : row));
        status = 'Administrator role updated.';
      }
    } catch {
      if (!isCurrent()) return;
      error = fallback;
      clearAccounts();
    } finally {
      if (isCurrent()) {
        pending = undefined;
        if (!change || error) status = '';
      }
    }
  }
</script>

{#if visible && !revoked}
  <Button variant="secondary" class="w-full" {disabled} onclick={open}>
    <Shield size={16} aria-hidden="true" />Manage administrators
  </Button>
{/if}

<Dialog.Root
  bind:open={dialogOpen}
  onOpenChange={(next) => {
    if (!next && pending === 'update') {
      dialogOpen = true;
      return;
    }
    if (!next) closed();
  }}
>
  <Dialog.Content
    showCloseButton={false}
    class="max-h-[92dvh] gap-4 overflow-y-auto sm:max-w-[560px]"
    onEscapeKeydown={(event) => {
      if (pending === 'update') event.preventDefault();
    }}
    onInteractOutside={(event) => {
      if (pending === 'update') event.preventDefault();
    }}
  >
    <Dialog.Header class="flex flex-row items-center justify-between gap-3 space-y-0">
      <Dialog.Title class="font-display text-xl font-extrabold tracking-tight">
        Manage administrators
      </Dialog.Title>
      <Button
        bind:ref={closeButton}
        variant="ghost"
        size="icon-sm"
        class="shrink-0 text-muted-foreground hover:text-foreground"
        onclick={close}
        aria-label="Close"
        aria-disabled={pending === 'update'}
      >
        <X size={20} aria-hidden="true" />
      </Button>
    </Dialog.Header>
    <p class="min-h-5 text-sm text-muted-foreground" role="status">{status}</p>
    {#if error}
      <div class="grid gap-3">
        <Alert.Root variant="destructive">
          <Alert.Description>{error}</Alert.Description>
        </Alert.Root>
        {#if !revoked}
          <div>
            <Button variant="secondary" size="sm" disabled={!!pending} onclick={() => request()}>
              Reload accounts
            </Button>
          </div>
        {/if}
      </div>
    {/if}
    {#if accounts?.length}
      <Table.Root>
        <Table.Header>
          <Table.Row>
            <Table.Head scope="col">Account</Table.Head>
            <Table.Head scope="col">Role</Table.Head>
            <Table.Head scope="col">Action</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each accounts as account, i (account.id)}
            <Table.Row>
              <Table.Head
                scope="row"
                id={accountIdentity(i)}
                class="h-auto py-2.5 font-medium whitespace-normal [overflow-wrap:anywhere]"
              >
                {account.name}<br />
                <small class="font-normal text-muted-foreground">{account.email}</small>
              </Table.Head>
              <Table.Cell>
                <Badge variant={account.admin ? 'default' : 'secondary'}>
                  {account.admin ? 'Administrator' : 'Member'}
                </Badge>
              </Table.Cell>
              <Table.Cell>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-describedby={accountIdentity(i)}
                  aria-disabled={!!pending}
                  onclick={() => request({ id: account.id, admin: !account.admin })}
                >
                  {account.admin ? 'Demote' : 'Promote'}
                </Button>
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {:else if accounts}
      <p class="text-sm text-muted-foreground">No accounts found.</p>
    {/if}
  </Dialog.Content>
</Dialog.Root>
