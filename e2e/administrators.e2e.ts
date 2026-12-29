import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';
import type { CatalogEntry } from '../src/lib/catalog';
import type { LibraryEntry } from '../src/lib/tracking';
import { uniqueUser } from './helpers';

type Account = { id: string; name: string; email: string; admin: boolean };
type Actor = { page: Page; user: Account };

const adminUsers = '/api/admin/users';
const manageAdministrators = 'Manage administrators';

function userHeaders(id: string) {
  return { 'X-MML-User': id };
}

async function sessionUser(page: Page): Promise<Account | null> {
  const response = await page.request.get('/api/session');
  await expect(response).toBeOK();
  return (await response.json()).user;
}

async function register(
  page: Page,
  origin: string,
  label: string,
  forgeAdmin = false
): Promise<Actor> {
  const credentials = uniqueUser(label);
  const response = await page.request.post('/api/auth/sign-up/email', {
    headers: { origin },
    data: forgeAdmin ? { ...credentials, admin: true, role: 'admin' } : credentials
  });
  await expect(response).toBeOK();
  const user = await sessionUser(page);
  if (!user) throw new Error(`No session after signing up ${credentials.email}`);
  expect(user).toMatchObject({ name: credentials.name, email: credentials.email });
  return { page, user };
}

async function listUsers(actor: Actor): Promise<Account[]> {
  const response = await actor.page.request.get(adminUsers, {
    headers: userHeaders(actor.user.id)
  });
  await expect(response).toBeOK();
  return response.json();
}

function setAdmin(actor: Actor, target: Actor, admin: boolean) {
  return actor.page.request.put(adminUsers, {
    headers: userHeaders(actor.user.id),
    data: { id: target.user.id, admin }
  });
}

async function addToLibrary(actor: Actor, entry: CatalogEntry) {
  const response = await actor.page.request.post('/api/catalog', {
    headers: { ...userHeaders(actor.user.id), 'Idempotency-Key': crypto.randomUUID() },
    data: { entry, track: true }
  });
  await expect(response).toBeOK();
  const { library }: { library: LibraryEntry } = await response.json();
  return library;
}

async function libraryEntries(actor: Actor): Promise<LibraryEntry[]> {
  const response = await actor.page.request.get('/api/tracking', {
    headers: userHeaders(actor.user.id)
  });
  await expect(response).toBeOK();
  return response.json();
}

