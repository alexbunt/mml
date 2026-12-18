import { expect, type Locator, type Page } from '@playwright/test';

export type TestUser = {
  name: string;
  email: string;
  password: string;
};

export type ManualMovieInput = {
  title: string;
  year?: number;
  runtime?: number;
  status?: 'backlog' | 'queued' | 'in-progress' | 'on-hold' | 'dropped' | 'completed';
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
  await expect(page.getByText('Loading library…', { exact: true })).toBeHidden();
}

export async function signIn(page: Page, user: TestUser) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await page.getByLabel('Email address').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
  await expect(page.getByText('Loading library…', { exact: true })).toBeHidden();
}

export async function getSessionUserId(page: Page): Promise<string | null> {
  const response = await page.request.get('/api/session');
  expect(response.ok()).toBe(true);
  const session = await response.json();
  return session.user?.id ?? null;
}

export async function setRating(editor: Locator, value: number) {
  const stars = value / 2;
  const radio = editor.getByRole('radio', { name: `${stars} ${stars === 1 ? 'star' : 'stars'}` });
  await radio.click();
  await expect(radio).toBeChecked();
}

export async function closeEditor(editor: Locator) {
  await editor.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(editor).toBeHidden();
}

export async function addManualMovie(page: Page, input: ManualMovieInput, track = true) {
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add media' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Add manually' }).click();

  await dialog.getByLabel('Title').fill(input.title);
  if (input.year !== undefined) {
    await dialog.getByLabel('Year').fill(String(input.year));
  }
  if (input.runtime !== undefined) {
    await dialog.getByLabel('Runtime (min)').fill(String(input.runtime));
  }
  await dialog.getByRole('button', { name: track ? 'Add to library' : 'Add to catalog' }).click();
  await expect(dialog).toBeHidden();

  const { status, priority, progress, rating, favourite, tags, notes } = input;
  if (
    !track ||
    (status === undefined &&
      priority === undefined &&
      progress === undefined &&
      rating === undefined &&
      !favourite &&
      !tags?.length &&
      notes === undefined)
  ) {
    return;
  }

  await page
    .locator('section.cards button.card')
    .filter({ has: page.getByText(input.title, { exact: true }) })
    .click();
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
  if (status !== undefined) await editor.getByLabel('Status').selectOption(status);
  if (priority !== undefined) await editor.getByLabel('Priority').selectOption(priority);
  if (progress !== undefined) await editor.getByLabel('Progress (min)').fill(String(progress));
  if (rating !== undefined) await setRating(editor, rating);
  if (favourite) await editor.getByRole('button', { name: 'Favourite' }).click();
  if (tags?.length) await editor.getByLabel('Tags').fill(tags.join(', '));
  if (notes !== undefined) await editor.getByLabel('Private notes').fill(notes);

  await closeEditor(editor);
}
