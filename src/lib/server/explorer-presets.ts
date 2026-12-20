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
import { db } from './db';
import { explorerPresetPreferences, explorerPresets } from './movie-schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Callers hold the Explorer owner advisory lock for the entire transaction.
export async function ensureExplorerPresets(
  tx: Tx,
  userId: string,
  kind: ExplorerPresetKind
): Promise<void> {
  const [preferences] = await tx
    .select()
    .from(explorerPresetPreferences)
    .where(
      and(eq(explorerPresetPreferences.userId, userId), eq(explorerPresetPreferences.kind, kind))
    );
  if (preferences) return;

  const defaultId = crypto.randomUUID();
  await tx.insert(explorerPresetPreferences).values({
    userId,
    kind,
    originalDefaultId: defaultId,
    defaultId
  });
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
}

export async function readExplorerPresetState<K extends ExplorerPresetKind>(
  tx: Tx,
  userId: string,
  kind: K
): Promise<ExplorerPresetState<K>> {
  const [preferences] = await tx
    .select()
    .from(explorerPresetPreferences)
    .where(
      and(eq(explorerPresetPreferences.userId, userId), eq(explorerPresetPreferences.kind, kind))
    );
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

async function selectDefaultPreset(tx: Tx, userId: string, kind: ExplorerPresetKind) {
  await ensureExplorerPresets(tx, userId, kind);
  const [preferences] = await tx
    .select()
    .from(explorerPresetPreferences)
    .where(
      and(eq(explorerPresetPreferences.userId, userId), eq(explorerPresetPreferences.kind, kind))
    );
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
  tx: Tx,
  userId: string
): Promise<ExplorerWorking> {
  const [filterPreset, displayPreset] = await Promise.all([
    selectDefaultPreset(tx, userId, 'filter'),
    selectDefaultPreset(tx, userId, 'display')
  ]);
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
