# Model structural parts as hierarchical Catalog entries and variants as Editions

Structural parts of a work—seasons, episodes, volumes, chapters, and issues—are first-class **Catalog entries** arranged in a hierarchy rather than nested metadata inside a single parent record. Different cuts, releases, printings, platforms, and audio recordings of the same creative work are modeled as **Editions** under one **Catalog entry**. This lets users place specific episodes, volumes, or issues directly into **Collections**, rate or track them individually, and keep unified work-level ratings across **Editions** while allowing progress units and **Collection** pins to target a specific **Edition**.

## Considered Options

- **Embedded part counters or arrays inside one series Catalog entry**: Keeps catalog row counts and sync payloads smaller, but prevents placing individual episodes, volumes, or issues directly into cross-media **Collections** or giving them independent catalog pages, reviews, and **Editions**.
- **Separate Catalog entries for each release or medium variant (e.g., paperback vs. audiobook, theatrical vs. director’s cut)**: Simplifies progress units per entry, but fragments ratings, reviews, and **Library** state for the same creative work.
- **Strict single-parent tree for all parts**: Fits `Series → Season → Episode`, but fails for manga and comics where chapters or issues belong to a series on release and are later grouped into collected volumes.

## Consequences

- A **Catalog entry** can belong to parent entries—including chapters or issues linked both to a series and to a collected volume—while continuous progress within an entry (such as minutes, pages, or percentage) stays on **Tracking** rather than becoming child entries.
- Child **Catalog entries** can be populated from metadata providers or created on demand when a user tracks or curates an uncataloged part of an ongoing or manual work.
- In a user’s **Library**, child part tracking rolls up to the parent entry rather than cluttering top-level **Library** views with individual episodes or chapters, while any structural part can still be added and tracked on its own.
- **Tracking** attaches to a **Catalog entry** and optionally records an **Edition**, allowing edition-specific units (such as pages vs. minutes) without splitting the work. **Collection** memberships reference a **Catalog entry** and may optionally pin a specific **Edition**.
