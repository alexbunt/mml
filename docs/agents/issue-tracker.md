# Issue tracker: GitHub

Publish specs and tickets to GitHub Issues in `alexbunt/mml`. Use `gh -R alexbunt/mml` for issue and label commands so a fork or renamed remote cannot redirect writes. Use a heredoc for multiline bodies.

**PRs as a request surface: no.** Triage issues only; do not discover external PRs as requests.

## Tickets

- Create: `gh -R alexbunt/mml issue create --title "..." --body "..."`.
- Fetch: `gh -R alexbunt/mml issue view <number> --json number,title,body,labels,comments`.
- Parent and blockers: prefer GitHub's native sub-issues and dependencies. Use `gh issue edit <parent> --add-sub-issue <child>` and `gh issue edit <child> --add-blocked-by <blocker>` with the repo flag. If native links are unavailable, add `Part of #<parent>` or `Blocked by: #<n>, #<n>` to the child body. A ticket is unblocked when all blockers are closed.
- Close: post the outcome as a comment before closing the issue.

## Wayfinder

A map is an issue labeled `wayfinder:map`. Its child tickets use `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`, or `wayfinder:task`. When starting a map, create any required labels that are missing before opening issues. Keep the frontier in map order: open child issues with no assignee and no open blockers. Claim a ticket by assigning it to `@me`; after resolving it, comment with the answer, close it, and link the decision in the map's `## Decisions so far` section.
