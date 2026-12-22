import { expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { CatalogEntry } from '../src/lib/catalog';
import type { CustomFieldDefinition, CustomFieldValue } from '../src/lib/custom-fields';
import { db } from '../src/lib/server/db';
import { catalog, catalogMutations } from '../src/lib/server/movie-schema';

const origin = process.env.MML_TEST_ORIGIN ?? 'http://localhost:5173';
const integration = process.env.MML_INTEGRATION === 'true';
type Account = { id: string; cookie: string };
type Value = { entryId: string; fieldId: string; value: CustomFieldValue; version: number };
type Snapshot = {
  definitions: (CustomFieldDefinition & { affectedEntries: number })[];
  values: Value[];
};

async function register(): Promise<Account> {
  const response = await fetch(`${origin}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Custom fields test',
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

function headers(account: Account) {
  return {
    cookie: account.cookie,
    'X-MML-User': account.id,
    origin,
    'Content-Type': 'application/json'
  };
}

function request(account: Account, body?: unknown, entryId?: string) {
  return fetch(
    `${origin}/api/custom-fields${entryId ? `?entryId=${encodeURIComponent(entryId)}` : ''}`,
    {
      method: body === undefined ? 'GET' : 'POST',
      headers: headers(account),
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }
  );
}

async function snapshot(account: Account, entryId?: string): Promise<Snapshot> {
  const response = await request(account, undefined, entryId);
  expect(response.status).toBe(200);
  return response.json();
}

async function saveEntry(
  account: Account,
  format: 'movie' | 'series' = 'movie',
  id: string = crypto.randomUUID()
) {
  const entry: CatalogEntry = {
    id,
    title: 'Custom fields boundary',
    year: 2026,
    poster: null,
    overview: '',
    classifications: [],
    references: [],
    ...(format === 'movie' ? { format, metadata: { runtime: null } } : { format, metadata: {} })
  };
  const response = await fetch(`${origin}/api/catalog`, {
    method: 'POST',
    headers: { ...headers(account), 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ entry, track: false })
  });
  expect(response.status).toBe(200);
  const result = (await response.json()) as { entry: CatalogEntry };
  return result.entry;
}

function definition(
  type: CustomFieldDefinition['type'],
  extra: object = {}
): CustomFieldDefinition {
  return {
    id: crypto.randomUUID(),
    label: 'Custom field',
    type,
    mediaTypes: null,
    version: 0,
    ...extra
  } as CustomFieldDefinition;
}

function create(field: CustomFieldDefinition) {
  return { operationId: crypto.randomUUID(), kind: 'create-definition', definition: field };
}
function update(field: CustomFieldDefinition, changes: object) {
  return {
    operationId: crypto.randomUUID(),
    kind: 'update-definition',
    definition: { ...field, ...changes },
    expectedVersion: field.version
  };
}
function set(
  entryId: string,
  field: CustomFieldDefinition,
  value: CustomFieldValue,
  expectedVersion: number | null = null
) {
  return {
    operationId: crypto.randomUUID(),
    kind: 'set-value',
    entryId,
    fieldId: field.id,
    definitionVersion: field.version,
    expectedVersion,
    value
  };
}
function withoutCount(
  field: CustomFieldDefinition & { affectedEntries: number }
): CustomFieldDefinition {
  const { affectedEntries, ...definition } = field;
  void affectedEntries;
  return definition as CustomFieldDefinition;
}
async function created(account: Account, field: CustomFieldDefinition) {
  expect((await request(account, create(field))).status).toBe(200);
  const saved = (await snapshot(account)).definitions.find((item) => item.id === field.id);
  expect(saved).toBeDefined();
  return withoutCount(saved!);
}
async function value(account: Account, entryId: string, fieldId: string) {
  return (await snapshot(account, entryId)).values.find((item) => item.fieldId === fieldId);
}

test.skipIf(!integration)(
  'validates custom field types, options, currency precision and applicability',
  async () => {
    const account = await register();
    const movie = await saveEntry(account);
    const series = await saveEntry(account, 'series');
    const option = { id: crypto.randomUUID(), label: 'Allowed' };
    const cases: {
      field: CustomFieldDefinition;
      invalid: CustomFieldValue[];
      valid: CustomFieldValue;
    }[] = [
      { field: definition('short-text'), invalid: [false, 'x'.repeat(256)], valid: 'short' },
      { field: definition('long-text'), invalid: [42, 'x'.repeat(10001)], valid: 'long' },
      { field: definition('number'), invalid: ['12', false], valid: 0 },
      { field: definition('checkbox'), invalid: ['false', 0], valid: false },
      { field: definition('date'), invalid: ['2026-02-29', '2026-13-01'], valid: '2024-02-29' },
      {
        field: definition('currency', { currency: 'USD' }),
        invalid: ['1.001', 1, '1e2'],
        valid: '0.00'
      },
      {
        field: definition('single-choice', { options: [option] }),
        invalid: [crypto.randomUUID(), [option.id]],
        valid: option.id
      },
      {
        field: definition('multiple-choice', { options: [option] }),
        invalid: [[crypto.randomUUID()], [option.id, option.id], option.id],
        valid: [option.id]
      }
    ];
    for (const { field, invalid, valid } of cases) {
      const saved = await created(account, field);
      for (const input of invalid)
        expect((await request(account, set(movie.id, saved, input))).status).toBe(400);
      expect((await request(account, set(movie.id, saved, valid))).status).toBe(200);
      expect((await value(account, movie.id, saved.id))?.value).toEqual(valid);
    }
    expect(
      (await request(account, create(definition('currency', { currency: 'NOT' })))).status
    ).toBe(400);
    expect(
      (await request(account, create(definition('single-choice', { options: [option, option] }))))
        .status
    ).toBe(400);
    const restricted = await created(account, definition('short-text', { mediaTypes: ['series'] }));
    expect((await request(account, set(movie.id, restricted, 'wrong medium'))).status).toBe(400);
    expect((await request(account, set(series.id, restricted, 'visible'))).status).toBe(200);
    const existing = await value(account, series.id, restricted.id);
    const replayable = set(series.id, restricted, 'replay', existing!.version);
    expect((await request(account, replayable)).status).toBe(200);
    const replayedValue = await value(account, series.id, restricted.id);
    expect((await request(account, update(restricted, { mediaTypes: ['movie'] }))).status).toBe(
      200
    );
    expect((await request(account, replayable)).status).toBe(409);
    expect((await snapshot(account, series.id)).values).not.toContainEqual(replayedValue);
    const narrowed = withoutCount(
      (await snapshot(account)).definitions.find((item) => item.id === restricted.id)!
    );
    expect((await request(account, update(narrowed, { mediaTypes: null }))).status).toBe(200);
    expect(await value(account, series.id, restricted.id)).toEqual(replayedValue);
  },
  20000
);

test.skipIf(!integration)(
  'preserves JSON-like strings and other values through updates and receipt replay',
  async () => {
    const account = await register();
    const movie = await saveEntry(account);
    const option = { id: crypto.randomUUID(), label: 'Choice' };
    const cases: { field: CustomFieldDefinition; values: CustomFieldValue[] }[] = [
      {
        field: definition('short-text'),
        values: ['0.00', '0', 'false', 'null', '["choice"]', '"quoted"', 'ordinary', null]
      },
      { field: definition('number'), values: [0, -12.5, null] },
      { field: definition('checkbox'), values: [false, true, null] },
      { field: definition('multiple-choice', { options: [option] }), values: [[option.id], null] }
    ];
    for (const { field, values } of cases) {
      const saved = await created(account, field);
      let version: number | null = null;
      for (const input of values) {
        const operation = set(movie.id, saved, input, version);
        const response = await request(account, operation);
        expect(response.status).toBe(200);
        const result = await response.json();
        expect(result.value.value).toEqual(input);
        expect((await value(account, movie.id, saved.id))?.value).toEqual(input);
        const replay = await request(account, operation);
        expect(replay.status).toBe(200);
        expect(await replay.json()).toEqual(result);
        version = version === null ? 0 : version + 1;
      }
    }
  },
  20000
);

test.skipIf(!integration)(
  'isolates accounts, rejects unauthorized identifiers and keeps values independent of Tracking',
  async () => {
    const [alice, bob] = await Promise.all([register(), register()]);
    const movie = await saveEntry(alice);
    const field = await created(alice, definition('short-text'));
    expect((await request(alice, set(movie.id, field, 'Alice secret'))).status).toBe(200);
    expect((await snapshot(bob)).definitions).toEqual([]);
    expect((await snapshot(bob)).values).toEqual([]);
    expect((await request(bob, set(movie.id, field, 'stolen'))).status).toBe(404);
    expect((await request(bob, update(field, { label: 'stolen' }))).status).toBe(404);
    expect(
      (
        await request(bob, {
          operationId: crypto.randomUUID(),
          kind: 'delete-definition',
          fieldId: field.id,
          expectedVersion: field.version,
          expectedAffectedEntries: 0
        })
      ).status
    ).toBe(404);
    expect((await request(alice, set(crypto.randomUUID(), field, 'missing'))).status).toBe(404);
    expect((await request(alice, undefined, crypto.randomUUID())).status).toBe(404);
    for (const unauthorized of [
      { id: '', cookie: '' },
      { id: alice.id, cookie: '' },
      { id: bob.id, cookie: alice.cookie }
    ]) {
      expect((await request(unauthorized)).status).toBe(401);
      expect((await request(unauthorized, set(movie.id, field, 'unauthorized'))).status).toBe(401);
    }
    const tracking = await fetch(`${origin}/api/tracking`, { headers: headers(alice) });
    expect(tracking.status).toBe(200);
    expect(await tracking.json()).toEqual([]);
    const shared = await fetch(`${origin}/api/catalog`, { headers: headers(bob) });
    expect(JSON.stringify(await shared.json())).not.toContain('Alice secret');
    expect((await value(alice, movie.id, field.id))?.value).toBe('Alice secret');
  },
  20000
);

test.skipIf(!integration)(
  'blocks hide values and replay; Removal cascades values',
  async () => {
    const account = await register();
    const movie = await saveEntry(account);
    const field = await created(account, definition('short-text'));
    const first = set(movie.id, field, 'retained');
    expect((await request(account, first)).status).toBe(200);
    const saved = await value(account, movie.id, field.id);
    await db.update(catalog).set({ blocked: true }).where(eq(catalog.id, movie.id));
    expect((await snapshot(account)).values).not.toContainEqual(saved);
    expect((await request(account, undefined, movie.id)).status).toBe(404);
    expect((await request(account, first)).status).toBe(404);
    expect((await request(account, set(movie.id, field, 'blocked', saved!.version))).status).toBe(
      404
    );
    await db.update(catalog).set({ blocked: false }).where(eq(catalog.id, movie.id));
    expect(await value(account, movie.id, field.id)).toEqual(saved);
    await db.delete(catalogMutations).where(eq(catalogMutations.entryId, movie.id));
    await db.delete(catalog).where(eq(catalog.id, movie.id));
    expect((await request(account, undefined, movie.id)).status).toBe(404);
    await saveEntry(account, 'movie', movie.id);
    expect(await value(account, movie.id, field.id)).toBeUndefined();
  },
  20000
);

test.skipIf(!integration)(
  'stale edits and replay cannot reverse newer values or definitions',
  async () => {
    const account = await register();
    const movie = await saveEntry(account);
    const field = await created(account, definition('short-text'));
    const first = set(movie.id, field, 'first');
    const firstResponse = await request(account, first);
    expect(firstResponse.status).toBe(200);
    const firstResult = await firstResponse.json();
    const firstValue = (await value(account, movie.id, field.id))!;
    expect((await request(account, set(movie.id, field, 'newer', firstValue.version))).status).toBe(
      200
    );
    expect((await request(account, set(movie.id, field, 'stale', firstValue.version))).status).toBe(
      409
    );
    const replay = await request(account, first);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(firstResult);
    expect((await value(account, movie.id, field.id))?.value).toBe('newer');
    const rename = update(field, { label: 'Renamed' });
    const renameResponse = await request(account, rename);
    expect(renameResponse.status).toBe(200);
    const renameResult = await renameResponse.json();
    const renamed = withoutCount(
      (await snapshot(account)).definitions.find((item) => item.id === field.id)!
    );
    expect((await request(account, update(renamed, { label: 'Newest' }))).status).toBe(200);
    expect((await request(account, update(field, { label: 'Stale' }))).status).toBe(409);
    expect(
      (
        await request(
          account,
          set(
            movie.id,
            field,
            'stale definition',
            (await value(account, movie.id, field.id))!.version
          )
        )
      ).status
    ).toBe(409);
    const replayRename = await request(account, rename);
    expect(replayRename.status).toBe(200);
    expect(await replayRename.json()).toEqual(renameResult);
    expect((await snapshot(account)).definitions.find((item) => item.id === field.id)?.label).toBe(
      'Newest'
    );
  },
  20000
);

test.skipIf(!integration)(
  'deletion requires the current count and permanently reserves field IDs',
  async () => {
    const account = await register();
    const movie = await saveEntry(account);
    const field = await created(account, definition('short-text'));
    expect((await request(account, set(movie.id, field, 'custom'))).status).toBe(200);
    const deletion = {
      operationId: crypto.randomUUID(),
      kind: 'delete-definition',
      fieldId: field.id,
      expectedVersion: field.version,
      expectedAffectedEntries: 0
    };
    expect(
      (await request(account, { ...deletion, expectedAffectedEntries: undefined })).status
    ).toBe(400);
    expect((await request(account, deletion)).status).toBe(409);
    expect((await value(account, movie.id, field.id))?.value).toBe('custom');
    const confirmed = { ...deletion, expectedAffectedEntries: 1 };
    expect((await request(account, confirmed)).status).toBe(200);
    expect((await request(account, confirmed)).status).toBe(200);
    expect((await request(account, create(field))).status).toBe(409);
    expect((await snapshot(account)).values).toEqual([]);
  },
  20000
);

test.skipIf(!integration)(
  'choice deletion preserves unaffected value receipts and scrubs removed selections',
  async () => {
    const account = await register();
    const movie = await saveEntry(account);
    const other = await saveEntry(account);
    const third = await saveEntry(account);
    const a = { id: crypto.randomUUID(), label: 'A' };
    const b = { id: crypto.randomUUID(), label: 'B' };
    const field = await created(account, definition('multiple-choice', { options: [a, b] }));
    const retained = set(movie.id, field, [b.id]);
    const removed = set(other.id, field, [a.id, b.id]);
    const removedAll = set(third.id, field, [a.id]);
    const original = await request(account, retained);
    const result = await original.json();
    expect((await request(account, removed)).status).toBe(200);
    expect((await request(account, removedAll)).status).toBe(200);
    expect((await request(account, update(field, { options: [b] }))).status).toBe(200);
    const replay = await request(account, retained);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(result);
    expect((await request(account, removed)).status).toBe(409);
    expect((await value(account, other.id, field.id))?.value).toEqual([b.id]);
    expect((await request(account, removedAll)).status).toBe(409);
    expect((await value(account, third.id, field.id))?.value).toBeNull();

    const single = await created(account, definition('single-choice', { options: [a, b] }));
    const retainedSingle = set(movie.id, single, b.id);
    const removedSingle = set(other.id, single, a.id);
    const singleResult = await (await request(account, retainedSingle)).json();
    expect((await request(account, removedSingle)).status).toBe(200);
    expect((await request(account, update(single, { options: [b] }))).status).toBe(200);
    const singleReplay = await request(account, retainedSingle);
    expect(singleReplay.status).toBe(200);
    expect(await singleReplay.json()).toEqual(singleResult);
    expect((await request(account, removedSingle)).status).toBe(409);
    expect((await value(account, movie.id, single.id))?.value).toBe(b.id);
    expect((await value(account, other.id, single.id))?.value).toBeNull();
  },
  20000
);

test.skipIf(!integration)(
  'concurrent option deletion and value editing cannot leave dangling selections',
  async () => {
    const account = await register();
    const movie = await saveEntry(account);
    const a = { id: crypto.randomUUID(), label: 'A' };
    const b = { id: crypto.randomUUID(), label: 'B' };
    const field = await created(account, definition('multiple-choice', { options: [a, b] }));
    expect((await request(account, set(movie.id, field, [a.id, b.id]))).status).toBe(200);
    const previous = (await value(account, movie.id, field.id))!;
    const [deletion, edit] = await Promise.all([
      request(account, update(field, { options: [b] })),
      request(account, set(movie.id, field, [a.id], previous.version))
    ]);
    expect(deletion.status).toBe(200);
    expect([200, 409]).toContain(edit.status);
    const current = await snapshot(account, movie.id);
    const saved = current.values.find((item) => item.fieldId === field.id);
    const currentField = current.definitions.find((item) => item.id === field.id);
    expect(currentField?.type).toBe('multiple-choice');
    if (currentField?.type !== 'multiple-choice') throw new Error('Missing choice field');
    expect(currentField.options).toEqual([b]);
    expect(
      saved?.value === null ||
        saved === undefined ||
        JSON.stringify(saved.value) === JSON.stringify([b.id])
    ).toBe(true);
  },
  20000
);
