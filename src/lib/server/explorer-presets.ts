import { and, asc, eq } from 'drizzle-orm';
import {
  defaultExplorerConfig,
  explorerConfigSchema,
  explorerPresetStateSchema,
  type ExplorerWorking,
  type ExplorerPresetState
} from '../explorer';
import { db } from './db';
import { explorerPresetPreferences, explorerPresets } from './movie-schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Callers hold the Explorer owner advisory lock for the entire transaction.
export async function ensureExplorerPresets(tx: Tx, userId: string): Promise<void> {
  const [preferences] = await tx
    .select()
    .from(explorerPresetPreferences)
    .where(eq(explorerPresetPreferences.userId, userId));
  if (preferences) return;

  const trackedId = crypto.randomUUID();
  await tx.insert(explorerPresetPreferences).values({
    userId,
    originalTrackedId: trackedId,
    defaultId: trackedId
  });
  const config = defaultExplorerConfig();
  await tx.insert(explorerPresets).values([
    { id: trackedId, userId, title: 'Tracked', titleKey: 'tracked', config },
    {
      id: crypto.randomUUID(),
      userId,
      title: 'All',
      titleKey: 'all',
      config: defaultExplorerConfig(null)
    },
    {
      id: crypto.randomUUID(),
      userId,
      title: 'Untracked',
      titleKey: 'untracked',
      config: defaultExplorerConfig(false)
    }
  ]);
}

export async function readExplorerPresetState(
  tx: Tx,
  userId: string
): Promise<ExplorerPresetState> {
  const [preferences] = await tx
    .select()
    .from(explorerPresetPreferences)
    .where(eq(explorerPresetPreferences.userId, userId));
  const presets = await tx
    .select({
      id: explorerPresets.id,
      title: explorerPresets.title,
      config: explorerPresets.config
    })
    .from(explorerPresets)
    .where(eq(explorerPresets.userId, userId))
    .orderBy(asc(explorerPresets.title), asc(explorerPresets.id));
  return explorerPresetStateSchema.parse({
    revision: preferences.revision,
    defaultId: preferences.defaultId,
    presets
  });
}

export async function defaultExplorerConfigForOwner(
  tx: Tx,
  userId: string
): Promise<ExplorerWorking> {
  await ensureExplorerPresets(tx, userId);
  const [preferences] = await tx
    .select()
    .from(explorerPresetPreferences)
    .where(eq(explorerPresetPreferences.userId, userId));
  const [preset] = await tx
    .select({ id: explorerPresets.id, config: explorerPresets.config })
    .from(explorerPresets)
    .where(
      and(
        eq(explorerPresets.userId, userId),
        preferences.defaultId ? eq(explorerPresets.id, preferences.defaultId) : undefined
      )
    )
    .orderBy(asc(explorerPresets.title), asc(explorerPresets.id))
    .limit(1);
  return preset
    ? { ...explorerConfigSchema.parse(preset.config), appliedPresetId: preset.id }
    : defaultExplorerConfig(null);
}