test.describe('Instance administrators on a fresh database', () => {
  test.skip(
    process.env.MML_ADMIN_BOOTSTRAP_TEST !== 'true',
    'Requires a fresh disposable database'
  );
  test.describe.configure({ retries: 0 });

  test('bootstraps once, enforces role changes and protects the last administrator', async ({
    page,
    browser,
    baseURL
  }) => {
    test.setTimeout(60_000);
    const databaseUrl = process.env.DATABASE_URL;
    if (
      !baseURL ||
      process.env.PLAYWRIGHT_REUSE_SERVER ||
      (!databaseUrl && !process.env.PGDATABASE)
    ) {
      throw new Error(
        'Use Playwright’s own server and explicitly set DATABASE_URL or PGDATABASE to a fresh disposable database'
      );
    }
    const origin = new URL(baseURL).origin;
    const sql = databaseUrl ? postgres(databaseUrl) : postgres();
    const [otherPage, laterPage] = await Promise.all([
      browser.newPage({ baseURL }),
      browser.newPage({ baseURL })
    ]);

    try {
      const [state] = await sql<{ occupied: boolean }[]>`
        select exists(select 1 from "user") as occupied
      `;
      expect(state.occupied, 'Use a freshly migrated, empty disposable database').toBe(false);

      const [first, second] = await test.step('Race two real registrations', () =>
        Promise.all([
          register(page, origin, 'bootstrap-a'),
          register(otherPage, origin, 'bootstrap-b')
        ]));
      expect([first.user.admin, second.user.admin].sort()).toEqual([false, true]);
      const [admin, member] = first.user.admin ? [first, second] : [second, first];
      const later = await register(laterPage, origin, 'bootstrap-later', true);
      expect(later.user.admin).toBe(false);

      await test.step('Reject forged authority and a mismatched identity header', async () => {
        const forgedRole = await laterPage.request.post('/api/auth/update-user', {
          headers: { origin },
          data: { name: later.user.name, admin: true }
        });
        expect([200, 400]).toContain(forgedRole.status());
        expect(await sessionUser(laterPage)).toEqual(later.user);
        expect(
          (
            await laterPage.request.get(adminUsers, { headers: userHeaders(later.user.id) })
          ).status()
        ).toBe(403);
        expect((await setAdmin(later, later, true)).status()).toBe(403);
        expect(
          (
            await admin.page.request.get(adminUsers, { headers: userHeaders(member.user.id) })
          ).status()
        ).toBe(401);
        const accounts = await listUsers(admin);
        expect(accounts).toHaveLength(3);
        expect(accounts).toEqual(expect.arrayContaining([admin.user, member.user, later.user]));
      });

      await test.step('Keep Tracking private even for a shared catalog entry', async () => {
        const entry: CatalogEntry = {
          id: crypto.randomUUID(),
          format: 'movie',
          title: 'One catalog entry, two libraries',
          year: null,
          poster: null,
          overview: '',
          metadata: { runtime: null },
          classifications: [],
          references: [],
          editions: []
        };
        await addToLibrary(admin, entry);
        const memberItem = await addToLibrary(member, entry);
        const saved = await member.page.request.put('/api/tracking', {
          headers: { ...userHeaders(member.user.id), 'Idempotency-Key': crypto.randomUUID() },
          data: { ...memberItem.tracking, favourite: true, review: 'Private member review' }
        });
        await expect(saved).toBeOK();
        expect(await libraryEntries(member)).toEqual([
          {
            entry,
            tracking: expect.objectContaining({
              entryId: entry.id,
              favourite: true,
              review: 'Private member review'
            })
          }
        ]);
        expect(await libraryEntries(admin)).toEqual([
          {
            entry,
            tracking: expect.objectContaining({
              entryId: entry.id,
              favourite: false,
              review: ''
            })
          }
        ]);
        expect(
          (
            await admin.page.request.get('/api/tracking', { headers: userHeaders(member.user.id) })
          ).status()
        ).toBe(401);
      });

      await test.step('Promote and demote through account settings; reject the existing session', async () => {
        await laterPage.goto('/');
        await laterPage.getByRole('button', { name: 'Account menu' }).click();
        await laterPage.getByRole('menuitem', { name: 'Account settings' }).click();
        await expect(laterPage.getByRole('dialog', { name: 'Account settings' })).toBeVisible();
        await expect(laterPage.getByRole('button', { name: manageAdministrators })).toHaveCount(0);

        await admin.page.goto('/');
        await admin.page.getByRole('button', { name: 'Account menu' }).click();
        await admin.page.getByRole('menuitem', { name: 'Account settings' }).click();
        await admin.page.getByRole('button', { name: manageAdministrators }).click();
        const dialog = admin.page.getByRole('dialog', { name: manageAdministrators });
        const row = dialog.getByRole('row').filter({ hasText: later.user.email });
        await expect(row).toContainText(later.user.name);
        const promote = row.getByRole('button', { name: 'Promote', exact: true });
        const demote = row.getByRole('button', { name: 'Demote', exact: true });
        await promote.click();
        await expect(demote).toBeVisible();
        expect(await sessionUser(laterPage)).toEqual({ ...later.user, admin: true });
        expect(await listUsers(later)).toContainEqual({ ...later.user, admin: true });

        await demote.click();
        await expect(promote).toBeVisible();
        // Same browser context and cookie, without a reload or another sign-in.
        expect(
          (
            await laterPage.request.get(adminUsers, { headers: userHeaders(later.user.id) })
          ).status()
        ).toBe(403);
        expect((await setAdmin(later, later, true)).status()).toBe(403);
        expect(await sessionUser(laterPage)).toEqual(later.user);
      });

      const [survivor, demoted] =
        await test.step('Protect the last administrator during concurrent demotions', async () => {
          expect((await setAdmin(admin, admin, false)).status()).toBe(409);
          const promoted = await setAdmin(admin, later, true);
          expect(promoted.status()).toBe(200);
          expect(await promoted.json()).toEqual({ ...later.user, admin: true });

          const [adminAttempt, laterAttempt] = await Promise.all([
            setAdmin(admin, admin, false),
            setAdmin(later, later, false)
          ]);
          expect([adminAttempt.status(), laterAttempt.status()].sort()).toEqual([200, 409]);
          const remaining = adminAttempt.ok() ? later : admin;
          const removed = adminAttempt.ok() ? admin : later;
          expect((await listUsers(remaining)).filter((user) => user.admin)).toEqual([
            { ...remaining.user, admin: true }
          ]);
          expect(await sessionUser(removed.page)).toEqual({ ...removed.user, admin: false });
          return [remaining, removed] as const;
        });

      await test.step('Race account deletions without leaving the instance unmanaged', async () => {
        // Better Auth disables account deletion, so exercise the DB guard on test-created accounts.
        const deleteUser = (actor: Actor) =>
          sql`delete from "user" where id = ${actor.user.id} and email = ${actor.user.email} returning id`;
        const lastAdmin = { code: '23514', constraint_name: 'mml_last_administrator' };
        await expect(deleteUser(survivor)).rejects.toMatchObject(lastAdmin);
        expect((await setAdmin(survivor, demoted, true)).status()).toBe(200);

        const [first, second] = await Promise.allSettled([
          deleteUser(survivor),
          deleteUser(demoted)
        ]);
        const [deleted, remaining, success, rejected] =
          first.status === 'fulfilled'
            ? ([survivor, demoted, first, second] as const)
            : ([demoted, survivor, second, first] as const);
        expect(success).toMatchObject({ status: 'fulfilled', value: [{ id: deleted.user.id }] });
        expect(rejected).toMatchObject({ status: 'rejected', reason: lastAdmin });
        expect(
          (
            await deleted.page.request.get(adminUsers, { headers: userHeaders(deleted.user.id) })
          ).status()
        ).toBe(401);
        expect(await sessionUser(deleted.page)).toBeNull();
        const accounts = await listUsers(remaining);
        expect(accounts).toHaveLength(2);
        expect(accounts).toEqual(
          expect.arrayContaining([{ ...remaining.user, admin: true }, member.user])
        );
      });
    } finally {
      await Promise.all([sql.end(), otherPage.close(), laterPage.close()]);
    }
  });
});
