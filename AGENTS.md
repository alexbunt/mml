# AGENTS.md

`mml` (**My Media List**) is an offline-first, self-hosted movie tracker built with Bun, SvelteKit 3 (SPA), Svelte 5, Tailwind CSS 4, Dexie (IndexedDB), Drizzle ORM, PostgreSQL 17, Better Auth, and Zod 4.

## Development & Verification Commands

The dev environment is managed with Nix `devenv` (`devenv.nix`, `devenv.yaml`).

- `devenv up` — Starts local PostgreSQL 17 (Unix socket, `PGDATABASE=mml`), generates `$DEVENV_STATE/auth-secret`, runs migrations, and launches Vite dev on `http://localhost:5173`.
- `bun run check` — Runs `svelte-kit sync`, `svelte-check`, and `tsc --noEmit -p src/service-worker`. **Run after every code change.**
- `bun test` — Runs unit tests (`bun:test`, under `test/`). **Run after every code change.**
- `bun run build` / `bun run start` — Builds and runs the production `@sveltejs/adapter-bun` bundle.
- `bun run db:generate` — Generates Drizzle SQL migrations from `src/lib/server/*-schema.ts` into `drizzle/`.
- `bun run db:migrate` — Applies `drizzle/` migrations via `scripts/migrate.ts`.

## Project Layout

- `src/routes/+page.ts`, `+page.svelte` — Client-only SPA entry (`ssr = false`) and sign-in shell.
- `src/routes/api/` — Server endpoints: `movies/+server.ts`, `search/+server.ts`, `search/[id]/+server.ts`, `session/+server.ts`.
- `src/hooks.server.ts` — Better Auth handler, API session/user guard, and `cache-control: private, no-store`.
- `src/lib/movie.ts` — Canonical Zod `movieSchema` and shared types (`Movie`, `Candidate`, `Status`, `Priority`).
- `src/lib/tracking.ts` — Pure domain helpers (`newMovie`, `changeStatus`, `queuePosition`, `today`).
- `src/lib/library.svelte.ts` — Per-user Dexie store, reactive Svelte 5 state, and bidirectional sync engine.
- `src/lib/Dashboard.svelte`, `Editor.svelte` — Main UI and add/edit modal.
- `src/lib/server/` — `db.ts` (`postgres.js` + Drizzle), `auth.ts` (Better Auth), `auth-schema.ts`, `movie-schema.ts`, `tmdb.ts`.
- `src/service-worker/index.ts` — App-shell cache (checked with its own `src/service-worker/tsconfig.json`).
- `drizzle/` & `scripts/migrate.ts` — SQL migrations and runner.
- `test/tracking.test.ts` — Domain and schema tests.

## Architecture & Invariants

Do not break these invariants when modifying code:

1. **SPA + Service Worker caching**
   - `src/routes/+page.ts` sets `export const ssr = false`.
   - `src/service-worker/index.ts` caches only `/` and static/immutable build assets—never cache `/api/*` responses.
2. **API auth & tenant isolation (`src/hooks.server.ts`)**
   - `/api/auth/*` delegates directly to `auth.handler`.
   - Every `/api/*` endpoint other than `/api/session` requires both an authenticated Better Auth session **and** an `X-MML-User` request header matching `session.user.id` (prevents cross-account writes from stale tabs/local caches). Always make client API calls via `library.request(...)`.
   - `src/lib/server/auth.ts` enforces `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` (>= 32 chars), and complete OAuth env vars at runtime only when `!building` so `bun run build` succeeds without secrets.
3. **Offline-first sync & optimistic locking (`src/lib/library.svelte.ts`, `src/routes/api/movies/+server.ts`)**
   - IndexedDB is partitioned per user (`mml-<userId>`) and sync is serialized across tabs with `navigator.locks` (`mml-sync-<userId>`).
   - Deletions are **soft deletes** (`deleted: true`) so removals sync across devices; do not hard-delete movie rows.
   - Concurrency uses an integer `version` starting at `0`. `PUT /api/movies` inserts when `version === 0` or updates where `version` matches, returning `version + 1`:
     - `409` returns the current server movie for conflict resolution.
     - `422` signals a duplicate active `tmdbId` (enforced by partial unique index `movies_user_tmdb_active_unique` on `(user_id, tmdb_id) where not deleted and tmdb_id is not null`).
     - `400` signals invalid payload.
   - Preserve the `row.pending === current.pending` guard during push so concurrent local edits made while a `PUT` is in flight are not dropped.
4. **Schema & domain rules (`src/lib/movie.ts`, `src/lib/tracking.ts`)**
   - `movieSchema` is a `z.strictObject(...)` (unknown keys fail validation). Keep `src/lib/movie.ts`, `src/lib/server/movie-schema.ts`, and `drizzle/` migrations aligned.
   - `poster` must match `https://image.tmdb.org/t/p/w500/<file>` or `null`; `rating` is `1..10` in `0.5` increments or `null`; every `history` entry must satisfy `started <= finished`.
   - Status transitions (history start/finish dates, progress reset on rewatch, progress completion) belong in `changeStatus()` in `src/lib/tracking.ts` with test coverage in `test/tracking.test.ts`.
   - Watch-queue ordering uses midpoint floats via `queuePosition()`.
5. **Database & TMDB**
   - `src/lib/server/db.ts` connects via `DATABASE_URL` when set, otherwise falls back to `PGHOST` / `PGDATABASE` Unix socket (used by `devenv`).
   - `drizzle.config.ts` discovers schemas matching `./src/lib/server/*-schema.ts`; name new schema files accordingly and generate migrations with `bun run db:generate`.
   - `src/lib/server/tmdb.ts` is server-only, requires `TMDB_TOKEN` (v4 read token), and returns `503` if unconfigured or `502` on upstream/parse errors.

## Conventions

- **Imports:** Use the `#lib/*` subpath alias (`package.json`) from routes/hooks; relative imports within `src/lib/`.
- **Svelte 5:** Use runes (`$state`, `$state.raw`, `$derived`, `$props`, `{#snippet}`) rather than legacy Svelte 4 syntax.
- **Minimalism:** Keep code compact and dependency-light. Prefer existing dependencies (`zod`, `dexie`, `drizzle-orm`, `@lucide/svelte`) over adding new packages.
- **Never commit or expose secrets:** `.env` is gitignored and blocked by Vite's `server.fs.deny` alongside `.devenv` and `.git`.
- **Docker:** `Dockerfile` runs `bun run db:migrate && exec bun ./build` and copies `scripts/`, `drizzle/`, and `src/lib/server/` into the runtime image; keep migration imports compatible with that layout.

## Agent skills

`.agents/skills/` includes the engineering and productivity skills from [mattpocock/skills at `0cf239c`](https://github.com/mattpocock/skills/tree/0cf239c83ccd814b53e8d526dd7bef0e9a49aca3). Users invoke them with `/skill:<name>`. When a vendored skill says “call the Skill tool,” use `read` on `skill://<name>` and follow the instructions in the current task.

[Agent tooling guide](docs/agents/tooling.md): choosing a Matt Pocock workflow, using local Svelte MCP, or verifying auth and offline sync with the mml skills.

### Issue tracker

GitHub Issues in `alexbunt/mml`, via `gh`. See [issue tracker](docs/agents/issue-tracker.md).

### Triage labels

Use Matt Pocock's default state labels. See [triage labels](docs/agents/triage-labels.md).

### Domain docs

Single context: root `GLOSSARY.md` and `docs/adr/`. See [domain docs](docs/agents/domain.md).
