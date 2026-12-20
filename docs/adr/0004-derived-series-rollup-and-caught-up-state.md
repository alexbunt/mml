# Compute series roll-up and Caught up state at read time

**Library** and **Explorer** views compute container progress, the next unconsumed released part, and the **Caught up** state at read time from child **Consumption** and shared **Catalog** metadata rather than writing derived progress/status onto parent rows or adding a stored `caught-up` status. Keeping roll-up derived avoids write-amplification and conflicts on parent rows during concurrent part edits, scales to multi-layer/overlapping hierarchies (such as `Omnibus → Volume → Issue`), and lets ongoing series naturally leave **Caught up** when new parts release without a background job rewriting user **Tracking**.

## Considered Options

- **Propagate child status and progress onto parent rows (`Season`, `Series`, `Volume`, `Omnibus`)**: Simplifies filtering by reading a single row, but causes concurrent part edits across devices to conflict on shared parent rows, drifts on undo/unwatch, becomes ambiguous when a leaf belongs to multiple containers (`Omnibus → Volume → Issue` and `Series → Issue`), and risks silently completing ongoing series.
- **Add `caught-up` as a stored Tracking status**: Makes the status explicit in the database, but ties the cross-media status model to ongoing serials and requires a server-side job to flip users’ rows back to `in-progress` whenever a new episode airs.
- **Treat watched parts as Library-tracked rows and expose all untracked Catalog parts flatly in Explorer `All` / `Untracked`**: Floods `All` and `Untracked` Explorers with hundreds of unwatched episodes/seasons and makes untracking a series conflict with retaining episode watch history.

## Consequences

- **Consumption is independent of Library membership.** Marking an episode watched (or annotating a part) records consumption/annotations on that part without adding the part itself or intermediate seasons to the user’s **Library**. Watching or annotating a part auto-tracks the parent work/container once (if not already tracked) so it appears in the **Library**, while leaving concurrent part updates free of parent writes once tracked.
- **Untracking is one-click and non-destructive.** Untracking a work removes it from `Tracked` immediately while preserving its **Consumption**, **History**, ratings, notes, and rolled-up counts.
- Explicit tracked parent statuses (`on-hold`, `dropped`, `completed`) always take precedence over derived roll-up in **Library** views and filters. Otherwise, watched or in-progress child parts derive an **In progress** or **Caught up** display state without mutating the parent’s stored status.
- Watching every released episode of an ongoing or unknown-status series derives **Caught up** and never completes the series; watching every episode of an ended or canceled series offers an explicit user action to mark the series completed.
- **Explorer defaults to top-level works.** `Tracked`, `All`, and `Untracked` partition top-level works (plus explicitly tracked containers) cleanly without showing raw structural parts unless explicitly selected (`selectedIds`), matched by part-level search/filters, or browsed at a lower hierarchy level.
- Import and refresh populate episodes for every season in the shared **Catalog** (see **ADR 0003**). Roll-up does not depend on opening a season, never shows **Caught up** if known released regular-season metadata is incomplete, and suppresses uncertain next-episode suggestions behind incomplete earlier seasons.
- Season 0 (Specials) is cataloged but excluded from default series counts, completion, and next-unwatched suggestions.
