export type Requester = (path: string, init?: RequestInit) => Promise<Response>;

export type IdempotentResponse =
  | { kind: 'ok'; data: unknown }
  | { kind: 'conflict'; data: unknown; message?: string }
  | { kind: 'client_error'; status: number; data: unknown; message?: string }
  | { kind: 'retryable'; status: number; data: unknown; message?: string };

export function extractErrorMessage(data: unknown): string | undefined {
  return data && typeof data === 'object' && 'message' in data && typeof data.message === 'string'
    ? data.message
    : undefined;
}

export async function sendIdempotentJson(
  requester: Requester,
  path: string,
  method: 'PUT' | 'POST',
  key: string,
  body: unknown
): Promise<IdempotentResponse> {
  const res = await requester(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body)
  });
  const data: unknown = await res.json().catch(() => null);
  if (res.status === 409) return { kind: 'conflict', data, message: extractErrorMessage(data) };
  if (!res.ok) {
    return res.status >= 400 && res.status < 500
      ? { kind: 'client_error', status: res.status, data, message: extractErrorMessage(data) }
      : { kind: 'retryable', status: res.status, data, message: extractErrorMessage(data) };
  }
  return { kind: 'ok', data };
}

export function isUnauthorizedError(cause: unknown): boolean {
  return Boolean(
    cause &&
    typeof cause === 'object' &&
    'status' in cause &&
    typeof cause.status === 'number' &&
    cause.status === 401
  );
}
