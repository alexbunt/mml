import { expect, test } from 'bun:test';
import { inArray } from 'drizzle-orm';
import { administration, user } from '../src/lib/server/auth-schema';
import { db } from '../src/lib/server/db';

const origin = process.env.MML_TEST_ORIGIN ?? 'http://localhost:5173';
const integration = process.env.MML_INTEGRATION === 'true';
type Account = { id: string; cookie: string };

async function registerUser(): Promise<Account> {
  const response = await fetch(`${origin}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Field preferences test',
      email: `${crypto.randomUUID()}@example.test`,
      password: crypto.randomUUID()
    })
  });
  expect(response.status).toBe(200);
  const { user } = (await response.json()) as { user: { id: string } };
  return {
    id: user.id,
    cookie: response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
  };
}

function get(account: Account, userId = account.id) {
  return fetch(`${origin}/api/explorers/fields`, {
    headers: { cookie: account.cookie, 'X-MML-User': userId }
  });
}

function put(account: Account, body: unknown, key: string = crypto.randomUUID()) {
  return fetch(`${origin}/api/explorers/fields`, {
    method: 'PUT',
    headers: {
      cookie: account.cookie,
      origin,
      'Content-Type': 'application/json',
      'X-MML-User': account.id,
      'Idempotency-Key': key
    },
    body: JSON.stringify(body)
  });
}

async function state(response: Response) {
  expect(response.status).toBe(200);
  return response.json();
}

async function deleteAccounts(accounts: Account[]) {
  const ids = accounts.map((account) => account.id);
  await db.transaction(async (tx) => {
    await tx.select().from(administration).for('update');
    const users = await tx.select({ id: user.id, admin: user.admin }).from(user);
    const deletingAdmin = users.some((row) => row.admin && ids.includes(row.id));
    const otherAdmin = users.some((row) => row.admin && !ids.includes(row.id));
    if (deletingAdmin && !otherAdmin) {
      if (users.some((row) => !ids.includes(row.id))) {
        throw new Error('Cannot remove the last administrator while other accounts exist');
      }
      await tx.update(administration).set({ administratorCount: 2 });
      await tx.delete(user).where(inArray(user.id, ids));
      await tx.update(administration).set({ administratorCount: null, bootstrapPending: true });
    } else {
      await tx.delete(user).where(inArray(user.id, ids));
    }
  });
}

test.skipIf(!integration)(
  'field preferences merge, alias, reset, replay and isolate accounts',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    try {
      expect(await state(await get(alice))).toEqual({ overrides: {}, aliases: {} });
      for (const fieldId of ['title', 'tracked']) {
        expect((await put(alice, { kind: 'set', fieldId, enabled: false })).status).toBe(400);
      }
      expect((await put(alice, { kind: 'set', fieldId: '', enabled: true })).status).toBe(400);
      expect((await put(alice, { kind: 'set', fieldId: 'rating', enabled: 'false' })).status).toBe(
        400
      );
      expect((await put(alice, { kind: 'setAlias', fieldId: 'rating', alias: '   ' })).status).toBe(
        400
      );
      expect(
        (await put(alice, { kind: 'setAlias', fieldId: 'rating', alias: 'x'.repeat(61) })).status
      ).toBe(400);
      expect((await put(alice, { kind: 'reset', fieldId: 'rating' })).status).toBe(400);
      expect((await put(alice, { kind: 'reset' }, 'not-a-uuid')).status).toBe(400);
      const key = crypto.randomUUID();
      const first = { kind: 'set', fieldId: 'rating', enabled: false };
      expect(await state(await put(alice, first, key))).toEqual({
        overrides: { rating: false },
        aliases: {}
      });
      expect(
        await state(await put(alice, { kind: 'set', fieldId: 'catalog.year', enabled: true }))
      ).toEqual({ overrides: { rating: false, 'catalog.year': true }, aliases: {} });
      expect(
        await state(await put(alice, { kind: 'setAlias', fieldId: 'rating', alias: '  Score  ' }))
      ).toEqual({
        overrides: { rating: false, 'catalog.year': true },
        aliases: { rating: 'Score' }
      });
      expect(
        await state(await put(alice, { kind: 'setAlias', fieldId: 'title', alias: 'Work' }))
      ).toEqual({
        overrides: { rating: false, 'catalog.year': true },
        aliases: { rating: 'Score', title: 'Work' }
      });
      expect(await state(await get(bob))).toEqual({ overrides: {}, aliases: {} });
      expect((await get(bob, alice.id)).status).not.toBe(200);

      expect(
        await state(await put(alice, { kind: 'setAlias', fieldId: 'title', alias: null }))
      ).toEqual({
        overrides: { rating: false, 'catalog.year': true },
        aliases: { rating: 'Score' }
      });
      expect(
        await state(await put(alice, { kind: 'set', fieldId: 'rating', enabled: true }))
      ).toEqual({
        overrides: { rating: true, 'catalog.year': true },
        aliases: { rating: 'Score' }
      });
      expect(await state(await put(alice, first, key))).toEqual({
        overrides: { rating: true, 'catalog.year': true },
        aliases: { rating: 'Score' }
      });
      expect((await put(alice, { ...first, enabled: true }, key)).status).toBe(409);
      expect(await state(await get(alice))).toEqual({
        overrides: { rating: true, 'catalog.year': true },
        aliases: { rating: 'Score' }
      });

      const resetKey = crypto.randomUUID();
      expect(await state(await put(alice, { kind: 'reset' }, resetKey))).toEqual({
        overrides: {},
        aliases: {}
      });
      expect(
        await state(await put(alice, { kind: 'set', fieldId: 'status', enabled: false }))
      ).toEqual({ overrides: { status: false }, aliases: {} });
      expect(await state(await put(alice, { kind: 'reset' }, resetKey))).toEqual({
        overrides: { status: false },
        aliases: {}
      });
      expect(await state(await get(alice))).toEqual({ overrides: { status: false }, aliases: {} });
      expect(await state(await get(bob))).toEqual({ overrides: {}, aliases: {} });
    } finally {
      await deleteAccounts([alice, bob]);
    }
  }
);

test.skipIf(!integration)(
  'concurrent independent field updates survive and same-field replay cannot undo the winner',
  async () => {
    const account = await registerUser();
    try {
      const [first, second, third] = await Promise.all([
        put(account, { kind: 'set', fieldId: 'rating', enabled: false }),
        put(account, { kind: 'set', fieldId: 'catalog.year', enabled: true }),
        put(account, { kind: 'setAlias', fieldId: 'rating', alias: 'Score' })
      ]);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(third.status).toBe(200);
      expect(await state(await get(account))).toEqual({
        overrides: { rating: false, 'catalog.year': true },
        aliases: { rating: 'Score' }
      });

      const keyA = crypto.randomUUID();
      const keyB = crypto.randomUUID();
      const a = { kind: 'set', fieldId: 'status', enabled: false };
      const b = { kind: 'set', fieldId: 'status', enabled: true };
      const responses = await Promise.all([put(account, a, keyA), put(account, b, keyB)]);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      const winner = await state(await get(account));
      expect(typeof winner.overrides.status).toBe('boolean');
      expect(await state(await put(account, a, keyA))).toEqual(winner);
      expect(await state(await put(account, b, keyB))).toEqual(winner);
      expect(await state(await get(account))).toEqual(winner);
    } finally {
      await deleteAccounts([account]);
    }
  }
);
