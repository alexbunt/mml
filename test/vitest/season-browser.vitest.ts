import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick, type ComponentProps } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { afterEach, expect, it, vi } from 'vitest';
import type { CatalogEntry } from '../../src/lib/catalog';
import SeasonBrowser from '../../src/lib/SeasonBrowser.svelte';
import { trackEntry, type LibraryEntry } from '../../src/lib/tracking';
import type { EpisodeEntry, SeasonEntry, SeriesEntry } from '../../src/lib/tv';

const common = { year: null, poster: null, overview: '', classifications: [], references: [] };

function setup() {
  const series: SeriesEntry = {
    ...common,
    id: crypto.randomUUID(),
    format: 'series',
    title: 'Test series',
    metadata: { seriesStatus: 'ongoing' }
  };
  const catalog = new SvelteMap<string, CatalogEntry>();
  function addSeason(number: number) {
    const season: SeasonEntry = {
      ...common,
      id: crypto.randomUUID(),
      format: 'season',
      title: `Season ${number}`,
      metadata: { parentId: series.id, number }
    };
    catalog.set(season.id, season);
    return season;
  }
  function addEpisode(season: SeasonEntry, number: number) {
    const episode: EpisodeEntry = {
      ...common,
      id: crypto.randomUUID(),
      format: 'episode',
      title: `Episode ${number}`,
      metadata: { parentId: season.id, number }
    };
    catalog.set(episode.id, episode);
  }
  const season = addSeason(2);
  addEpisode(season, 1);
  const library: ComponentProps<typeof SeasonBrowser>['library'] = {
    get catalog() {
      return [series, ...catalog.values()];
    },
    itemFor: vi.fn(),
    add: vi.fn(async (entry: CatalogEntry) => {
      catalog.set(entry.id, entry);
      return { entry, library: null };
    }),
    loadSeasonEpisodes: vi.fn(),
    setEpisodeWatched: vi.fn(),
    watchEpisodeAgain: vi.fn(),
    markSeasonWatched: vi.fn()
  };

  render(SeasonBrowser, { series, library, onEditEntry: vi.fn() });
  return {
    season,
    addSeason,
    addEpisode,
    seasonNumber: screen.getByLabelText<HTMLInputElement>('Season #'),
    episodeNumber: screen.getByLabelText<HTMLInputElement>('Episode #'),
    episodeSeason: screen.getByLabelText<HTMLSelectElement>('Season')
  };
}

afterEach(cleanup);

it('keeps the season fold closed after marking the season watched', async () => {
  setup();
  const toggle = screen.getByRole('button', { name: /^Season 2/ });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await fireEvent.click(screen.getByRole('button', { name: 'Mark Season 2 watched' }));
  await vi.waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'));
  expect(screen.queryByRole('checkbox', { name: 'Mark Episode 1 watched' })).toBeNull();
});

it.each(['12', ''])('keeps manual number drafts (%j) during catalog updates', async (value) => {
  const { season, addSeason, addEpisode, seasonNumber, episodeNumber, episodeSeason } = setup();
  await fireEvent.input(seasonNumber, { target: { value } });
  await fireEvent.input(episodeNumber, { target: { value } });

  addSeason(1);
  addSeason(4);
  addEpisode(season, 5);
  await tick();

  expect(seasonNumber.value).toBe(value);
  expect(episodeSeason.value).toBe(season.id);
  expect(episodeNumber.value).toBe(value);
});

it('updates untouched defaults and uses the new season default after switching', async () => {
  const { season, addSeason, addEpisode, seasonNumber, episodeNumber, episodeSeason } = setup();
  const nextSeason = addSeason(4);
  addEpisode(nextSeason, 7);
  addEpisode(season, 5);
  await tick();

  expect(seasonNumber.value).toBe('5');
  expect(episodeNumber.value).toBe('6');
  await fireEvent.input(episodeNumber, { target: { value: '12' } });
  await fireEvent.change(episodeSeason, { target: { value: nextSeason.id } });
  expect(episodeNumber.value).toBe('8');
  await fireEvent.change(episodeSeason, { target: { value: season.id } });
  expect(episodeNumber.value).toBe('6');
});

