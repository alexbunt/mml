# Agent tooling

Open omp in the repository root. Type `/skill:<name> <what you want>` in chat to invoke a skill. Model-invoked skills can also load automatically; the explicit command works for both types. `omp skill list` shows the installed names. If an open session doesn't show newly added commands, reopen omp from the repo root.

When a vendored skill says “call the Skill tool,” omp agents use `read` on `skill://<name>` and follow the returned instructions in the current task. For example, `/skill:grill-with-docs` tells the agent to read both `skill://grilling` and `skill://domain-modeling`; the user only invokes the outer skill.

## mml workflows

| Task           | Example prompt                                                                               | What to expect                                                                                                                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Svelte 5       | `/skill:svelte-core-bestpractices Review the library dashboard's derived state`              | Runes and component guidance from the [official Svelte skill](https://github.com/sveltejs/ai-tools/tree/32e081d9b0e5f444bbdfda1cdad6a67a57275692/tools/skills/svelte-core-bestpractices). Ask for Svelte MCP docs or autofixer diagnostics if needed. |
| Auth           | `/skill:mml-better-auth Review the session change against the installed Better Auth version` | Loads the pinned official Better Auth guide on demand and applies it to mml's Drizzle, session, and tenant rules. Needs network access to read the upstream skill and versioned docs; no Better Auth MCP or separate skill install.                   |
| Confirmed data | `/skill:mml-offline-sync Verify a concurrent Tracking edit`                                  | Chooses targeted domain, live API, or Playwright cases for online reads and writes; reports evidence and gaps. Use disposable accounts and a local test database for stateful checks.                                                                 |

### Svelte MCP

The project config starts pinned `@sveltejs/mcp` over local stdio. It needs Node and `npx`; the first run may download the package. In an open omp session, run `/mcp reload`, then `/mcp test svelte`. `/mcp list` shows the server and its config source.

Ask in chat: “Use Svelte MCP to look up `$derived.by` and run `svelte-autofixer` on `src/lib/Dashboard.svelte`.” `list-sections` and `get-documentation` fetch official docs; `svelte-autofixer` reports suggestions. It is not a replacement for `bun run check` or browser verification. Keep private code out of `playground-link`: it creates a shareable URL even when the server runs locally.

Use `gh` for GitHub, omp's browser for interactive checks, Playwright for repeatable browser scenarios, and `psql` for inspecting a local test database. None needs another MCP server.

## Matt Pocock workflows

Start with `/skill:ask-matt` if you don't know which to use. For a small feature, clarify only unsettled behavior with `grill-with-docs`, then use `implement`; use `tdd` directly when the behavior is already clear. For work spanning sessions, use `to-spec` → `to-tickets` → `implement` per ready ticket or `implement-spec` for the whole graph. Start a fresh implementation session with the issue link once the ticket is self-contained.

The [tracker configuration](issue-tracker.md) points to `alexbunt/mml`. Publishing skills create or update real issues; `implement` commits and `implement-spec` works on an integration branch. Say **draft only; do not publish or commit** when you only want a preview. `setup-matt-pocock-skills` has already been run for this repo.

### Plan and ship

| Skill name                 | When to use it                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `ask-matt`                 | Choose a skill or workflow for the current task.                                                                  |
| `grill-with-docs`          | Settle design questions one at a time; record agreed terms and decisions in the glossary or ADRs where warranted. |
| `to-spec`                  | Publish an already-discussed plan as a spec; e.g. “turn this concurrency design into a spec.”                     |
| `to-tickets`               | Split a spec or plan into independently verifiable slices with explicit blockers; pass the spec issue number.     |
| `implement`                | Build one agreed slice or ready GitHub issue; e.g. `/skill:implement #42`.                                        |
| `implement-spec`           | Work the ready tickets of an entire spec in dependency order on an integration branch. Pass the parent spec.      |
| `triage`                   | Review incoming bugs and requests; e.g. `/skill:triage #42`. Use the [state labels](triage-labels.md).            |
| `wayfinder`                | Plan a large, still-unclear effort using decision tickets before commissioning implementation.                    |
| `setup-matt-pocock-skills` | Reconfigure the tracker, labels, or domain-doc layout. Existing config lives in this directory.                   |

### Verify and improve

| Skill name                      | When to use it                                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `diagnosing-bugs`               | Get a reliable red signal before hypothesizing about a hard bug; e.g. a reproducible save failure.                                        |
| `tdd`                           | Add or change a behavior test-first, one vertical slice at a time.                                                                        |
| `code-review`                   | Review against both standards and the spec; give a baseline and the requirement, e.g. `/skill:code-review since origin/main against #42`. |
| `pr`                            | Draft a PR body with evidence, the change's blast radius, and merge or rollback risk.                                                     |
| `retro`                         | After a session, identify which guardrails or tooling would improve the next one.                                                         |
| `improve-codebase-architecture` | Survey the repo for concrete module improvements and pick one to explore.                                                                 |
| `codebase-design`               | Deepen a specific module behind a smaller, testable interface.                                                                            |
| `domain-modeling`               | Resolve ambiguous terms or record a meaningful architecture decision; follow the [domain-doc layout](domain.md).                          |
| `prototype`                     | Build a throwaway runnable experiment when conversation can't settle a UI or state question.                                              |
| `research`                      | Investigate a specific question against primary sources and write cited findings.                                                         |
| `wizard`                        | Generate a guided shell procedure for steps a human must perform.                                                                         |

### Work with people and sessions

| Skill name           | When to use it                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `grill-me`           | Stress-test a plan without writing repo domain docs.                                       |
| `grilling`           | Invoke the underlying decision interview directly or through the two grilling workflows.   |
| `handoff`            | Carry decisions, evidence, and remaining work to another session or collaborator.          |
| `teach`              | Learn a topic through an ongoing workspace, not a one-off answer.                          |
| `to-questionnaire`   | Package decisions for the person who can answer them asynchronously.                       |
| `wait-what`          | Re-explain something that didn't land using the project's vocabulary.                      |
| `writing-for-agents` | Edit agent-facing docs or skills; write clear triggers and observable completion criteria. |
