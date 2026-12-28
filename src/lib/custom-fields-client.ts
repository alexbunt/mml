import type { CustomFieldDefinition } from './custom-fields';
import { extractErrorMessage, type Requester } from './idempotent-client';
import type { CustomFieldValueRecord } from './library.svelte';

export type CustomFieldDefinitionWithCount = CustomFieldDefinition & { affectedEntries: number };

export type CustomFieldsEntryData = {
  definitions: CustomFieldDefinition[];
  values: CustomFieldValueRecord[];
};

export type CustomFieldsResult<T = unknown> =
  | { kind: 'ok'; data: T }
  | { kind: 'not_found'; status: 404; data: unknown; message?: string }
  | { kind: 'conflict'; status: 409; data: unknown; message?: string }
  | { kind: 'client_error'; status: number; data: unknown; message?: string }
  | { kind: 'retryable'; status: number | null; data: unknown; message?: string };

async function classifyResponse<T>(response: Response): Promise<CustomFieldsResult<T>> {
  const data: unknown = await response.json().catch(() => null);
  const message = extractErrorMessage(data);
  if (response.ok) return { kind: 'ok', data: data as T };
  if (response.status === 404) return { kind: 'not_found', status: 404, data, message };
  if (response.status === 409) return { kind: 'conflict', status: 409, data, message };
  if (response.status >= 400 && response.status < 500) {
    return { kind: 'client_error', status: response.status, data, message };
  }
  return { kind: 'retryable', status: response.status, data, message };
}

export async function readCustomFields<T = Record<string, unknown>>(
  client: { request: Requester },
  entryId?: string
): Promise<CustomFieldsResult<T | null>> {
  const path = entryId ? `custom-fields?entryId=${encodeURIComponent(entryId)}` : 'custom-fields';
  try {
    const response = await client.request(path);
    if (!response) return { kind: 'ok', data: null };
    return await classifyResponse<T>(response);
  } catch (cause) {
    return {
      kind: 'retryable',
      status: null,
      data: null,
      message: cause instanceof Error ? cause.message : undefined
    };
  }
}

export async function mutateCustomFields<T = Record<string, unknown>>(
  client: { request: Requester },
  body: string
): Promise<CustomFieldsResult<T>> {
  try {
    const response = await client.request('custom-fields', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body
    });
    if (!response) return { kind: 'retryable', status: null, data: null };
    return await classifyResponse<T>(response);
  } catch (cause) {
    return {
      kind: 'retryable',
      status: null,
      data: null,
      message: cause instanceof Error ? cause.message : undefined
    };
  }
}
