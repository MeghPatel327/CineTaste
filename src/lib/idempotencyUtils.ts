import { createHash } from "crypto";

/**
 * Generate a SHA-256 hash of the input string
 */
export function hashString(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Stable stringify for consistent hashing
 */
export function stableStringify(obj: unknown): string {
  if (obj === null) return 'null';
  if (obj === undefined) return 'undefined';
  if (typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) {
    return '[' + obj.map(stableStringify).join(',') + ']';
  }
  const fields = obj as Record<string, unknown>;
  const sorted = Object.keys(fields).sort().reduce<Record<string, string>>((acc, key) => {
    acc[key] = stableStringify(fields[key]);
    return acc;
  }, {});
  // Parse the stringified values back to objects for the final JSON.stringify
  const parsed = Object.keys(sorted).reduce<Record<string, unknown>>((acc, key) => {
    try {
      acc[key] = JSON.parse(sorted[key]);
    } catch {
      acc[key] = sorted[key];
    }
    return acc;
  }, {});
  return JSON.stringify(parsed);
}

/**
 * Create a hash of the request payload for detecting duplicate keys with different payloads.
 * Uses stable JSON serialization for consistent hashing.
 */
export function hashPayload(payload: unknown): string {
  return hashString(stableStringify(payload));
}

/**
 * Custom error types for idempotency handling
 */
export type IdempotencyErrorCode =
  | "STORAGE_UNAVAILABLE"
  | "CONFLICT"
  | "BUSY"
  | "IN_PROGRESS"
  | "EXPIRED"
  | "INVALID_KEY"
  | "REPLAY_SUCCESS";

export class IdempotencyError extends Error {
  public readonly code: IdempotencyErrorCode;
  constructor(
    code: IdempotencyErrorCode,
    message: string
  ) {
    super(message);
    this.name = "IdempotencyError";
    this.code = code;
  }
}