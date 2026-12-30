import type { CatalogCandidate, CatalogEntry } from '../catalog';

export type CatalogRefreshJobSpec = {
  dedupeKey: string;
  provider: string;
  endpoint: string;
  kind: string;
  label: string;
  payload: Record<string, unknown>;
};

export type MediaProvider = {
  id: string;
  supportedFormats: readonly string[];
  search: (query: string, format: string) => Promise<CatalogCandidate[]>;
  fetchDetail?: (externalId: string, format: string) => Promise<unknown>;
  resolveRefresh?: (entry: CatalogEntry) => CatalogRefreshJobSpec | null;
};

const providers = new Map<string, MediaProvider>();

export function registerMediaProvider(provider: MediaProvider) {
  providers.set(provider.id, provider);
}

export function unregisterMediaProvider(id: string) {
  providers.delete(id);
}

export function getMediaProvider(id: string): MediaProvider | undefined {
  return providers.get(id);
}

export function listMediaProviders(): MediaProvider[] {
  return [...providers.values()];
}

export function findSearchProviders(format: string, providerId?: string): MediaProvider[] | null {
  if (providerId) {
    const provider = providers.get(providerId);
    if (!provider) return null;
    if (format !== 'all' && !provider.supportedFormats.includes(format)) return null;
    return [provider];
  }
  if (format === 'all') return [...providers.values()];
  const matched = [...providers.values()].filter((p) => p.supportedFormats.includes(format));
  return matched.length ? matched : null;
}

export function resolveDetailProvider(
  format: string,
  providerId?: string
): MediaProvider | undefined {
  if (providerId) {
    const provider = providers.get(providerId);
    if (!provider || !provider.fetchDetail || !provider.supportedFormats.includes(format)) {
      return undefined;
    }
    return provider;
  }
  for (const provider of providers.values()) {
    if (provider.fetchDetail && provider.supportedFormats.includes(format)) return provider;
  }
  return undefined;
}

export function resolveRefreshJob(
  entry: CatalogEntry,
  providerId?: string
): CatalogRefreshJobSpec | null {
  if (providerId) {
    return providers.get(providerId)?.resolveRefresh?.(entry) ?? null;
  }
  for (const provider of providers.values()) {
    const job = provider.resolveRefresh?.(entry);
    if (job) return job;
  }
  return null;
}
