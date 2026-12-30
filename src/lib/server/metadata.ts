import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, lockAdvisory, type DbTransaction } from './db';
import { catalog } from './movie-schema';
import {
  metadataIdentities as identities,
  metadataSources as sources,
  metadataRelationships as relationships,
  metadataRejections as rejections,
  metadataRedirects as redirects
} from './metadata-schema';

export const metadataTypes = [
  'person',
  'company',
  'classification',
  'franchise',
  'media_series',
  'platform',
  'game_mode',
  'player_perspective'
] as const;
const nonempty = z.string().trim().min(1);
export const metadataImagePattern =
  /^https:\/\/image\.tmdb\.org\/t\/p\/(?:w185|w300|w500)\/[\w-]+\.[\w-]+$/;
const roles: Record<(typeof metadataTypes)[number], readonly string[]> = {
  person: ['cast', 'crew'],
  company: ['production_company', 'developer', 'publisher'],
  classification: ['genre', 'theme'],
  franchise: ['franchise'],
  media_series: ['series'],
  platform: ['platform'],
  game_mode: ['game_mode'],
  player_perspective: ['player_perspective']
};
export const metadataSourceSchema = z
  .strictObject({
    type: z.enum(metadataTypes),
    provider: nonempty,
    scope: nonempty,
    externalId: nonempty,
    name: nonempty,
    image: z
      .string()
      .refine((url) => metadataImagePattern.test(url), 'Invalid image URL.')
      .nullable()
      .optional(),
    aliases: z.array(nonempty).optional(),
    relationships: z.array(z.strictObject({ role: nonempty, detail: z.string().optional() }))
  })
  .refine(
    (record) => record.relationships.every((r) => roles[record.type].includes(r.role)),
    'Invalid relationship role for identity type.'
  );
export type MetadataSource = z.input<typeof metadataSourceSchema>;
export type MetadataScope = { provider: string; scope: string };

export function normalizeMetadataName(name: string) {
  return name
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/\s+(the|an|a)$/iu, '')
    .toLowerCase();
}

// A single transaction lock also serializes admin operations with imports. Metadata never
// participates in the transaction that creates catalog entries or tracking.
export const lockMetadata = (tx: DbTransaction) => lockAdvisory(tx, 'shared-metadata');

export async function importMetadata(
  entryId: string,
  input: MetadataSource[],
  requestedScopes: MetadataScope[] = [],
  guard?: (tx: DbTransaction) => Promise<boolean>
) {
  const records = z.array(metadataSourceSchema).parse(input);
  let touchedClassifications = records.some((record) => record.type === 'classification');
  const imported = await db.transaction(async (tx) => {
    if (guard && !(await guard(tx))) return false;
    await lockMetadata(tx);
    const scopes = [
      ...requestedScopes,
      ...records.map(({ provider, scope }) => ({ provider, scope }))
    ];
    for (const { provider, scope } of scopes.filter(
      (s, i) => scopes.findIndex((x) => x.provider === s.provider && x.scope === s.scope) === i
    )) {
      const old = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(and(eq(sources.provider, provider), eq(sources.scope, scope)));
      if (old.length) {
        const deleted = await tx
          .delete(relationships)
          .where(
            and(
              eq(relationships.entryId, entryId),
              inArray(
                relationships.sourceId,
                old.map((s) => s.id)
              )
            )
          )
          .returning({ type: relationships.type });
        if (deleted.some((row) => row.type === 'classification')) touchedClassifications = true;
      }
    }
    for (const record of records) {
      const [existing] = await tx
        .select()
        .from(sources)
        .where(
          and(
            eq(sources.type, record.type),
            eq(sources.provider, record.provider),
            eq(sources.scope, record.scope),
            eq(sources.externalId, record.externalId)
          )
        );
      let sourceId: string;
      if (existing) {
        sourceId = existing.id;
        const aliases = [
          ...new Set([
            ...existing.aliases,
            ...(existing.name === record.name ? [] : [existing.name]),
            ...(record.aliases ?? [])
          ])
        ];
        await tx
          .update(sources)
          .set({
            name: record.name,
            aliases,
            ...(record.image !== undefined ? { image: record.image } : {})
          })
          .where(eq(sources.id, sourceId));
      } else {
        const all = await tx.select().from(sources).where(eq(sources.type, record.type));
        const matching = new Set(
          all
            .filter((s) => normalizeMetadataName(s.name) === normalizeMetadataName(record.name))
            .map((s) => s.identityId)
        );
        const eligible = [...matching].filter(
          (id) => !all.some((s) => s.identityId === id && s.provider === record.provider)
        );
        // Ambiguity includes same-provider homonyms; filtering them out must not turn
        // an ambiguous name into an apparently unique match.
        let identityId = matching.size === 1 && eligible.length === 1 ? eligible[0] : undefined;
        if (!identityId)
          [identityId] = (
            await tx
              .insert(identities)
              .values({ type: record.type })
              .returning({ id: identities.id })
          ).map((r) => r.id);
        [sourceId] = (
          await tx
            .insert(sources)
            .values({
              identityId,
              type: record.type,
              provider: record.provider,
              scope: record.scope,
              externalId: record.externalId,
              name: record.name,
              image: record.image ?? null,
              aliases: record.aliases ?? []
            })
            .returning({ id: sources.id })
        ).map((r) => r.id);
      }
      if (record.relationships.length)
        await tx
          .insert(relationships)
          .values(
            record.relationships.map((r) => ({
              sourceId,
              type: record.type,
              entryId,
              role: r.role,
              detail: r.detail ?? ''
            }))
          )
          .onConflictDoNothing();
    }
    return true;
  });
  if (imported && touchedClassifications) {
    // Bump outside the shared-metadata transaction so lock ordering never inverts with catalog locks.
    await db
      .update(catalog)
      .set({ revision: sql`${catalog.revision} + 1` })
      .where(eq(catalog.id, entryId));
  }
  return imported;
}

