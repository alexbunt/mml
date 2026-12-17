---
name: mml-better-auth
description: Use for Better Auth configuration, sign-in providers, session lifecycle, or auth schema changes in mml.
---

# Better Auth in mml

1. Read the [official Better Auth best-practices skill](https://raw.githubusercontent.com/better-auth/skills/20c9e88a5c007461a703f1c213572b073196113e/better-auth/best-practices/SKILL.md). Resolve the installed version from `bun.lock` and follow the matching version index in its docs. For an upgrade, distinguish current from target APIs.
2. Read `src/lib/server/auth.ts`, `src/hooks.server.ts`, and the affected client or route. Apply the upstream guidance to the existing installation. Use mml's Drizzle generation and migration commands for schema changes. Preserve the authenticated session plus matching `X-MML-User` check on protected APIs and the per-user offline store.
3. Use the relevant cases in `e2e/auth.e2e.ts` for session UX and `test/sync.test.ts` for API tenant isolation. For changes that affect account switching or sync, use `skill://mml-offline-sync`. Check the intended sign-in method and auth/tenant failure behavior; report any provider flow not exercised locally.
