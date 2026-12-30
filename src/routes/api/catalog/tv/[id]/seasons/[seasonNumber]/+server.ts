import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { partId, type CatalogEntry } from '#lib/catalog.ts';
import {
  seasonEpisodesLoaded,
  isTmdbSeason,
  sortParts,
  tmdbSeriesId,
  type EpisodeEntry
} from '#lib/tv.ts';
import { jsonError, uuidSchema } from '#lib/server/api.ts';
import {
  catalogBaseColumns,
  catalogEntryColumns,
  hydrateCatalogEntries
} from '#lib/server/catalog.ts';
import { accessibleEntry, unblockedCatalogCondition } from '#lib/server/catalog-visibility.ts';
import { db } from '#lib/server/db.ts';
import { catalog } from '#lib/server/movie-schema.ts';
import { loadAndImportTmdbSeason } from '#lib/server/tmdb-season-handler.ts';

const seasonNumberParam = /^(0|[1-9]\d*)$/;

export const POST: RequestHandler = async ({ params }) => {
  const idParsed = uuidSchema.safeParse(params.id);
  if (!idParsed.success) return jsonError('Invalid series ID.', 400);
  if (!params.seasonNumber || !seasonNumberParam.test(params.seasonNumber))
    return jsonError('Invalid season number.', 400);
  const seasonNumber = Number(params.seasonNumber);
  if (!Number.isSafeInteger(seasonNumber) || seasonNumber > 2147483647)
    return jsonError('Invalid season number.', 400);

  const seriesId = idParsed.data;
  const seasonId = await partId(seriesId, 'season', seasonNumber);
  const lookup = await db.transaction(async (tx) => {
    if (!(await accessibleEntry(tx, seriesId))) return { kind: 'missing-series' as const };
    const [seriesRow] = await tx
      .select(catalogEntryColumns)
      .from(catalog)
      .where(eq(catalog.id, seriesId));
    const series = seriesRow as CatalogEntry | undefined;
    if (!series || series.format !== 'series') return { kind: 'missing-series' as const };

    const externalSeriesId = tmdbSeriesId(series);
    if (!externalSeriesId) return { kind: 'unlinked-series' as const };

    if (!(await accessibleEntry(tx, seasonId))) return { kind: 'missing-season' as const };
    const [seasonRow] = await tx
      .select(catalogEntryColumns)
      .from(catalog)
      .where(eq(catalog.id, seasonId));
    const season = seasonRow as CatalogEntry | undefined;
    if (!season || season.format !== 'season' || season.metadata.parentId !== series.id)
      return { kind: 'missing-season' as const };
    if (!isTmdbSeason(season)) return { kind: 'unlinked-season' as const };

    const existingEpisodeRows = await tx
      .select(catalogBaseColumns)
      .from(catalog)
      .where(
        and(
          eq(catalog.parentId, seasonId),
          eq(catalog.format, 'episode'),
          unblockedCatalogCondition
        )
      );
    const existingEpisodes = sortParts(
      (await hydrateCatalogEntries(tx, existingEpisodeRows)) as EpisodeEntry[]
    );
    return { kind: 'ok' as const, externalSeriesId, season, existingEpisodes };
  });

  if (lookup.kind === 'missing-series') return jsonError('Series not found.', 404);
  if (lookup.kind === 'unlinked-series') return jsonError('Series is not linked to TMDB.', 400);
  if (lookup.kind === 'missing-season') return jsonError('Season not found.', 404);
  if (lookup.kind === 'unlinked-season') return jsonError('Season is not linked to TMDB.', 400);

  if (seasonEpisodesLoaded(lookup.season, lookup.existingEpisodes)) {
    return Response.json({ season: lookup.season, episodes: lookup.existingEpisodes });
  }

  const outcome = await loadAndImportTmdbSeason(seasonId, lookup.externalSeriesId, seasonNumber);
  if (!outcome.ok) return jsonError(outcome.message, outcome.status);
  return Response.json({ season: outcome.season, episodes: outcome.episodes });
};