export async function resolveMetadataId(tx: DbTransaction, id: string) {
  const [redirect] = await tx.select().from(redirects).where(eq(redirects.aliasId, id));
  return redirect?.identityId ?? id;
}

export async function detachMetadataSource(
  tx: DbTransaction,
  identityId: string,
  sourceId: string
) {
  const members = await tx.select().from(sources).where(eq(sources.identityId, identityId));
  const source = members.find((s) => s.id === sourceId);
  if (!source || members.length < 2) return null;
  const [created] = await tx.insert(identities).values({ type: source.type }).returning();
  await tx
    .update(sources)
    .set({ identityId: created.id, linkedAt: new Date() })
    .where(eq(sources.id, sourceId));
  const others = members.filter((s) => s.id !== sourceId);
  await tx
    .insert(rejections)
    .values(
      others.flatMap((other) => [
        { sourceId, rejectedSourceId: other.id },
        { sourceId: other.id, rejectedSourceId: sourceId }
      ])
    )
    .onConflictDoNothing();
  return created.id;
}

export async function mergeMetadata(
  tx: DbTransaction,
  targetId: string,
  sourceId: string,
  name: string | null | undefined
) {
  const rows = await tx
    .select()
    .from(identities)
    .where(inArray(identities.id, [targetId, sourceId]));
  const target = rows.find((r) => r.id === targetId),
    source = rows.find((r) => r.id === sourceId);
  if (!target || !source || targetId === sourceId) return 'missing' as const;
  if (target.type !== source.type) return 'type' as const;
  if (
    target.overrideName &&
    source.overrideName &&
    target.overrideName !== source.overrideName &&
    name === undefined
  )
    return 'conflict' as const;
  const mergedName = name !== undefined ? name : (target.overrideName ?? source.overrideName);
  await tx.update(identities).set({ overrideName: mergedName }).where(eq(identities.id, targetId));
  const sourceMembers = await tx
    .select({ id: sources.id })
    .from(sources)
    .where(eq(sources.identityId, sourceId));
  const targetMembers = await tx
    .select({ id: sources.id })
    .from(sources)
    .where(eq(sources.identityId, targetId));
  for (const a of sourceMembers)
    for (const b of targetMembers)
      await tx
        .delete(rejections)
        .where(
          or(
            and(eq(rejections.sourceId, a.id), eq(rejections.rejectedSourceId, b.id)),
            and(eq(rejections.sourceId, b.id), eq(rejections.rejectedSourceId, a.id))
          )
        );
  await tx.update(sources).set({ identityId: targetId }).where(eq(sources.identityId, sourceId));
  await tx
    .update(redirects)
    .set({ identityId: targetId })
    .where(eq(redirects.identityId, sourceId));
  await tx.insert(redirects).values({ aliasId: sourceId, identityId: targetId });
  await tx.delete(identities).where(eq(identities.id, sourceId));
  return 'ok' as const;
}
