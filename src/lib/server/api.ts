import { createHash } from 'node:crypto';
import { z } from 'zod';

export const uuidSchema = z.uuid().toLowerCase();

export const jsonError = (message: string, status: number) =>
  Response.json({ message }, { status });

export function hashPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function parseIdempotencyKey(request: Request) {
  const parsed = uuidSchema.safeParse(request.headers.get('Idempotency-Key'));
  if (!parsed.success)
    return { ok: false as const, response: jsonError('Invalid mutation ID.', 400) };
  return { ok: true as const, key: parsed.data };
}

export async function parseJsonBody<T>(request: Request, schema: z.ZodType<T>) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return {
      ok: false as const,
      response: jsonError(parsed.error.issues[0]?.message ?? 'Invalid request body.', 400)
    };
  }
  return { ok: true as const, data: parsed.data };
}

export async function parseIdempotentBody<T>(request: Request, schema: z.ZodType<T>) {
  const key = parseIdempotencyKey(request);
  if (!key.ok) return key;
  const body = await parseJsonBody(request, schema);
  if (!body.ok) return body;
  return {
    ok: true as const,
    key: key.key,
    data: body.data,
    payload: hashPayload(body.data)
  };
}
