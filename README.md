<p align="center">
  <img src="static/mark.svg" alt="mml logo" width="64" height="64" />
</p>

<h1 align="center">mml — My Media List</h1>

<p align="center">
  A self-hosted tracker for movies and TV, with a personal library, watch queue, ratings, and viewing history.
</p>

<p align="center">
  <a href="https://github.com/alexbunt/mml/actions/workflows/ci.yml">
    <img src="https://github.com/alexbunt/mml/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/alexbunt/mml/actions/workflows/security.yml">
    <img src="https://github.com/alexbunt/mml/actions/workflows/security.yml/badge.svg" alt="Security" />
  </a>
  <a href="https://github.com/alexbunt/mml/actions/workflows/codeql.yml">
    <img src="https://github.com/alexbunt/mml/actions/workflows/codeql.yml/badge.svg" alt="CodeQL" />
  </a>
  <a href="https://github.com/alexbunt/mml/actions/workflows/vitest.yml">
    <img src="https://github.com/alexbunt/mml/actions/workflows/vitest.yml/badge.svg" alt="Vitest" />
  </a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/alexbunt/mml">
    <img src="https://api.scorecard.dev/projects/github.com/alexbunt/mml/badge" alt="OpenSSF Scorecard" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/alexbunt/mml" alt="License" />
  </a>
  <a href="https://github.com/alexbunt/mml/commits/main">
    <img src="https://img.shields.io/github/last-commit/alexbunt/mml" alt="Last commit" />
  </a>
  <a href="https://github.com/alexbunt/mml/issues">
    <img src="https://img.shields.io/github/issues/alexbunt/mml" alt="Open issues" />
  </a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/runtime-Bun-f472b6.svg" alt="Runtime: Bun" />
  <img src="https://img.shields.io/badge/SvelteKit-3%20%2F%20Svelte%205-ff3e00.svg" alt="SvelteKit 3 / Svelte 5" />
  <img src="https://img.shields.io/badge/PostgreSQL-17-336791.svg" alt="PostgreSQL 17" />
</p>

---

## Features

- **Server-confirmed data**: PostgreSQL stores the shared catalog and private personal data. Saves require an instance connection and are confirmed by the server; failed requests can be retried explicitly.
- **Movie and TV tracking**: Track titles across `Backlog`, `Queued`, `Watching` (with runtime progress bars and a _Continue watching_ shelf), `On hold`, `Dropped`, and `Watched`. Record half-step ratings (`1.0`–`10.0`), favourites, custom tags, private notes, and repeat viewings with start/finish dates. Browse TV seasons, track individual episodes, and see what to watch next.
- **Ordered watch queue**: Reorder queued titles; your saved order is available on other devices.
- **Shared media catalog**: Find titles already on your instance, import titles using optional TMDB search, or add titles manually. Each account tracks its own library.
- **Flexible self-hosted auth**: Powered by Better Auth with email/password login, GitHub OAuth, and generic OpenID Connect (OIDC), registration controls, explicit account linking, encrypted OAuth tokens, and strict `X-MML-User` tenant isolation.
- **Data portability**: Export your full library to JSON (`mml-library.json`) in one click.

## Using the catalog

Open **Add media** to search the shared catalog. **Add to library** adds an existing entry to **My library**; it starts in Backlog. For new titles, use TMDB search or **Add manually**. **Add to catalog** shares the entry without tracking it; **Add to library** does both. Importing a TMDB show adds every season and its episodes, including specials, to the shared catalog even if nobody tracks the show. Your status, ratings, tags, notes, and viewing history stay private.

Browsing and editing require a connection to your instance. If a connection fails after data has loaded, the current tab retains the last confirmed data and marks it potentially stale. You can retry failed reads and saves explicitly. Existing catalog entries and manual entry remain available if TMDB is unavailable.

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

#### Back up and restore

From the Compose directory, make a database backup while PostgreSQL is running:

```bash
umask 077
backup="$HOME/mml-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker compose exec -T db pg_dump -U mml -d mml --format=custom > "$backup"
```

