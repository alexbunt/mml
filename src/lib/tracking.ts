import type { Movie, Candidate, Status } from './movie';

export const statuses = {
  backlog: 'Backlog',
  queued: 'Queued',
  watching: 'Watching',
  'on-hold': 'On hold',
  dropped: 'Dropped',
  completed: 'Watched'
};
export const priorities = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };

export function newMovie(data: Candidate, order: number): Movie {
  return {
    ...data,
    id: crypto.randomUUID(),
    version: 0,
    status: 'backlog',
    deleted: false,
    priority: 'normal',
    progress: 0,
    favourite: false,
    rating: null,
    notes: '',
    tags: [],
    queueOrder: order,
    history: [],
    updatedAt: new Date().toISOString()
  };
}

export function changeStatus(movie: Movie, status: Status, today: string) {
  if (movie.status === status) return;
  const last = movie.history.at(-1);
  if (status === 'watching' && (!last || last.finished)) {
    movie.history.push({ started: today, finished: null });
    if (last?.finished) movie.progress = 0;
  }
  if (status === 'completed') {
    if (last && !last.finished) last.finished = today;
    else movie.history.push({ started: null, finished: today });
    if (movie.runtime) movie.progress = movie.runtime;
  }
  movie.status = status;
}

export function today() {
  const date = new Date();
  return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function sortQueue(movies: Movie[]) {
  return [...movies].sort((a, b) => a.queueOrder - b.queueOrder || a.id.localeCompare(b.id));
}

export function queuePosition(queue: Movie[], index: number, step: -1 | 1) {
  const adjacent = queue[index + step].queueOrder;
  const other = queue[index + 2 * step]?.queueOrder;
  return other === undefined ? adjacent + step : (adjacent + other) / 2;
}

export function reorderQueue(queue: Movie[], index: number, step: -1 | 1): Movie[] {
  const target = index + step;
  if (index < 0 || target < 0 || index >= queue.length || target >= queue.length) return [];
  const adjacent = queue[target].queueOrder;
  const other = queue[index + 2 * step]?.queueOrder;
  const next = queuePosition(queue, index, step);
  const fits =
    step > 0
      ? next > adjacent && (other === undefined || next < other)
      : next < adjacent && (other === undefined || next > other);
  if (fits) return [{ ...queue[index], queueOrder: next }];
  const reordered = [...queue];
  [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
  return reordered.flatMap((movie, i) => {
    const queueOrder = (i + 1) * 1024;
    return movie.queueOrder === queueOrder ? [] : [{ ...movie, queueOrder }];
  });
}

export function comparePending(
  a: Pick<Movie, 'deleted' | 'updatedAt'>,
  b: Pick<Movie, 'deleted' | 'updatedAt'>
) {
  return (
    Number(b.deleted) - Number(a.deleted) ||
    (a.updatedAt > b.updatedAt ? 1 : a.updatedAt < b.updatedAt ? -1 : 0)
  );
}
