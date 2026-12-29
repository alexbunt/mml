# My Media List

My Media List separates the media known to an instance from what each user chooses to track in their **Library** or curate in **Collections**.

## Language

### Catalog

**Catalog**:
The shared set of media known to an instance, including entries added manually. An entry remains in the catalog even when nobody keeps it in a **Library** or **Collection**.

**Catalog entry**:
The shared record of a distinct creative work or one of its structural parts (such as a season, episode, volume, chapter, or issue) in the **Catalog**. Entries can form hierarchies—including parts that belong to a series while also grouped into a volume—and any entry can belong to a **Library** or **Collection** directly.

**Game**:
A video game tracked as one **Catalog entry** across platforms, ports and remasters. A remake is a distinct **Game**.

**Edition**:
A specific release, cut, printing, platform, or audio recording of a **Catalog entry** (such as a director’s cut, paperback, audiobook, or remaster), rather than a separate **Catalog entry**.

**Release**:
The availability of an **Edition** in a particular region, with a release status and a date that may be approximate or unknown.

**Franchise**:
A family of works sharing an intellectual property, potentially across formats. A **Catalog entry** can belong to several **Franchises**.

**Media series**:
A sequence of related works, potentially across formats. Unlike a TV series with seasons and episodes, membership in a **Media series** does not make a work a structural part of another work.

**Credit**:
A person’s or company’s role in a **Catalog entry**, such as developer, publisher, actor or production studio. The same person or company can have several roles across works and formats.

**Classification**:
A shared concept describing a work, such as science fiction. Different works can use the same **Classification** as a genre or a theme.

**Candidate**:
A work found through search or a known relationship that is not yet a **Catalog entry**. Searching alone adds nothing.

**Merge**:
An administrator’s consolidation of duplicate **Catalog entries** for the same work into one, preserving each user’s **Tracking**. Conflicting personal values remain private and available until their owner resolves them.

### Library & Tracking

**Ownership**:
The **Editions** a user owns directly or through an owned bundle or **Edition**, independent of their **Library** and **Collections**. A user can own the same content through several sources at once.

**Library**:
A user’s personal selection of tracked **Catalog entries**, independent of **Ownership**. By default, **Library** and **Explorer** views display top-level works (plus any containers explicitly tracked), with part-level **Consumption** rolled up at read time.

**Tracking**:
A user’s Library membership and planning state (`status`, `priority`, `queueOrder`) for a **Catalog entry**, alongside personal annotations (`rating`, `review`, `tags`, `favourite`). Recording **Consumption** or personal annotations on a work or its parts automatically tracks the work/container so it appears in the user’s **Library**, while remaining one click to **Untrack**. All **Editions** share that record.

**Consumption**:
A user’s recorded progress and history of watching, reading or playing a **Catalog entry**. **Consumption** persists independently of whether the entry or its parent work is currently tracked in the **Library**, feeding read-time roll-ups and **History** even after an entry is untracked.

**Playthrough**:
One attempt to play a **Game**, whether ongoing, finished or abandoned. It may record dates, platform or **Edition**, duration and completion percentage without implying **Ownership**.

**Playtime**:
The cumulative time a user has spent playing a **Game** across its **Editions**. **Playtime** and completion percentage are independent, optional measures of **Consumption**; finishing a **Game** does not imply 100% completion.

**Untrack**:
Remove a **Catalog entry** from a **Library** without erasing its **Consumption**, **History**, or personal annotations (ratings, reviews, tags). The retained record stays private and readable in roll-ups and **History**, and restores cleanly if the user tracks the entry again.
_Avoid_: Uncollect

**Follow**:
A user’s explicit subscription to updates about a work or a shared subject such as a **Franchise** or company. Following does not add works to the user’s **Library** and is distinct from release suggestions based on **Tracking**.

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
A named view of media in a user’s dashboard. Its name is independent of any **Filter preset** or **Display preset** it uses.

**Filter preset**:
A private, named query configuration for which media an **Explorer** shows and how it orders them (`search`, exact Catalog entry selection, `filter` rules, and `sorts`), independent of its name, position, and display appearance.

**Display preset**:
A private, named presentation configuration for how an **Explorer** displays its results (`layout`, card settings, table settings, and shared appearance settings), independent of its name, position, and query settings.

**Applied preset**:
The **Filter preset** or **Display preset** that stays selected while the user edits an **Explorer**’s query or display settings, until another preset of that kind is applied. Reset restores the applied preset’s latest saved settings for that panel alone, or built-in defaults if no presets of that kind remain.

**Default Explorer presets**:
The **Filter preset** and **Display preset** used to configure a newly created **Explorer**. They start as Tracked (Filter) and Cards (Display) and can each be changed independently by the user.

**Starter presets**:
Tracked, All, and Untracked (**Filter presets**) plus Cards and Table (**Display presets**): the presets every user starts with. They can be modified, renamed, or deleted like any other preset.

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
