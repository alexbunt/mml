# My Media List

My Media List separates the media known to an instance from what each user chooses to track in their **Library** or curate in **Collections**.

## Language

### Catalog

**Catalog**:
The shared set of media known to an instance, including entries added manually. An entry remains in the catalog even when nobody keeps it in a **Library** or **Collection**.

**Catalog entry**:
The shared record of a distinct creative work or one of its structural parts (such as a season, episode, volume, chapter, or issue) in the **Catalog**. Entries can form hierarchies—including parts that belong to a series while also grouped into a volume—and any entry can belong to a **Library** or **Collection** directly.

**Edition**:
A specific release, cut, printing, platform, or audio recording of a **Catalog entry** (such as a director’s cut, paperback, audiobook, or remaster), rather than a separate **Catalog entry**.

**Candidate**:
A search result not yet in the **Catalog**. Searching alone adds nothing.

**Merge**:
An administrator’s consolidation of duplicate **Catalog entries** for the same work into one, preserving each user’s **Tracking**. Conflicting personal values remain private and available until their owner resolves them.

### Library & Tracking

**Ownership**:
The set of **Editions** a user owns, independent of their **Library** and **Collections**. A user can own several **Editions** of the same **Catalog entry**.

**Library**:
A user’s personal selection of **Catalog entries** they track, independent of **Ownership**. Tracked parts appear once under their root series, even when the user doesn’t track the series itself.

**Tracking**:
A user’s single record of status, progress, history, rating, review, notes, tags, priority and favourite status for a **Catalog entry** in their **Library**. All **Editions** share that record.

**Untrack**:
Remove a **Catalog entry** from a **Library** without erasing its **Tracking**. The retained record is private and inactive until the user adds the entry to their **Library** again.
_Avoid_: Uncollect

**Backlog**:
The default status of a **Catalog entry** when first added to a **Library**.

**Queue**:
The ordered subset of a user’s **Library** with the status “Queued”.

**Caught up**:
A derived state for an actively tracked ongoing **Catalog entry** when every released part that counts toward its progress has been watched, distinct from completing a finished work.

**Review**:
A user’s assessment of a **Catalog entry**, shareable through their **Profile**.

**Notes**:
A user’s private remarks about a **Catalog entry**, never shared through their **Profile**.

### Explorers

**Explorer**:
A named view of media in a user’s dashboard. Its name is independent of any **Explorer preset** it uses.

**Explorer preset**:
A named snapshot of which media an **Explorer** shows and how it displays them, independent of the Explorer’s name and position. Applying it copies the settings without creating a link; user-created presets are private.

**Default Explorer preset**:
The **Explorer preset** used to configure a newly created **Explorer**. It starts as Tracked and can be changed by the user.

**Starter presets**:
Tracked, All, and Untracked: the **Explorer presets** every user starts with. They can be renamed or deleted like any other preset.

### Collections & Visibility

**Collection**:
A user’s curated, optionally nested grouping of **Catalog entries** (optionally pinned to an **Edition**) and child **Collections**. Adding an entry to a **Collection** does not add it to the user’s **Library** or create **Tracking**.

**Hide**:
A user’s personal visibility filter that conceals a **Catalog entry** across their own views without removing it from their **Library**, **Collections**, or **Profile**. Hidden entries remain recoverable by toggling hidden items visible.

**Profile**:
A user’s presentation of their current **Library**, **Queue**, and **Tracking** except **Notes**. One visibility setting applies to the entire profile.

**Private**:
Only the owner can view the **Profile**. This is the default visibility.

**Unlisted**:
Anyone with a secret link can view the **Profile** without signing in. The owner can replace the link, and the profile is not listed for discovery.

**Public**:
Anyone can discover the **Profile** by username and view it without signing in.

### Administration

**Administrator**:
A user who manages shared entry details, duplicate entries, catalog restrictions, and administrator appointments.

**Removal**:
Permanent administrator deletion of a **Catalog entry**, cascading to all **Library** memberships, **Collection** memberships, and **Tracking** referencing it.

**Block**:
An indefinite administrator restriction that conceals a **Catalog entry** everywhere except administrator management and prevents its addition to the **Catalog**, even if it has never been added. Lifting a block restores existing **Library** memberships, **Collection** memberships, and **Tracking**.
