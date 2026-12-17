<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Shield, X } from '@lucide/svelte';
  import { z } from 'zod';
  import type { Library } from './library.svelte';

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
  let dialog: HTMLDialogElement;
  let closeButton: HTMLButtonElement;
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
    dialog.showModal();
    void request();
  }

  function close() {
    if (pending !== 'update') dialog.close();
  }

  function closed() {
    if (dialog.open) return;
    generation++;
    accounts = undefined;
    pending = undefined;
    if (revoked) focusAccount();
  }

  function clearAccounts() {
    accounts = undefined;
    closeButton.focus();
  }

  async function request(change?: { id: string; admin: boolean }) {
    if (pending || revoked || !dialog.open) return;
    const current = ++generation;
    const isCurrent = () => current === generation && dialog.open;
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
  <button class="secondary mt-4 w-full" {disabled} onclick={open}>
    <Shield size={16} aria-hidden="true" />Manage administrators
  </button>
{/if}

<dialog
  bind:this={dialog}
  onclose={closed}
  oncancel={(event) => {
    if (pending === 'update') event.preventDefault();
  }}
  aria-labelledby={labelId}
>
  <div class="between mb-4">
    <h2 id={labelId}>Manage administrators</h2>
    <button
      bind:this={closeButton}
      class="icon"
      onclick={close}
      aria-label="Close"
      aria-disabled={pending === 'update'}
    >
      <X size={20} aria-hidden="true" />
    </button>
  </div>
  <p role="status">{status}</p>
  {#if error}
    <p role="alert">{error}</p>
    {#if !revoked}<button class="secondary mt-4" onclick={() => request()}>
        Reload accounts
      </button>{/if}
  {/if}
  {#if accounts?.length}
    <table class="accounts">
      <thead>
        <tr><th scope="col">Account</th><th scope="col">Role</th><th scope="col">Action</th></tr>
      </thead>
      <tbody>
        {#each accounts as account, i (account.id)}
          {@const identity = `${labelId}-account-${i}`}
          <tr>
            <th scope="row" id={identity}>
              {account.name}<br /><small>{account.email}</small>
            </th>
            <td>{account.admin ? 'Administrator' : 'Member'}</td>
            <td>
              <button
                class="secondary"
                aria-describedby={identity}
                aria-disabled={!!pending}
                onclick={() => request({ id: account.id, admin: !account.admin })}
              >
                {account.admin ? 'Demote' : 'Promote'}
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else if accounts}<p>No accounts found.</p>{/if}
</dialog>

<style>
  .accounts {
    width: 100%;
  }
  .accounts :is(th, td) {
    padding: 8px;
    text-align: left;
    border-bottom: 1px solid var(--line);
    overflow-wrap: anywhere;
  }
</style>
