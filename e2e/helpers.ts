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
  review?: string;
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
  const response = await page.request.post('/api/auth/sign-up/email', {
    headers: { origin: new URL(page.url()).origin },
    data: user
  });
  await expect(response).toBeOK();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
  await expect(page.getByText('Loading library…', { exact: true })).toBeHidden();
}

export async function signIn(page: Page, user: TestUser) {
  await page.goto('/');
  const response = await page.request.post('/api/auth/sign-in/email', {
    headers: { origin: new URL(page.url()).origin },
    data: { email: user.email, password: user.password }
  });
  await expect(response).toBeOK();
  await page.reload();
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

export async function seedMovies(page: Page, movies: (ManualMovieInput & { track?: boolean })[]) {
  const headers = { 'X-MML-User': (await getSessionUserId(page))! };
  for (const [index, movie] of movies.entries()) {
    const response = await page.request.post('/api/catalog', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        entry: {
          id: crypto.randomUUID(),
          format: 'movie',
          title: movie.title,
          year: movie.year ?? null,
          poster: null,
          overview: '',
          classifications: [],
          references: [],
          metadata: { runtime: movie.runtime ?? null }
        },
        track: movie.track ?? true
      }
    });
    await expect(response).toBeOK();
    if (
      movie.status !== undefined ||
      movie.rating !== undefined ||
      movie.favourite !== undefined ||
      movie.priority !== undefined ||
      movie.progress !== undefined ||
      movie.tags !== undefined ||
      movie.review !== undefined
    ) {
      const { library } = await response.json();
      const saved = await page.request.put('/api/tracking', {
        headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
        data: {
          ...library.tracking,
          ...(movie.status !== undefined && { status: movie.status }),
          ...(movie.status === 'queued' && { queueOrder: (index + 1) * 1000 }),
          ...(movie.rating !== undefined && { rating: movie.rating }),
          ...(movie.favourite !== undefined && { favourite: movie.favourite }),
          ...(movie.priority !== undefined && { priority: movie.priority }),
          ...(movie.progress !== undefined && {
            progress: { format: 'movie', minutes: movie.progress }
          }),
          ...(movie.tags !== undefined && { tags: movie.tags }),
          ...(movie.review !== undefined && { review: movie.review })
        }
      });
      await expect(saved).toBeOK();
    }
  }
  await page.reload();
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

  const { status, priority, progress, rating, favourite, tags, review } = input;
  if (
    !track ||
    (status === undefined &&
      priority === undefined &&
      progress === undefined &&
      rating === undefined &&
      !favourite &&
      !tags?.length &&
      review === undefined)
  ) {
    return;
  }

  await page
    .locator('section.cards button.card')
    .filter({ has: page.getByText(input.title, { exact: true }) })
    .click();
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
  if (status !== undefined || priority !== undefined || progress !== undefined || tags?.length) {
    await editor.getByRole('tab', { name: 'Tracking' }).click();
  }
  if (status !== undefined) await editor.getByLabel('Status').selectOption(status);
  if (priority !== undefined) await editor.getByLabel('Priority').selectOption(priority);
  if (progress !== undefined) await editor.getByLabel('Progress (min)').fill(String(progress));
  if (favourite) await editor.getByRole('button', { name: 'Favourite' }).click();
  if (tags?.length) await editor.getByLabel('Tags').fill(tags.join(', '));
  if (rating !== undefined || review !== undefined) {
    await editor.getByRole('tab', { name: 'Reviews' }).click();
  }
  if (rating !== undefined) await setRating(editor, rating);
  if (review !== undefined) await editor.getByLabel('Review', { exact: true }).fill(review);

  await closeEditor(editor);
}
