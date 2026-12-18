<p align="center">
  <img src="static/mark.svg" alt="mml logo" width="64" height="64" />
</p>

<h1 align="center">mml — My Media List</h1>

<p align="center">
  An offline-first, self-hosted tracker for movies and TV, with a personal library, watch queue, ratings, and viewing history.
</p>

<p align="center">
  <a href="https://github.com/alexbunt/mml/actions/workflows/ci.yml">
    <img src="https://github.com/alexbunt/mml/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/alexbunt/mml/actions/workflows/security.yml">
    <img src="https://github.com/alexbunt/mml/actions/workflows/security.yml/badge.svg" alt="Security" />
  </a>
  <a href="https://github.com/alexbunt/mml/actions/workflows/playwright.yml">
    <img src="https://github.com/alexbunt/mml/actions/workflows/playwright.yml/badge.svg" alt="Playwright E2E" />
  </a>
  <a href="https://github.com/alexbunt/mml/actions/workflows/vitest.yml">
    <img src="https://github.com/alexbunt/mml/actions/workflows/vitest.yml/badge.svg" alt="Vitest" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg" alt="License: AGPL-3.0-only" />
  </a>
  <img src="https://img.shields.io/badge/runtime-Bun-f472b6.svg" alt="Runtime: Bun" />
  <img src="https://img.shields.io/badge/SvelteKit-3%20%2F%20Svelte%205-ff3e00.svg" alt="SvelteKit 3 / Svelte 5" />
  <img src="https://img.shields.io/badge/PostgreSQL-17-336791.svg" alt="PostgreSQL 17" />
</p>

---

## Features

- **Offline-first PWA & sync**: Local per-user IndexedDB storage (`Dexie`) and an app-shell Service Worker let you browse, add, edit, reorder, and delete entries offline. Changes sync automatically on reconnect with idempotent retries, ETag conditional fetches, soft-deletes, cross-tab locking (`navigator.locks`), and interactive conflict resolution (_Keep local_ vs. _Use server_).
- **Movie and TV tracking**: Track titles across `Backlog`, `Queued`, `Watching` (with runtime progress bars and a _Continue watching_ shelf), `On hold`, `Dropped`, and `Watched`. Record half-step ratings (`1.0`–`10.0`), favourites, custom tags, private notes, and repeat viewings with start/finish dates. Browse TV seasons, track individual episodes, and see what to watch next.
- **Ordered watch queue**: Reorder queued titles; your saved order is available on other devices.
- **Shared media catalog**: Find titles already on your instance, import titles using optional TMDB search, or add titles manually. Each account tracks its own library.
- **Flexible self-hosted auth**: Powered by Better Auth with email/password login, GitHub OAuth, and generic OpenID Connect (OIDC), registration controls, explicit account linking, encrypted OAuth tokens, and strict `X-MML-User` tenant isolation.
- **Data portability**: Export your full library to JSON (`mml-library.json`) in one click.

## Using the catalog

Open **Add media** to search the shared catalog. **Add to library** adds an existing entry to **My library**; it starts in Backlog. For new titles, use TMDB search or **Add manually**. **Add to catalog** shares the entry without tracking it; **Add to library** does both. Importing a TMDB show adds every season and its episodes, including specials, to the shared catalog even if nobody tracks the show. Your status, ratings, tags, notes, and viewing history stay private.

Offline, you can search and add entries to your library from the catalog already synced to your device, add titles manually, and edit your library. Pending changes sync on reconnect. TMDB search and administrator management require a connection.

## Quick Start

**Before exposing a fresh instance publicly:** Keep it reachable only by the operator (for example, use Docker Compose’s localhost binding without a public reverse proxy). With registration enabled, create and sign in to the first account using an enabled sign-in method. The first registered account becomes the administrator. Open **Account settings → Manage administrators** and confirm your account is listed as an administrator. If new accounts are not needed, set `AUTH_REGISTRATION_ENABLED=false` and apply the configuration (run `docker compose up -d` for Compose) before allowing public access.

### Option 1: Docker Compose (Recommended for self-hosting)

1. Copy the example environment file and fill in the required secrets:

   ```bash
   cp .env.example .env
   ```

   Edit `.env` and set:

   ```dotenv
   BETTER_AUTH_URL=http://localhost:3000
   BETTER_AUTH_SECRET=<output of: openssl rand -hex 32>
   POSTGRES_PASSWORD=<strong database password>
   # Optional: TMDB v4 read access token for title/poster search
   TMDB_TOKEN=
   ```

2. Build and start the stack:

   ```bash
   docker compose up -d --build
   ```

   Database migrations run automatically on startup. Open **http://localhost:3000**.

