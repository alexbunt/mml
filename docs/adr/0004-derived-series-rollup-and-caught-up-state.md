# Compute series roll-up and Caught up state at read time

**Library** views compute series progress, the next unwatched released part, and the **Caught up** state at read time from child **Tracking** and shared **Catalog** metadata rather than mutating parent **Tracking** or adding a stored `caught-up` status. Keeping roll-up derived avoids write-amplification and sync conflicts on parent rows during concurrent or offline episode edits, and lets ongoing series naturally leave **Caught up** when new parts release without a background job rewriting user **Tracking**.

## Considered Options

- **Propagate child status and progress onto the parent series’s stored Tracking**: Simplifies filtering by reading a single row, but causes concurrent episode edits across devices to conflict on the parent **Tracking** row, violates **ADR 0003**’s independence between part and parent **Tracking**, and risks silently completing ongoing series.
- **Add `caught-up` as a stored Tracking status**: Makes the status explicit in the database, but ties the cross-media status model to ongoing serials and requires a server-side job to flip users’ rows back to `in-progress` whenever a new episode airs.

## Consequences

- Explicit parent statuses (`on-hold`, `dropped`, `completed`) always take precedence over derived roll-up in **Library** views and filters. Otherwise, watched or in-progress child parts derive an **In progress** or **Caught up** display state without mutating the parent’s stored **Tracking**.
- Watching every released episode of an ongoing series derives **Caught up** and never completes the series; watching every episode of an ended series offers an explicit user action to mark the series completed.
- Import and refresh populate episodes for every season in the shared **Catalog** (see **ADR 0003**). Roll-up does not depend on opening a season and never shows **Caught up** if known released regular-season metadata is incomplete.
- Season 0 (Specials) is cataloged but excluded from default series counts, completion, and next-unwatched suggestions.
