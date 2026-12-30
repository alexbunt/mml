import '#lib/server/providers.ts';
import { createCatalogRefreshHandlers } from '#lib/server/refresh-api.ts';

export const { POST, GET } = createCatalogRefreshHandlers();
