import { expect, type Page } from '@playwright/test';

export type TestUser = {
  name: string;
  email: string;
  password: string;
};

export type ManualMovieInput = {
  title: string;
  year?: number;
  runtime?: number;
  status?: 'backlog' | 'queued' | 'watching' | 'on-hold' | 'dropped' | 'completed';
  priority?: 'urgent' | 'high' | 'normal' | 'low';
  progress?: number;
  rating?: number;
  favourite?: boolean;
  tags?: string[];
  notes?: string;
};

export function uniqueUser(prefix = 'e2e'): TestUser {
  const id = crypto.randomUUID().slice(0, 12);
  return {
    name: `Tester ${id}`,
    email: `${prefix}-${id}@example.test`,
    password: `Pass-${id}!`
  };
}

export async function signUp(page: Page, user: TestUser) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await page.getByLabel('Display name').fill(user.name);
  await page.getByLabel('Email address').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
  await waitForSynced(page);
}

export async function signIn(page: Page, user: TestUser) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await page.getByLabel('Email address').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
  await waitForSynced(page);
}

export async function getSessionUserId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const raw = localStorage.getItem('mml-session');
    if (!raw) return null;
    try {
      return (JSON.parse(raw) as { user?: { id?: string } }).user?.id ?? null;
    } catch {
      return null;
    }
  });
}

export async function getPendingRowCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const raw = localStorage.getItem('mml-session');
    if (!raw) return 0;
    const userId = (JSON.parse(raw) as { user?: { id?: string } }).user?.id;
    if (!userId) return 0;
    const dbName = 'mml-' + userId;
    const dbs = await indexedDB.databases();
    if (!dbs.some((db) => db.name === dbName)) return 0;
    return await new Promise<number>((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('movies')) {
          db.close();
          resolve(0);
          return;
        }
        const tx = db.transaction('movies', 'readonly');
        const all = tx.objectStore('movies').getAll();
        all.onerror = () => {
          db.close();
          reject(all.error);
        };
        all.onsuccess = () => {
          const rows = all.result as Array<{ pending?: string }>;
          db.close();
          resolve(rows.filter((r) => Boolean(r.pending)).length);
        };
      };
    });
  });
}

export async function waitForSynced(page: Page) {
  await expect(page.locator('header small', { hasText: 'pending' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Sync library' }).locator('svg')).not.toHaveClass(
    /animate-spin/
  );
  await expect.poll(() => getPendingRowCount(page)).toBe(0);
}

export async function waitForServiceWorkerReady(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        if (!('serviceWorker' in navigator)) return false;
        const reg = await navigator.serviceWorker.ready;
        return reg.active?.state === 'activated' && navigator.serviceWorker.controller !== null;
      })
    )
    .toBe(true);
}

export async function addManualMovie(page: Page, input: ManualMovieInput) {
  await page.getByRole('button', { name: 'Add movie', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add movie' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Add manually' }).click();

  await dialog.getByLabel('Title').fill(input.title);
  if (input.year !== undefined) {
    await dialog.getByLabel('Year').fill(String(input.year));
  }
  if (input.runtime !== undefined) {
    await dialog.getByLabel('Runtime (min)').fill(String(input.runtime));
  }
  if (input.status !== undefined) {
    await dialog.getByLabel('Status').selectOption(input.status);
  }
  if (input.priority !== undefined) {
    await dialog.getByLabel('Priority').selectOption(input.priority);
  }
  if (input.progress !== undefined) {
    await dialog.getByLabel('Progress (min)').fill(String(input.progress));
  }
  if (input.rating !== undefined) {
    await dialog.getByLabel('Rating').selectOption({ label: `${input.rating} / 10` });
  }
  if (input.favourite) {
    await dialog.getByRole('button', { name: 'Favourite' }).click();
  }
  if (input.tags?.length) {
    await dialog.getByLabel('Tags').fill(input.tags.join(', '));
  }
  if (input.notes !== undefined) {
    await dialog.getByLabel('Private notes').fill(input.notes);
  }

  await dialog.getByRole('button', { name: 'Add to library' }).click();
  await expect(dialog).toBeHidden();
}
