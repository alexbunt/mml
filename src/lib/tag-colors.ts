/** Official Catppuccin Mocha accent colors with high contrast on Mocha surfaces. */
export const CATPPUCCIN_MOCHA_TAG_COLORS = [
  '#f5e0dc', // Rosewater
  '#f2cdcd', // Flamingo
  '#f5c2e7', // Pink
  '#cba6f7', // Mauve
  '#f38ba8', // Red
  '#eba0ac', // Maroon
  '#fab387', // Peach
  '#f9e2af', // Yellow
  '#a6e3a1', // Green
  '#94e2d5', // Teal
  '#89dceb', // Sky
  '#74c7ec', // Sapphire
  '#89b4fa', // Blue
  '#b4befe' // Lavender
] as const;

export type CatppuccinMochaTagColor = (typeof CATPPUCCIN_MOCHA_TAG_COLORS)[number];

/** Deterministically derives a Catppuccin Mocha accent color from tag text (FNV-1a 32-bit). */
export function tagColor(tag: string): CatppuccinMochaTagColor {
  const normalized = tag.trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return CATPPUCCIN_MOCHA_TAG_COLORS[(hash >>> 0) % CATPPUCCIN_MOCHA_TAG_COLORS.length];
}

/** Splits input containing commas into newly committed tags and remaining draft text. */
export function splitTagDraft(
  existing: readonly string[],
  raw: string
): { tags: string[]; draft: string; changed: boolean } {
  if (!raw.includes(',')) {
    return { tags: [...existing], draft: raw, changed: false };
  }
  const parts = raw.split(',');
  const draft = (parts.pop() ?? '').trimStart();
  const next = [...existing];
  let changed = false;
  for (const part of parts) {
    const cleaned = part.trim();
    if (cleaned && !next.includes(cleaned)) {
      next.push(cleaned);
      changed = true;
    }
  }
  return { tags: next, draft, changed };
}

/** Merges committed tag chips with any non-empty draft text, deduplicated. */
export function collectTags(existing: readonly string[], draft: string): string[] {
  const result = [...existing];
  for (const part of draft.split(',')) {
    const cleaned = part.trim();
    if (cleaned && !result.includes(cleaned)) result.push(cleaned);
  }
  return result;
}
