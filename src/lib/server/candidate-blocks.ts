import { and, eq, or, sql } from 'drizzle-orm';
import type { CatalogCandidate, ProviderReference } from '../catalog';
import { candidateBlocks } from './candidate-blocks-schema';
import type { DbExecutor } from './db';
import { catalog, catalogReferences } from './movie-schema';
import { unblockedCatalogCondition } from './catalog-visibility';

export function normalizeCandidateTitle(title: string) {
  return title.trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function referenceCondition(references: readonly ProviderReference[]) {
  return or(
    ...references.map((ref) =>
      and(
        eq(candidateBlocks.provider, ref.provider),
        eq(candidateBlocks.mediaType, ref.mediaType),
        eq(candidateBlocks.externalId, ref.externalId)
      )
    )
  );
}

export async function isCandidateBlocked(
  tx: DbExecutor,
  candidate: Pick<CatalogCandidate, 'references' | 'title' | 'year'>
) {
  const conditions = [];
  if (candidate.references.length) conditions.push(referenceCondition(candidate.references));
  else if (candidate.year !== null)
    conditions.push(
      and(
        eq(candidateBlocks.normalizedTitle, normalizeCandidateTitle(candidate.title)),
        eq(candidateBlocks.year, candidate.year),
        eq(candidateBlocks.allowManual, false)
      )
    );
  if (!conditions.length) return false;
  const [blocked] = await tx
    .select({ provider: candidateBlocks.provider })
    .from(candidateBlocks)
    .where(or(...conditions))
    .limit(1);
  return Boolean(blocked);
}

export async function isReferenceBlocked(tx: DbExecutor, reference: ProviderReference) {
  const condition = and(
    eq(catalogReferences.provider, reference.provider),
    eq(catalogReferences.mediaType, reference.mediaType),
    eq(catalogReferences.externalId, reference.externalId)
  );
  const [candidate] = await tx
    .select({ provider: candidateBlocks.provider })
    .from(candidateBlocks)
    .where(referenceCondition([reference]))
    .limit(1);
  if (candidate) return true;
  const [hidden] = await tx
    .select({ id: catalog.id })
    .from(catalogReferences)
    .innerJoin(catalog, eq(catalog.id, catalogReferences.catalogId))
    .where(and(condition, sql`not (${unblockedCatalogCondition})`))
    .limit(1);
  return Boolean(hidden);
}

export async function filterBlockedCandidates(tx: DbExecutor, candidates: CatalogCandidate[]) {
  if (!candidates.length) return candidates;
  const references = candidates.flatMap((candidate) => candidate.references);
  if (!references.length) return candidates;
  const blocks = await tx
    .select({
      provider: candidateBlocks.provider,
      mediaType: candidateBlocks.mediaType,
      externalId: candidateBlocks.externalId
    })
    .from(candidateBlocks)
    .where(referenceCondition(references));
  const hidden = await tx
    .select({
      provider: catalogReferences.provider,
      mediaType: catalogReferences.mediaType,
      externalId: catalogReferences.externalId
    })
    .from(catalogReferences)
    .innerJoin(catalog, eq(catalog.id, catalogReferences.catalogId))
    .where(
      and(
        sql`not (${unblockedCatalogCondition})`,
        or(
          ...references.map((ref) =>
            and(
              eq(catalogReferences.provider, ref.provider),
              eq(catalogReferences.mediaType, ref.mediaType),
              eq(catalogReferences.externalId, ref.externalId)
            )
          )
        )
      )
    );
  const keys = new Set(
    [...blocks, ...hidden].map((ref) =>
      JSON.stringify([ref.provider, ref.mediaType, ref.externalId])
    )
  );
  return candidates.filter(
    (candidate) =>
      !candidate.references.some((ref) =>
        keys.has(JSON.stringify([ref.provider, ref.mediaType, ref.externalId]))
      )
  );
}