### Option 2: Local Development with Nix (`devenv`)

Requires [Nix](https://nixos.org/) and [devenv](https://devenv.sh/):

```bash
devenv up
```

`devenv up` starts a local PostgreSQL 17 instance over Unix socket, generates a persistent `BETTER_AUTH_SECRET` in `$DEVENV_STATE/auth-secret`, applies Drizzle migrations, and launches Vite at **http://localhost:5173**.

To run the full check and live integration test suite against a disposable PostgreSQL cluster:

```bash
devenv test
```

### Option 3: Standalone Bun

Requires **Bun 1.4.5+** and **PostgreSQL 17**:

```bash
bun install --frozen-lockfile
cp .env.example .env
```

Set `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` (at least 32 characters, e.g. `openssl rand -hex 32`), and `DATABASE_URL` in `.env`, then migrate and start:

```bash
bun run db:migrate

# Development
bun run dev

# Or production build
bun run build
bun run start
```

## Configuration

| Variable                                                | Required   | Default | Description                                                                                         |
| ------------------------------------------------------- | ---------- | ------- | --------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_URL`                                       | Yes        | —       | Canonical public origin of the app (e.g. `https://movies.example.com`).                             |
| `BETTER_AUTH_SECRET`                                    | Yes        | —       | Random secret (`>= 32` chars). Generate with `openssl rand -hex 32`.                                |
| `DATABASE_URL`                                          | Standalone | —       | PostgreSQL connection URL. Omit when using `PGHOST`/`PGDATABASE` Unix sockets (`devenv` / Compose). |
| `POSTGRES_PASSWORD`                                     | Compose    | —       | PostgreSQL password used by `compose.yaml`.                                                         |
| `AUTH_PASSWORD_ENABLED`                                 | No         | `true`  | Enable email & password authentication.                                                             |
| `AUTH_REGISTRATION_ENABLED`                             | No         | `true`  | Allow new user sign-ups (applies to password and OAuth providers).                                  |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`             | No         | —       | Enable GitHub sign-in. Callback URL: `<origin>/api/auth/callback/github`.                           |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | No         | —       | Enable generic OIDC sign-in. Callback URL: `<origin>/api/auth/callback/oidc`.                       |
| `TMDB_TOKEN`                                            | No         | —       | TMDB API v4 read access token. When unset, manual entry still works normally.                       |

> At least one sign-in method (`AUTH_PASSWORD_ENABLED=true`, GitHub, or OIDC) must be enabled.

### Manage administrators

In **Account settings → Manage administrators**, use **Promote** or **Demote** next to a registered account. New accounts after the first are regular members. You can demote your own account, but the last administrator cannot be demoted. Only promote accounts you trust to manage these roles.

On an existing instance with accounts but no administrator, no one is promoted automatically. A database operator must explicitly grant the role to a trusted existing account before using the management dialog.

## Scripts

| Command                | Description                                                                  |
| ---------------------- | ---------------------------------------------------------------------------- |
| `bun run dev`          | Start Vite dev server                                                        |
| `bun run build`        | Build production `@sveltejs/adapter-bun` bundle and service worker           |
| `bun run start`        | Run built production server (`./build`)                                      |
| `bun run check`        | Run `svelte-kit sync`, `svelte-check`, and service-worker `tsc`              |
| `bun run lint`         | Run ESLint across TypeScript and Svelte files                                |
| `bun run format`       | Format codebase with Prettier                                                |
| `bun run format:check` | Verify Prettier formatting                                                   |
| `bun test`             | Run Bun unit tests (`MML_INTEGRATION=true bun test` includes live API tests) |
| `bun run db:generate`  | Generate Drizzle SQL migrations into `drizzle/`                              |
| `bun run db:migrate`   | Apply `drizzle/` migrations to PostgreSQL                                    |

## Agent tooling

See the [agent tooling guide](docs/agents/tooling.md) for Matt Pocock workflows, Svelte and Better Auth guidance, offline-sync verification, and the local Svelte MCP setup.

## Tech Stack

- **Frontend**: SvelteKit 3 (SPA), Svelte 5 runes, Tailwind CSS 4, Dexie (IndexedDB), Lucide icons
- **Backend**: Bun (`@sveltejs/adapter-bun`), Drizzle ORM, PostgreSQL 17, Better Auth, Zod 4
- **Tooling & CI**: Nix `devenv`, Docker, ESLint, Prettier, GitHub Actions (CI, PostgreSQL integration tests, Drizzle drift check, Docker + Trivy scan, Gitleaks, `bun audit`, `actionlint` + `zizmor`, CodeQL, Renovate)

## Attribution & License

This product uses the TMDB API but is not endorsed or certified by TMDB.

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).