it('returns to the catalog default after adding a season below the current maximum', async () => {
  const { seasonNumber } = setup();
  await fireEvent.click(screen.getByText('Add season or episode manually'));
  await fireEvent.input(seasonNumber, { target: { value: '1' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Add season' }));

  expect(await screen.findByRole('button', { name: 'Edit Season 1' })).toBeTruthy();
  expect(seasonNumber.value).toBe('3');
});

it('cascades watched checkmarks on Mark up to here and shows completion sheen when season finishes', async () => {
  const series: SeriesEntry = {
    ...common,
    id: crypto.randomUUID(),
    format: 'series',
    title: 'Cascade Show',
    metadata: { seriesStatus: 'ongoing' }
  };
  const season: SeasonEntry = {
    ...common,
    id: crypto.randomUUID(),
    format: 'season',
    title: 'Season 1',
    metadata: { parentId: series.id, number: 1, episodeCount: 3 }
  };
  const episodes: EpisodeEntry[] = [1, 2, 3].map((number) => ({
    ...common,
    id: crypto.randomUUID(),
    format: 'episode',
    title: `Ep ${number}`,
    metadata: { parentId: season.id, number }
  }));
  const tracked = new SvelteMap<string, LibraryEntry>();
  const markWatched = (ep: EpisodeEntry) => {
    const entry = trackEntry(ep, 1024);
    entry.tracking.status = 'completed';
    tracked.set(ep.id, entry);
  };
  const library: ComponentProps<typeof SeasonBrowser>['library'] = {
    catalog: [series, season, ...episodes],
    itemFor: (id: string) => tracked.get(id),
    add: vi.fn(),
    loadSeasonEpisodes: vi.fn(),
    setEpisodeWatched: vi.fn(async (id: string, watched: boolean) => {
      const ep = episodes.find((candidate) => candidate.id === id);
      if (!ep) return;
      if (watched) markWatched(ep);
      else tracked.delete(id);
    }),
    watchEpisodeAgain: vi.fn(),
    markSeasonWatched: vi.fn(async (_seasonId: string, upToNumber?: number) => {
      let count = 0;
      for (const ep of episodes) {
        if (upToNumber !== undefined && ep.metadata.number > upToNumber) break;
        markWatched(ep);
        count += 1;
      }
      return count;
    })
  };

  render(SeasonBrowser, { series, library, onEditEntry: vi.fn() });
  await fireEvent.click(screen.getByRole('button', { name: /^Season 1/ }));

  // Mark up to Ep 2 -> staggered cascade on Ep 1 (0ms) and Ep 2 (28ms), Ep 3 untouched.
  await fireEvent.click(screen.getByRole('button', { name: 'Mark up to Ep 2 watched' }));
  await vi.waitFor(() => {
    const ep1Row = screen.getByRole('checkbox', { name: 'Mark Ep 1 watched' }).closest('li')!;
    const ep2Row = screen.getByRole('checkbox', { name: 'Mark Ep 2 watched' }).closest('li')!;
    expect(ep1Row.classList.contains('ep-just-watched')).toBe(true);
    expect(ep2Row.classList.contains('ep-just-watched')).toBe(true);
    expect(ep1Row.style.getPropertyValue('--check-delay')).toBe('0ms');
    expect(ep2Row.style.getPropertyValue('--check-delay')).toBe('28ms');
  });
  expect(document.querySelector('.season-progress-sheen')).toBeNull();

  // Marking Ep 3 completes the season -> checkmark draws and completion sheen triggers.
  await fireEvent.click(screen.getByRole('checkbox', { name: 'Mark Ep 3 watched' }));
  await vi.waitFor(() => {
    expect(document.querySelector('.season-progress-sheen')).toBeTruthy();
  });
});
