import { and, asc, eq } from 'drizzle-orm';
import {
  EXPLORER_CONFIG_VERSION,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  displayPresetStateSchema,
  explorerDisplayConfigSchema,
  explorerFilterPresetConfigSchema,
  filterPresetStateSchema,
  type ExplorerPresetKind,
  type ExplorerPresetState,
  type ExplorerWorking
} from '../explorer';
import type { DbTransaction } from './db';
import { explorerPresetPreferences, explorerPresets } from './movie-schema';

type PresetPreferencesRow = typeof explorerPresetPreferences.$inferSelect;

// Callers hold the Explorer owner advisory lock for the entire transaction.
export async function ensureExplorerPresets(
  tx: DbTransaction,
  userId: string,
  kind: ExplorerPresetKind
): Promise<PresetPreferencesRow> {
  const [existing] = await tx
    .select()
    .from(explorerPresetPreferences)
    .where(
      and(eq(explorerPresetPreferences.userId, userId), eq(explorerPresetPreferences.kind, kind))
    );
  if (existing) return existing;

  const defaultId = crypto.randomUUID();
  const [inserted] = await tx
    .insert(explorerPresetPreferences)
    .values({
      userId,
      kind,
      originalDefaultId: defaultId,
      defaultId
    })
    .returning();
  if (kind === 'filter') {
    await tx.insert(explorerPresets).values([
      {
        id: defaultId,
        userId,
        kind,
        title: 'Tracked',
        titleKey: 'tracked',
        config: defaultExplorerQueryConfig(true)
      },
      {
        id: crypto.randomUUID(),
        userId,
        kind,
        title: 'All',
        titleKey: 'all',
        config: defaultExplorerQueryConfig(null)
      },
      {
        id: crypto.randomUUID(),
        userId,
        kind,
        title: 'Untracked',
        titleKey: 'untracked',
        config: defaultExplorerQueryConfig(false)
      }
    ]);
  } else {
    await tx.insert(explorerPresets).values([
      {
        id: defaultId,
        userId,
        kind,
        title: 'Cards',
        titleKey: 'cards',
        config: defaultExplorerDisplayConfig('cards')
      },
      {
        id: crypto.randomUUID(),
        userId,
        kind,
        title: 'Table',
        titleKey: 'table',
        config: defaultExplorerDisplayConfig('table')
      }
    ]);
  }
  return inserted;
}

async function selectExplorerPresetState<K extends ExplorerPresetKind>(
  tx: Pick<DbTransaction, 'select'>,
  userId: string,
  kind: K,
  preferences: PresetPreferencesRow
): Promise<ExplorerPresetState<K>> {
  const presets = await tx
    .select({
      id: explorerPresets.id,
      title: explorerPresets.title,
      config: explorerPresets.config
    })
    .from(explorerPresets)
    .where(and(eq(explorerPresets.userId, userId), eq(explorerPresets.kind, kind)))
    .orderBy(asc(explorerPresets.title), asc(explorerPresets.id));
  const payload = {
    kind,
    revision: preferences.revision,
    defaultId: preferences.defaultId,
    presets
  };
  return (
    kind === 'filter'
      ? filterPresetStateSchema.parse(payload)
      : displayPresetStateSchema.parse(payload)
  ) as ExplorerPresetState<K>;
}

export async function readExistingExplorerPresetState<K extends ExplorerPresetKind>(
  tx: Pick<DbTransaction, 'select'>,
  userId: string,
  kind: K
): Promise<ExplorerPresetState<K> | null> {
  const [preferences] = await tx
    .select()
    .from(explorerPresetPreferences)
    .where(
      and(eq(explorerPresetPreferences.userId, userId), eq(explorerPresetPreferences.kind, kind))
    );
  if (!preferences) return null;
  return selectExplorerPresetState(tx, userId, kind, preferences);
}

export async function readExplorerPresetState<K extends ExplorerPresetKind>(
  tx: DbTransaction,
  userId: string,
  kind: K
): Promise<ExplorerPresetState<K>> {
  const preferences = await ensureExplorerPresets(tx, userId, kind);
  return selectExplorerPresetState(tx, userId, kind, preferences);
}

async function selectDefaultPreset(tx: DbTransaction, userId: string, kind: ExplorerPresetKind) {
  const preferences = await ensureExplorerPresets(tx, userId, kind);
  const [preset] = await tx
    .select({ id: explorerPresets.id, config: explorerPresets.config })
    .from(explorerPresets)
    .where(
      and(
        eq(explorerPresets.userId, userId),
        eq(explorerPresets.kind, kind),
        preferences.defaultId ? eq(explorerPresets.id, preferences.defaultId) : undefined
      )
    )
    .orderBy(asc(explorerPresets.title), asc(explorerPresets.id))
    .limit(1);
  return preset;
}

export async function defaultExplorerConfigForOwner(
  tx: DbTransaction,
  userId: string
): Promise<ExplorerWorking> {
  const filterPreset = await selectDefaultPreset(tx, userId, 'filter');
  const displayPreset = await selectDefaultPreset(tx, userId, 'display');
  return {
    version: EXPLORER_CONFIG_VERSION,
    query: filterPreset
      ? explorerFilterPresetConfigSchema.parse(filterPreset.config)
      : defaultExplorerQueryConfig(null),
    display: displayPreset
      ? explorerDisplayConfigSchema.parse(displayPreset.config)
      : defaultExplorerDisplayConfig('cards'),
    ...(filterPreset ? { appliedPresetId: filterPreset.id } : {}),
    ...(displayPreset ? { appliedDisplayPresetId: displayPreset.id } : {})
  };
}
