# Model structural parts as hierarchical Catalog entries and variants as Editions

Structural parts of a work—seasons, episodes, volumes, chapters, and issues—are first-class **Catalog entries** arranged in a hierarchy. Users can track, rate or curate each part independently. Different cuts, releases, printings, platforms and audio recordings of the same work are **Editions** of one **Catalog entry**. **Ownership** identifies which **Editions** a user owns; **Tracking** describes the work or part, regardless of **Edition**.

## Considered Options

- **Embedded part counters or arrays inside one series Catalog entry**: Keeps catalog row counts and sync payloads smaller, but prevents placing individual episodes, volumes, or issues directly into cross-media **Collections** or giving them independent catalog pages, reviews, and **Editions**.
- **Separate Catalog entries for each release or medium variant (e.g., paperback vs. audiobook, theatrical vs. director’s cut)**: Simplifies progress units per entry, but fragments ratings, reviews, and **Library** state for the same creative work.
- **Strict single-parent tree for all parts**: Fits `Series → Season → Episode`, but fails for manga and comics where chapters or issues belong to a series on release and are later grouped into collected volumes.
- **Fetch episodes only when someone opens a season**: Makes a series faster to import, but leaves unvisited seasons absent from the shared catalog and makes series progress depend on which seasons someone has opened.

## Consequences

- A **Catalog entry** can belong to parent entries—including chapters or issues linked both to a series and to a collected volume—while continuous progress within an entry (such as minutes, pages, or percentage) stays on **Tracking** rather than becoming child entries.
- Importing a TMDB series fetches every season, including Season 0 (Specials), and creates its episode **Catalog entries** whether or not anyone tracks the series. Manual parts can still be added when a work or part is unavailable from a provider.
- **Library** views group tracked parts under their root series. A chapter linked through both series and volume appears once. Grouping neither adds the series to the **Library** nor creates or updates parent **Tracking**; any series-level roll-up or **Caught up** display state is derived at read time (see **ADR 0004**).
- A user can own several **Editions** without tracking the work, or track it without owning any. Changing **Ownership** never changes progress, rating or history. Tying progress to an **Edition** would require deciding how to convert units such as pages and minutes when switching releases.
- **Collection** memberships may pin an **Edition** of their **Catalog entry** without requiring or granting **Ownership**.
