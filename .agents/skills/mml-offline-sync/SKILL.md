---
name: mml-offline-sync
description: Verify changes to mml offline sync, concurrent writes, account switching, tombstones, reconnects, or service-worker caching.
---

# Verify offline sync

Select the smallest test that observes the changed behavior. Read the affected paths in `src/lib/library.svelte.ts`, `src/hooks.server.ts`, `src/routes/api/movies/+server.ts`, or `src/service-worker/index.ts`. Use disposable users and a local test database, not a personal library. Use one browser context with two tabs for shared IndexedDB and Web Locks, separate contexts for separate devices.

| Case                              | Evidence                                                                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edit during a pending `PUT`       | Hold the first response, make a newer edit, then release it. The newer edit stays pending, uses the acknowledged version on the next write, and reaches a fresh context.                                    |
| Two devices edit the same version | Let one write win and verify the other gets `409`. Exercise the affected **Keep local** or **Use server** path and check the resulting synced value.                                                        |
| Sign-out or account switch        | With a pending edit for A in a stale tab, sign in as B. B cannot see A's cache; a stale `X-MML-User` fails rather than sending A's work as B. Check the persisted state of both users.                      |
| Tombstone and re-add              | Delete while offline and re-add the same TMDB title. On reconnect the tombstone goes first; a fresh context shows one active copy, not a resurrected row or a duplicate error.                              |
| Reconnect or lost response        | Reload offline with pending work, reconnect, and verify server state in a fresh context. A retry of an acknowledged write must not apply it twice; a transient failure or `304` must not drop pending work. |
| App shell                         | Wait for service-worker control, reload `/` offline, and verify no `/api/*` response is cached.                                                                                                             |

## Test entry points

- Store state, in-flight writes, ordering and backoff: `bun run test:vitest test/vitest/library.vitest.ts`.
- Live versions, idempotency and tenant checks: `MML_INTEGRATION=true bun test test/sync.test.ts` against the app at `http://localhost:5173` backed by a disposable database. Without the flag these cases skip.
- Browser behavior: `bun run build`, then `bun run test:e2e e2e/offline-sync.e2e.ts` with a disposable PostgreSQL database and Playwright Chromium available. Playwright migrates and starts the built app. Use `e2e/auth.e2e.ts` for account lifecycle or `e2e/service-worker.e2e.ts` for caching, and `--grep` to select the affected case.

Treat table rows as verification scenarios, not a claim that the existing suite covers every branch. If a selected case isn't covered, exercise the missing assertion with a focused test or an isolated browser check. Report the case, observed result, and any layer that did not run.