Store the dump and `.env` securely outside the checkout. Keep the original `BETTER_AUTH_SECRET` with the backup so restored OAuth tokens remain readable. A dump contains private library and account data.

If upgrading from an older PostgreSQL image or volume layout, take the dump using the old working Compose configuration first. Keep the old volume untouched until you verify the restore.

Restore into a **fresh Compose project with an empty database volume**. Use the same PostgreSQL major version for recovery, or a supported newer version when upgrading. Keep the restore private and stop the original app first if it uses the same host port. Copy the backed-up `.env` to the restore directory and set `backup` to the full path to the dump. Start only PostgreSQL so the app cannot run migrations before the restore:

```bash
export COMPOSE_PROJECT_NAME=mml-restore # Choose an unused project name.
docker compose up -d --wait db
docker compose exec -T db pg_restore -U mml -d mml --single-transaction < "$backup"
docker compose up -d --build
```

Sign in and verify your Library and administrator access before switching traffic to the restored instance.

To test the procedure without touching your own data, run `bash test/compose-smoke.sh` with Docker Compose, `curl`, `jq`, and OpenSSL installed and port 3000 free. It uses a fresh clone of the current commit with the local Dockerfile and Compose configuration, and removes its disposable projects and dump when done.

### Option 2: Local Development with Nix (`devenv`)

Requires [Nix](https://nixos.org/) and [devenv](https://devenv.sh/):

```bash
devenv up
```

`devenv up` starts a local PostgreSQL 19 instance over Unix socket, generates a persistent `BETTER_AUTH_SECRET` in `$DEVENV_STATE/auth-secret`, applies Drizzle migrations, and launches Vite at **http://localhost:5173**. Existing PostgreSQL 17 data requires a PostgreSQL major-version upgrade or dump and restore before use with PostgreSQL 19.

To stop devenv and **permanently delete its local PostgreSQL database**, run `devenv shell -- reset-dev-db`. Run `devenv up` afterward to recreate the database. Other devenv state, including the auth secret, is preserved.

The development shell's Bun version is pinned by `devenv.lock`; CI uses the `packageManager` version in `package.json`. Check both when updating either pin; they may differ between updates.

To run formatting, lint, type checking, Vitest, and Bun tests against a disposable PostgreSQL cluster and an isolated application port:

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
| `bun run build`        | Build production `@sveltejs/adapter-bun` bundle                              |
| `bun run start`        | Run built production server (`./build`)                                      |
| `bun run check`        | Run `svelte-kit sync` and `svelte-check`                                     |
| `bun run lint`         | Run ESLint across TypeScript and Svelte files                                |
| `bun run format`       | Format codebase with Prettier                                                |
| `bun run format:check` | Verify Prettier formatting                                                   |
| `bun test`             | Run Bun unit tests (`MML_INTEGRATION=true bun test` includes live API tests) |
| `bun run db:generate`  | Generate Drizzle SQL migrations into `drizzle/`                              |
| `bun run db:migrate`   | Apply `drizzle/` migrations to PostgreSQL                                    |

## Agent tooling

See the [agent tooling guide](docs/agents/tooling.md) for Matt Pocock workflows, Svelte and Better Auth guidance, and the local Svelte MCP setup.

## Tech Stack

- **Frontend**: SvelteKit 3 (SPA), Svelte 5 runes, Tailwind CSS 4, Lucide icons
- **Backend**: Bun (`@sveltejs/adapter-bun`), Drizzle ORM, PostgreSQL 17, Better Auth, Zod 4
- **Tooling & CI**: Nix `devenv`, Docker, ESLint, Prettier, GitHub Actions (CI, PostgreSQL integration tests, Drizzle drift check, Docker + Trivy scan, Gitleaks, `bun audit`, `actionlint` + `zizmor`, CodeQL, Renovate)

## Attribution & License

This product uses the TMDB API but is not endorsed or certified by TMDB.

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).
