# Separate the shared Catalog from personal Collections

Adding a movie records it in the instance’s Catalog without implying that anyone wants to track it. Users collect the same Catalog entry independently, starting in Backlog, rather than creating a personal copy of the movie each time. This keeps shared metadata independent of personal tracking and lets an administrator block a movie without erasing anyone’s history.

## Consequences

- Each TMDB movie has one Catalog entry. A matching title and year alone cannot establish identity for manual entries. When duplicates merge, only the owner resolves conflicting tracking values.
- Uncollecting makes tracking inactive and private, not erased. Recollecting restores it. Neither active membership nor retained tracking may be lost through Catalog removal.
- A block can precede an entry and lasts until an administrator lifts it. It hides the movie outside administrator management and prevents re-addition by TMDB ID or matching normalized manual title and year, with administrator exceptions for legitimate collisions.
- Offline users can browse the Catalog, collect movies and add entries manually. On reconnect, a block overrides a conflicting local addition or collection, but unsynced personal tracking remains private and recoverable.
- Sharing a profile exposes only the owner’s current Collection and shareable tracking, not the whole Catalog, private notes or account details. Visibility applies to the profile as a whole and defaults to private.
