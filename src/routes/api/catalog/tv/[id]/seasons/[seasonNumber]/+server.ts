import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { partId, type CatalogEntry } from '#lib/catalog.ts';
import {
  hasTmdbEpisodes,
  isTmdbSeason,
  sortParts,
  tmdbSeriesId,
  type EpisodeEntry,
  type SeasonEntry
} from '#lib/tv.ts';
import { catalogEntryColumns, importTmdbTvSeason } from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import { catalog } from '#lib/server/movie-schema.ts';
import { tmdb, tvSeasonDetail } from '#lib/server/tmdb.ts';

const uuidSchema = z.uuid().toLowerCase();
const positiveIntParam = /^[1-9]\d*$/;

export const POST: RequestHandler = async ({ params }) => {
  const idParsed = uuidSchema.safeParse(params.id);
  if (!idParsed.success) {
    return Response.json({ message: 'Invalid series ID.' }, { status: 400 });
  }
  if (!params.seasonNumber || !positiveIntParam.test(params.seasonNumber)) {
    return Response.json({ message: 'Invalid season number.' }, { status: 400 });
  }
  const seasonNumber = Number(params.seasonNumber);
  if (!Number.isSafeInteger(seasonNumber) || seasonNumber > 2147483647) {
    return Response.json({ message: 'Invalid season number.' }, { status: 400 });
  }

  const seriesId = idParsed.data;
  const [seriesRow] = await db
    .select(catalogEntryColumns)
    .from(catalog)
    .where(eq(catalog.id, seriesId));
  const series = seriesRow as CatalogEntry | undefined;
  if (!series || series.format !== 'series') {
    return Response.json({ message: 'Series not found.' }, { status: 404 });
  }

  const externalSeriesId = tmdbSeriesId(series);
  if (!externalSeriesId) {
    return Response.json({ message: 'Series is not linked to TMDB.' }, { status: 400 });
  }

  const seasonId = await partId(series.id, 'season', seasonNumber);
  const [seasonRow] = await db
    .select(catalogEntryColumns)
    .from(catalog)
    .where(eq(catalog.id, seasonId));
  const season = seasonRow as CatalogEntry | undefined;
  if (!season || season.format !== 'season' || season.metadata.parentId !== series.id) {
    return Response.json({ message: 'Season not found.' }, { status: 404 });
  }
  if (!isTmdbSeason(season)) {
    return Response.json({ message: 'Season is not linked to TMDB.' }, { status: 400 });
  }

  const existingEpisodes = sortParts(
    (await db
      .select(catalogEntryColumns)
      .from(catalog)
      .where(
        and(eq(catalog.parentId, seasonId), eq(catalog.format, 'episode'))
      )) as EpisodeEntry[]
  );
  if (hasTmdbEpisodes(existingEpisodes)) {
    return Response.json({ season: season as SeasonEntry, episodes: existingEpisodes });
  }

  const detail = await tmdb(`tv/${externalSeriesId}/season/${seasonNumber}`, tvSeasonDetail);
  const result = await db.transaction((tx) => importTmdbTvSeason(tx, seasonId, detail.episodes));
  return 'status' in result
    ? Response.json({ message: result.message }, { status: result.status })
    : Response.json(result);
};
