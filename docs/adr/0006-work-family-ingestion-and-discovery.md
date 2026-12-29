# Separate complete work imports from optional discovery

Importing a Game commits the selected work first, then always imports its complete work family, including subordinate content, Editions and Releases. Optional discovery traverses media series, franchises and companies, not people. Disabling discovery must not leave a Game without its DLC or a TV series without its episodes.

## Considered Options

- Waiting for every relationship before saving makes adding a large work dependent on the slowest upstream request.
- Loading content only when browsed makes completeness depend on which pages users open.
- Expanding every credit recursively lets one popular work consume the discovery budget.

## Consequences

Batch and deduplicate requests through the persistent queue, prioritizing interactive requests and direct imports over discovery. Keep partial results usable, expose progress and retry failed batches independently. A related Candidate can resolve to an existing Catalog entry or become one later without adding anything to any user’s Library. Discovery is shared; interests, Tracking and release notifications are personal.
