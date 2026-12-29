# Contributing

- For a bug, open an issue with the version, expected behavior, and steps to reproduce it. For larger changes, discuss the design in an issue first. Report security issues [privately](SECURITY.md).
- Fork the repository, branch from `main`, and follow the [development setup](README.md#quick-start). TMDB credentials are optional. Use a disposable database and never commit credentials, database dumps, or personal data.
- Keep pull requests focused. Explain what changed, link the issue if there is one, and list the checks you ran. Generate and include a Drizzle migration when changing the database schema (`bun run db:generate`).

Run the checks relevant to your change: `bun run format:check`, `bun run lint`, `bun run check`, `bun test`, or `bun run test:vitest --no-isolate`. Use `devenv test` for the live PostgreSQL integration tests.
