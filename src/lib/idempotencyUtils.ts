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
export function stableStringify(obj: any): string {
  if (obj === null) return 'null';
  if (obj === undefined) return 'undefined';
  if (typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) {
    return '[' + obj.map(stableStringify).join(',') + ']';
  }
  const sorted = Object.keys(obj).sort().reduce((acc, key) => {
    acc[key] = stableStringify(obj[key]);
    return acc;
  }, {} as any);
  // Parse the stringified values back to objects for the final JSON.stringify
  const parsed = Object.keys(sorted).reduce((acc, key) => {
    try {
      acc[key] = JSON.parse(sorted[key]);
    } catch {
      acc[key] = sorted[key];
    }
    return acc;
  }, {} as any);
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
  | "IN_PROGRESS"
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