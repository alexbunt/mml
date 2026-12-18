# Separate the shared Catalog from personal Libraries and Collections

Adding a work records it in the shared **Catalog** without implying that anyone wants to track it. Users independently add **Catalog entries** to their personal **Library** (which owns **Tracking**, starting in **Backlog**) or organize entries into nested **Collections** without adding them to their **Library** or creating **Tracking**. Separating these three roles keeps shared metadata independent of personal tracking, lets users curate entries they do not track, and gives administrators distinct tools for reversible **Blocks** and unconditional cascade **Removal**.

## Considered Options

- **Naming the personal tracked set "Collection" and blocking Catalog Removal while referenced (former ADR 0001)**: We originally called the tracked set a "Collection" and forbade **Removal** whenever any user kept the entry or retained **Tracking**. We dropped both because "Collection" collided with user-curated nested groupings (such as franchises and viewing orders), and because preventing administrators from permanently deleting unwanted **Catalog entries** removed a necessary moderation control when **Block** already provides reversible concealment.

## Consequences

- Each distinct external-provider work or part has one **Catalog entry**. A matching title and year alone cannot establish identity for manual entries. When duplicates **Merge**, only the owner resolves conflicting **Tracking** values.
- Importing a TMDB series adds its seasons and episodes to the **Catalog**. Neither cataloging a series nor tracking it adds its parts to a user's **Library**.
- **Untracking** removes an entry from a **Library** while keeping **Tracking** private and inactive until re-added. **Hiding** is a personal view filter only; it leaves **Library**, **Collection**, and **Profile** memberships intact.
- A **Block** can precede an entry and lasts until an administrator lifts it. It conceals the entry outside administrator management and prevents re-addition, while lifting it restores existing **Library** memberships, **Collection** memberships, and **Tracking**.
- **Removal** is never blocked by user memberships or **Tracking**; it permanently deletes the **Catalog entry** and cascades to all **Library** memberships, **Collection** memberships, and **Tracking** referencing it.
- Offline users can browse the **Catalog**, manage their **Library** and **Collections**, and add entries manually. On reconnect, a **Block** or **Removal** overrides conflicting local changes; under a **Block**, unsynced personal **Tracking** remains private and recoverable.
- Sharing a **Profile** exposes only the owner’s current **Library**, **Queue**, and shareable **Tracking** (excluding **Notes**), not the whole **Catalog**, **Collections**, or account details. Visibility applies to the **Profile** as a whole and defaults to **Private**.
