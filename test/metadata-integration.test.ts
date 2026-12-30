import { expect, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { POST as metadataAdmin } from '../src/routes/api/admin/metadata/+server';
import {
  DELETE as revertCorrection,
  PATCH as patchCorrection
} from '../src/routes/api/admin/catalog/[id]/correction/+server';
import { GET as metadataGet } from '../src/routes/api/metadata/+server';
import {
  catalogBaseColumns,
  catalogEntryColumns,
  hydrateCatalogEntries
} from '../src/lib/server/catalog';
import { db } from '../src/lib/server/db';
import { catalog, tracking } from '../src/lib/server/movie-schema';
import { administration, user } from '../src/lib/server/auth-schema';
import {
  metadataIdentities as identities,
  metadataSources as sources,
  metadataRelationships as relationships,
  metadataRedirects as redirects,
  metadataRejections as rejections
} from '../src/lib/server/metadata-schema';
import {
  detachMetadataSource,
  importMetadata,
  lockMetadata,
  mergeMetadata,
  normalizeMetadataName,
  type MetadataSource
} from '../src/lib/server/metadata';

test('normalization preserves punctuation and accents', () => {
  expect(normalizeMetadataName('  ALIEN   The  ')).toBe('alien');
  expect(normalizeMetadataName('Alien, The')).toBe('alien,');
  expect(normalizeMetadataName('Élite')).not.toBe(normalizeMetadataName('Elite'));
});

test.skipIf(process.env.MML_INTEGRATION !== 'true')(
  'concurrent reconciliation, roles, merge, detach and refresh retain provenance',
  async () => {
    const token = crypto.randomUUID();
    const entries = [crypto.randomUUID(), crypto.randomUUID()];
    const provider = `metadata-test-${token}`;
    const ref = (externalId: string, name: string, suffix = ''): MetadataSource => ({
      type: 'person',
      provider: provider + suffix,
      scope: 'person',
      externalId,
      name,
      relationships: [
        { role: 'cast', detail: 'Hero' },
        { role: 'crew', detail: 'Director' }
      ]
    });
    const identityIds = new Set<string>();
    const ordinaryId = `${token}-ordinary`;
    let bootstrapped = false;
    try {
      await db.insert(catalog).values(
        entries.map((id) => ({
          id,
          format: 'movie' as const,
          title: token,
          year: null,
          poster: null,
          overview: '',
          classifications: [],
          metadata: { runtime: null }
        }))
      );
      await db.transaction(async (tx) => {
        const [state] = await tx.select().from(administration).for('update');
        bootstrapped = state.bootstrapPending;
        await tx
          .insert(user)
          .values({ id: token, name: token, email: `${token}@example.test`, admin: true });
        await tx
          .insert(user)
          .values({ id: ordinaryId, name: ordinaryId, email: `${ordinaryId}@example.test` });
      });
      await db.insert(tracking).values({
        userId: token,
        entryId: entries[0],
        version: 1,
        deleted: false,
        status: 'backlog',
        priority: 'normal',
        rating: null,
        favourite: false,
        review: 'private',
        tags: [],
        progress: { format: 'movie', minutes: 0 },
        queueOrder: 0,
        history: [],
        updatedAt: new Date().toISOString()
      });
      const first = ref('1', `${token} The`);
      await Promise.all(Array.from({ length: 8 }, () => importMetadata(entries[0], [first])));
      let rows = await db.select().from(sources).where(eq(sources.provider, provider));
      expect(rows).toHaveLength(1);
      identityIds.add(rows[0].identityId);
      const rename = (actor: string, name: string | null) =>
        metadataAdmin({
          locals: { user: { id: actor } },
          request: new Request('http://localhost/api/admin/metadata', {
            method: 'POST',
            body: JSON.stringify({ action: 'rename', id: rows[0].identityId, name })
          })
        } as unknown as Parameters<typeof metadataAdmin>[0]);
      expect((await rename(ordinaryId, 'Forbidden')).status).toBe(403);
      expect(
        (await db.select().from(identities).where(eq(identities.id, rows[0].identityId)))[0]
          .overrideName
      ).toBeNull();
      expect((await rename(token, 'Curated')).status).toBe(200);
      expect(
        (await db.select().from(identities).where(eq(identities.id, rows[0].identityId)))[0]
          .overrideName
      ).toBe('Curated');
      expect((await rename(token, null)).status).toBe(200);
      const response = await metadataGet({
        url: new URL(`http://localhost/api/metadata?entryId=${entries[0]}`)
      } as Parameters<typeof metadataGet>[0]);
      expect(
        ((await response.json()) as { identities: { name: string; overrideName: string | null }[] })
          .identities
      ).toMatchObject([{ name: `${token} The`, overrideName: null }]);
      expect(
        await db.select().from(relationships).where(eq(relationships.sourceId, rows[0].id))
      ).toHaveLength(2);
      await importMetadata(entries[1], [ref('2', token, '-other')]);
      let other = (
        await db
          .select()
          .from(sources)
          .where(eq(sources.provider, provider + '-other'))
      )[0];
      expect(other.identityId).toBe(rows[0].identityId);
      const original = rows[0].identityId;
      const detached = await db.transaction(async (tx) => {
        await lockMetadata(tx);
        return detachMetadataSource(tx, original, other.id);
      });
      expect(detached).toBeTruthy();
      identityIds.add(detached!);
      await importMetadata(entries[1], [ref('2', token, '-other')]);
      other = (await db.select().from(sources).where(eq(sources.id, other.id)))[0];
      expect(other.identityId).toBe(detached!);
      expect(
        await db.select().from(relationships).where(eq(relationships.sourceId, other.id))
      ).toHaveLength(2);
      expect(
        await db.select().from(rejections).where(eq(rejections.sourceId, other.id))
      ).toHaveLength(1);
      await importMetadata(entries[0], [ref('3', token, '-third')]);
      const third = (
        await db
          .select()
          .from(sources)
          .where(eq(sources.provider, provider + '-third'))
      )[0];
      identityIds.add(third.identityId);
      expect([original, detached!]).not.toContain(third.identityId);
      await db.update(identities).set({ overrideName: 'First' }).where(eq(identities.id, original));
      await db
        .update(identities)
        .set({ overrideName: 'Second' })
        .where(eq(identities.id, detached!));
      expect(
        await db.transaction(async (tx) => {
          await lockMetadata(tx);
          return mergeMetadata(tx, original, detached!, undefined);
        })
      ).toBe('conflict');
      expect(
        await db.transaction(async (tx) => {
          await lockMetadata(tx);
          return mergeMetadata(tx, original, detached!, 'Selected');
        })
      ).toBe('ok');
      expect(
        (await db.select().from(redirects).where(eq(redirects.aliasId, detached!)))[0].identityId
      ).toBe(original);
      expect(
        (await db.select().from(identities).where(eq(identities.id, original)))[0].overrideName
      ).toBe('Selected');
      expect(
        (await db.select().from(catalog).where(inArray(catalog.id, entries)))
          .map((r) => r.id)
          .sort()
      ).toEqual([...entries].sort());
      expect(
        (await db.select().from(tracking).where(eq(tracking.userId, token))).map((r) => ({
          entryId: r.entryId,
          review: r.review
        }))
      ).toEqual([{ entryId: entries[0], review: 'private' }]);
      await importMetadata(entries[0], [
        ref('4', `${token}-homonym`),
        ref('5', `${token}-homonym`)
      ]);
      rows = (await db.select().from(sources).where(eq(sources.provider, provider))).filter((s) =>
        ['4', '5'].includes(s.externalId)
      );
      rows.forEach((r) => identityIds.add(r.identityId));
      expect(rows).toHaveLength(2);
      expect(rows[0].identityId).not.toBe(rows[1].identityId);

      // Shared classification identities surface in both hydrated and single-entry catalog reads,
      // bump catalog.revision on import/rename, and respect explicit catalog corrections.
      const sciFiName = `${token}-sci-fi`;
      const adventureName = `${token}-adventure`;
      const renamedSciFi = `${token}-scifi-curated`;
      const beforeRev = (
        await db
          .select({ revision: catalog.revision })
          .from(catalog)
          .where(eq(catalog.id, entries[1]))
      )[0].revision;
      await importMetadata(entries[1], [
        {
          type: 'classification',
          provider,
          scope: 'movie-genre',
          externalId: '878',
          name: sciFiName,
          relationships: [{ role: 'genre' }]
        },
        {
          type: 'classification',
          provider,
          scope: 'movie-genre',
          externalId: '12',
          name: adventureName,
          relationships: [{ role: 'genre' }]
        }
      ]);
      const genreSources = await db.select().from(sources).where(eq(sources.provider, provider));
      const sciFi = genreSources.find((s) => s.externalId === '878')!;
      const adventure = genreSources.find((s) => s.externalId === '12')!;
      identityIds.add(sciFi.identityId);
      identityIds.add(adventure.identityId);
      const afterImportRev = (
        await db
          .select({ revision: catalog.revision })
          .from(catalog)
          .where(eq(catalog.id, entries[1]))
      )[0].revision;
      expect(afterImportRev).toBeGreaterThan(beforeRev);

      const [singleEntry] = await db
        .select(catalogEntryColumns)
        .from(catalog)
        .where(eq(catalog.id, entries[1]));
      const [hydratedEntry] = await hydrateCatalogEntries(
        db,
        await db.select(catalogBaseColumns).from(catalog).where(eq(catalog.id, entries[1]))
      );
      expect(singleEntry.classifications).toEqual([sciFiName, adventureName]);
      expect(hydratedEntry.classifications).toEqual([sciFiName, adventureName]);

      expect(
        (
          await metadataAdmin({
            locals: { user: { id: token } },
            request: new Request('http://localhost/api/admin/metadata', {
              method: 'POST',
              body: JSON.stringify({ action: 'rename', id: sciFi.identityId, name: renamedSciFi })
            })
          } as unknown as Parameters<typeof metadataAdmin>[0])
        ).status
      ).toBe(200);
      const afterRenameRev = (
        await db
          .select({ revision: catalog.revision })
          .from(catalog)
          .where(eq(catalog.id, entries[1]))
      )[0].revision;
      expect(afterRenameRev).toBeGreaterThan(afterImportRev);
      const [renamedSingle] = await db
        .select(catalogEntryColumns)
        .from(catalog)
        .where(eq(catalog.id, entries[1]));
      const [renamedHydrated] = await hydrateCatalogEntries(
        db,
        await db.select(catalogBaseColumns).from(catalog).where(eq(catalog.id, entries[1]))
      );
      expect(renamedSingle.classifications).toEqual([renamedSciFi, adventureName]);
      expect(renamedHydrated.classifications).toEqual([renamedSciFi, adventureName]);

      const overridden = await patchCorrection({
        locals: { user: { id: token } },
        params: { id: entries[1] },
        request: new Request('http://localhost/api/admin/catalog/test/correction', {
          method: 'PATCH',
          body: JSON.stringify({ classifications: ['Curated Only'] })
        })
      } as unknown as Parameters<typeof patchCorrection>[0]);
      expect(overridden.status).toBe(200);
      expect(await overridden.json()).toMatchObject({
        entry: { classifications: ['Curated Only'] }
      });
      const [overriddenHydrated] = await hydrateCatalogEntries(
        db,
        await db.select(catalogBaseColumns).from(catalog).where(eq(catalog.id, entries[1]))
      );
      expect(overriddenHydrated.classifications).toEqual(['Curated Only']);

      const reverted = await revertCorrection({
        locals: { user: { id: token } },
        params: { id: entries[1] },
        request: new Request('http://localhost/api/admin/catalog/test/correction', {
          method: 'DELETE'
        })
      } as unknown as Parameters<typeof revertCorrection>[0]);
      expect(reverted.status).toBe(200);
      expect(await reverted.json()).toMatchObject({
        entry: { classifications: [renamedSciFi, adventureName] }
      });
    } finally {
      const own = await db
        .select({ id: sources.id, identityId: sources.identityId })
        .from(sources)
        .where(inArray(sources.provider, [provider, provider + '-other', provider + '-third']));
      own.forEach((r) => identityIds.add(r.identityId));
      if (own.length) {
        const ids = own.map((r) => r.id);
        await db.delete(rejections).where(inArray(rejections.sourceId, ids));
        await db.delete(relationships).where(inArray(relationships.sourceId, ids));
        await db.delete(sources).where(inArray(sources.id, ids));
      }
      if (identityIds.size) {
        await db.delete(redirects).where(inArray(redirects.identityId, [...identityIds]));
        await db.delete(identities).where(inArray(identities.id, [...identityIds]));
      }
      await db.transaction(async (tx) => {
        await tx.select().from(administration).for('update');
        const users = await tx.select({ id: user.id }).from(user);
        const restoreBootstrap =
          bootstrapped && users.every((row) => row.id === token || row.id === ordinaryId);
        if (restoreBootstrap) await tx.update(administration).set({ administratorCount: 2 });
        await tx.delete(user).where(inArray(user.id, [token, ordinaryId]));
        if (restoreBootstrap)
          await tx.update(administration).set({ administratorCount: null, bootstrapPending: true });
      });
      await db.delete(catalog).where(inArray(catalog.id, entries));
    }
  }
);
