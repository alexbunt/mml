# My Media List

My Media List separates the movies known to an instance from the movies each user chooses to track.

## Language

**Catalog**:
The set of movies shared by signed-in users of an instance, including movies added manually. A movie remains in the catalog even when nobody collects it.
_Avoid_: Library

**Catalog entry**:
The shared record of a movie in the **Catalog**. Each distinct TMDB movie has at most one entry, regardless of how many users collect it.

**Merge**:
An administrator’s consolidation of duplicate **Catalog entries** for the same movie into one, preserving each user’s **Tracking**. Conflicting personal values remain private and available until their owner resolves them.

**Candidate**:
A search result not yet in the **Catalog**. Searching alone adds nothing.

**Collection**:
A user’s selection of movies from the **Catalog**, independent of media ownership.
_Avoid_: Library

**Tracking**:
A user’s personal record of a movie’s viewing status, progress, history, rating, review, notes, tags, priority, and favourite status. A user must collect a movie before tracking it.

**Uncollect**:
Remove a movie from a **Collection** without erasing its **Tracking**. The retained record is private and inactive until the user collects the movie again.

**Review**:
A user’s assessment of a movie, shareable through their **Profile**.

**Notes**:
A user’s private remarks about a movie, never shared through their **Profile**.

**Backlog**:
The default viewing status of a movie when first collected.

**Queue**:
The ordered subset of a user’s **Collection** with the viewing status “Queued”.

**Profile**:
A user’s presentation of their current **Collection**, **Queue**, and **Tracking** except **Notes**. One visibility setting applies to the entire profile.

**Private**:
Only the owner can view the **Profile**. This is the default visibility.

**Unlisted**:
Anyone with a secret link can view the **Profile** without signing in. The owner can replace the link, and the profile is not listed for discovery.

**Public**:
Anyone can discover the **Profile** by username and view it without signing in.

**Administrator**:
A user who manages shared movie details, duplicate entries, catalog restrictions, and administrator appointments.

**Removal**:
Deletion of a **Catalog entry**, permitted only when no user collects the movie or retains **Tracking** for it.

**Block**:
An indefinite restriction that hides a movie everywhere except administrator management and prevents its addition to the **Catalog**, even if it has never been added. Lifting a block restores existing **Collection** memberships and **Tracking**.
