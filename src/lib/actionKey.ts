import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { env } from "./env";
import { IdempotencyError } from "./idempotencyUtils";

export const ACTION_TTL_MS = 86_400_000;

function sign(userId: number, scope: string, identity: string) {
  return createHmac("sha256", env.AUTH_SECRET)
    .update(JSON.stringify(["cinetaste-action-v1", userId, scope, identity]))
    .digest();
}

export function issueActionKey(userId: number, scope: string) {
  const identity = `${Date.now()}.${randomUUID()}`;
  return `v1.${identity}.${sign(userId, scope, identity).toString("base64url")}`;
}

export function validateActionKey(key: string, userId: number, scope: string) {
  const parts = /^v1\.(\d{13})\.([0-9a-f-]{36})\.([\w-]{43})$/.exec(key);
  if (!parts) throw new IdempotencyError("INVALID_KEY", "Refresh CineTaste before starting a new action.");
  const [, timestamp, nonce, signature] = parts;
  const expected = sign(userId, scope, `${timestamp}.${nonce}`);
  if (!timingSafeEqual(Buffer.from(expected.toString("base64url")), Buffer.from(signature))) {
    throw new IdempotencyError("INVALID_KEY", "Invalid action identity.");
  }
  const issuedAt = Number(timestamp);
  if (issuedAt > Date.now() || Date.now() >= issuedAt + ACTION_TTL_MS) {
    throw new IdempotencyError("EXPIRED", "This action expired. Check its saved result before starting a new action.");
  }
  return { issuedAt, expiresAt: issuedAt + ACTION_TTL_MS };
}
