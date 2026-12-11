import { createHmac, randomUUID, timingSafeEqual } from "crypto";
import { env } from "@/lib/env";
import { hashPayload } from "@/lib/idempotencyUtils";
import type { PendingConfirmation } from "./toolTypes";

const CONFIRMATION_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface ConfirmationTokenPayload {
  actionId: string;
  userId: number;
  toolName: string;
  args: Record<string, unknown>;
  argsHash: string;
  entityId?: number;
  stateFingerprint: string;
  exp: number;
}

function getSigningKey(): string {
  return env.AUTH_SECRET || "my_development_secret_key_change_me";
}

function signPayload(encodedPayload: string): string {
  return createHmac("sha256", getSigningKey())
    .update(encodedPayload)
    .digest("base64url");
}

/**
 * Create a tamper-proof, user-bound, single-use confirmation token.
 * Single-use enforcement is backed by Baserow idempotency_keys via `confirm:<actionId>`.
 */
export function createPendingConfirmation(params: {
  userId: number;
  toolName: string;
  args: Record<string, unknown>;
  preview: string;
  entityId?: number;
  entityTitle?: string;
  stateFingerprint: string;
}): PendingConfirmation {
  const actionId = randomUUID();
  const exp = Date.now() + CONFIRMATION_TTL_MS;

  const payload: ConfirmationTokenPayload = {
    actionId,
    userId: params.userId,
    toolName: params.toolName,
    args: params.args,
    argsHash: hashPayload(params.args),
    entityId: params.entityId,
    stateFingerprint: params.stateFingerprint,
    exp,
  };

  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signPayload(encoded);
  const confirmationToken = `${encoded}.${sig}`;

  return {
    actionId,
    confirmationToken,
    toolName: params.toolName,
    args: params.args,
    preview: params.preview,
    entityId: params.entityId,
    entityTitle: params.entityTitle,
    expiresAt: new Date(exp).toISOString(),
  };
}

/**
 * Verify a confirmation token's HMAC signature, user binding, expiration, and payload integrity.
 */
export function verifyConfirmationToken(
  token: string,
  expectedUserId: number
): { valid: true; payload: ConfirmationTokenPayload } | { valid: false; reason: string } {
  if (!token || typeof token !== "string" || !token.includes(".")) {
    return { valid: false, reason: "Invalid confirmation token format" };
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return { valid: false, reason: "Malformed confirmation token" };
  }

  const [encoded, providedSig] = parts;
  const expectedSig = signPayload(encoded);

  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { valid: false, reason: "Confirmation signature verification failed" };
  }

  let payload: ConfirmationTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { valid: false, reason: "Unreadable confirmation payload" };
  }

  if (payload.userId !== expectedUserId) {
    return { valid: false, reason: "Confirmation belongs to a different user" };
  }

  if (typeof payload.exp !== "number" || Date.now() >= payload.exp) {
    return { valid: false, reason: "Confirmation has expired. Please request the action again." };
  }

  if (hashPayload(payload.args) !== payload.argsHash) {
    return { valid: false, reason: "Confirmation payload integrity check failed" };
  }

  return { valid: true, payload };
}
