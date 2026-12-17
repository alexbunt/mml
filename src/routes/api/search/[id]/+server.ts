import { error, type RequestHandler } from '@sveltejs/kit';
import { film, tmdb } from '#lib/server/tmdb.ts';

export const GET: RequestHandler = async ({ params }) => {
  if (!params.id || !/^\d+$/.test(params.id)) error(400, 'Invalid movie ID.');
  return Response.json(await tmdb('movie/' + params.id, film));
};
