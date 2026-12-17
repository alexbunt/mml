import { z } from 'zod';

const statusSchema = z.enum(['backlog', 'queued', 'watching', 'on-hold', 'dropped', 'completed']);
const prioritySchema = z.enum(['low', 'normal', 'high', 'urgent']);
const day = z.iso.date().nullable();

export const posterPattern = /^https:\/\/image\.tmdb\.org\/t\/p\/w500\/[\w-]+\.[\w-]+$/;

export const catalogEntrySchema = z.strictObject({
  id: z.uuid(),
  title: z.string().trim().min(1).max(500),
  year: z.int().min(1800).max(9999).nullable(),
  tmdbId: z.int32().positive().nullable(),
  poster: z.string().regex(posterPattern).nullable(),
  overview: z.string().max(20000),
  runtime: z.int32().positive().nullable()
});

export const movieInputSchema = z.strictObject({
  ...catalogEntrySchema.shape,
  version: z.int32().nonnegative(),
  deleted: z.boolean(),
  status: statusSchema,
  priority: prioritySchema,
  rating: z.number().min(1).max(10).multipleOf(0.5).nullable(),
  favourite: z.boolean(),
  notes: z.string().max(20000),
  tags: z.array(z.string().trim().min(1).max(80)).max(100),
  progress: z.int32().nonnegative(),
  queueOrder: z.number(),
  history: z
    .array(
      z
        .strictObject({ started: day, finished: day })
        .refine(
          ({ started, finished }) => !started || !finished || started <= finished,
          'Finish date must not precede start date.'
        )
    )
    .max(1000),
  updatedAt: z.iso.datetime()
});

export const movieSchema = movieInputSchema.refine(
  ({ runtime, progress }) => runtime === null || progress <= runtime,
  { path: ['progress'], message: 'Progress exceeds runtime.' }
);

export type Movie = z.infer<typeof movieSchema>;
export type Candidate = Pick<
  Movie,
  'title' | 'year' | 'tmdbId' | 'poster' | 'overview' | 'runtime'
>;
export type CatalogEntry = Candidate & { id: string };
export type Status = z.infer<typeof statusSchema>;
export type Priority = z.infer<typeof prioritySchema>;
