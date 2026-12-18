---
name: mml-offline-sync
description: Verify mml confirmed data, request failures and retries, concurrent mutations, focus refresh, or account isolation.
---

# Verify confirmed data and concurrent mutations

Select the smallest test that observes the changed behavior. Read the affected client store, API and server paths. Use disposable users and a local test database, not a personal library; use separate browser contexts for separate devices or accounts.

| Case | Evidence |
| --- | --- |
| Confirmed save and fresh device | Hold a write response: its control shows loading and the edit is not reported saved. Release it and verify the confirmed value in the initiating tab and a fresh device. |
| Connection failure | After loading, fail a read or save: last-confirmed data remains visibly stale, loading stops, and explicit retry is offered. A fresh load with the instance unreachable must not present cached data as current. |
| Lost response | Commit a write but lose its response; retry the same operation explicitly. Verify one effect and that a replay cannot reverse a later Tracking or Ownership change. |
| Concurrent Tracking | Two devices edit the same version. The stale save conflicts, reloads confirmed data and preserves its draft for copying; applying it requires a new edit. Competing first saves must not overwrite each other or leave default-only membership. |
| Concurrent Queue | Change Queue membership or ordering in another session, then submit a stale move: the whole move is rejected and the Queue reloads. An unrelated Tracking edit on another queued entry must not block a move; renumbering is atomic. |
| Focus and accounts | Change data elsewhere, then focus the original tab: confirmed data refreshes without erasing an unsaved draft. Switch accounts and verify private data isolation; a stale `X-MML-User` cannot submit one user's work as another. |
| Restore and season watch | Re-add an untracked entry and verify retained Tracking; a restored Queued entry goes to the end. A season-wide watch commits all affected episodes or none, and an incomplete episode list yields an explanation. |
| Provider outage | With TMDB unavailable, verify existing Catalog data, manual entry and individually imported episode watches remain usable. |

Use focused domain tests for ordering and transitions, authenticated API-to-PostgreSQL tests for concurrency, idempotency and tenant boundaries, and browser-to-application-to-PostgreSQL tests for confirmed UI, retry and focus behavior. Choose the relevant existing test entry points and run only the affected cases. Treat the table as scenarios, not a claim of existing coverage: exercise missing assertions with a focused test or isolated browser check. Report each case, observed result and any layer that did not run.
