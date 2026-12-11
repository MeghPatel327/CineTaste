import { baserowCreate, baserowUpdate, baserowGetAll, baserowDelete, BaserowError } from "./baserow";
import { env } from "./env";
import { logger } from "./logger";
import { hashString, hashPayload, stableStringify, IdempotencyError } from "./idempotencyUtils";

export { hashString, hashPayload, stableStringify, IdempotencyError };

export interface IdempotencyKeyRecord {
  id: number;
  user_id: number;
  operation: string;
  key_hash: string;
  request_payload_hash: string;
  response_json: string | null;
  status: "processing" | "completed" | "failed";
  created_at: string;
  expires_at: string;
}

/**
 * Check if an idempotency key exists and handle the request accordingly.
 *
 * @returns
 * - { status: "completed", response: T } if the key exists and is completed
 * - { status: "processing" } if the key exists but is still being processed
 * - { status: "conflict" } if the key exists with a different payload
 * - null if the key doesn't exist (new request)
 *
 * @throws IdempotencyError if storage is unavailable or in-progress
 */
export function validateIdempotencyKey(key: string): void {
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > 256) {
    throw new IdempotencyError("INVALID_KEY", "Idempotency-Key must be a non-empty string up to 256 characters");
  }
}

export async function checkIdempotencyKey<T>(
  userId: number,
  operation: string,
  idempotencyKey: string,
  payload: unknown
): Promise<
  | { status: "completed"; response: T }
  | { status: "processing" }
  | { status: "conflict" }
  | { status: "retry"; recordId: number }
  | null
> {
  validateIdempotencyKey(idempotencyKey);
  const tableId = env.BASEROW_IDEMPOTENCY_TABLE_ID;

  // FAIL CLOSED: If idempotency table is not configured, throw an error
  if (!tableId) {
    logger.error({
      module: "idempotency",
      action: "CHECK_UNAVAILABLE",
      status: "FAILED",
      message: "Idempotency storage unavailable - operation rejected",
      userId,
      operation,
    });
    throw new IdempotencyError("STORAGE_UNAVAILABLE", "Idempotency storage is not configured");
  }

  const keyHash = hashString(`${userId}:${operation}:${idempotencyKey}`);
  const payloadHash = hashPayload(payload);

  try {
    // Server-side Baserow filtering by key_hash and user_id
    const results = await baserowGetAll<IdempotencyKeyRecord>(tableId, {
      filter__key_hash__equal: keyHash,
      filter__user_id__equal: userId.toString(),
    });

    if (results.length === 0) {
      return null; // New request
    }

    const existing = results[0];

    // Check if expired (only expire completed/failed records, never unresolved processing)
    if (
      existing.status !== "processing" &&
      existing.expires_at &&
      new Date(existing.expires_at).getTime() < Date.now()
    ) {
      return { status: "retry", recordId: existing.id };
    }

    // Check if the payload matches
    if (existing.request_payload_hash !== payloadHash) {
      logger.warn({
        module: "idempotency",
        action: "CONFLICT",
        status: "FAILED",
        message: "Idempotency key reused with different payload",
        userId,
        operation,
        keyHash: keyHash.substring(0, 16) + "...",
      });
      return { status: "conflict" };
    }

    // Key exists with same payload
    if (existing.status === "completed") {
      logger.info({
        module: "idempotency",
        action: "REPLAY",
        status: "SUCCESS",
        message: "Returning cached idempotent response",
        userId,
        operation,
      });
      const parsed = existing.response_json ? JSON.parse(existing.response_json) : null;
      return { status: "completed", response: parsed as T };
    }

    if (existing.status === "processing") {
      logger.warn({
        module: "idempotency",
        action: "IN_PROGRESS",
        status: "FAILED",
        message: "Request with same idempotency key is still processing",
        userId,
        operation,
      });
      return { status: "processing" };
    }

    // If failed, allow retry by reusing/resetting the existing record
    return { status: "retry", recordId: existing.id };
  } catch (error) {
    if (error instanceof IdempotencyError) throw error;
    logger.error({
      module: "idempotency",
      action: "CHECK_ERROR",
      status: "FAILED",
      error,
      userId,
      operation,
    });
    // FAIL CLOSED: Storage error means we cannot safely proceed
    throw new IdempotencyError("STORAGE_UNAVAILABLE", "Failed to check idempotency key");
  }
}

/**
 * Attempt to reserve an idempotency key.
 * Returns the created record ID if successfully created, or null if key already exists.
 */
async function tryReserveKey(
  userId: number,
  operation: string,
  idempotencyKey: string,
  payload: unknown
): Promise<number | null> {
  const tableId = env.BASEROW_IDEMPOTENCY_TABLE_ID;

  const keyHash = hashString(`${userId}:${operation}:${idempotencyKey}`);
  const payloadHash = hashPayload(payload);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

  try {
    const created = await baserowCreate<IdempotencyKeyRecord>(tableId, {
      user_id: userId,
      operation,
      key_hash: keyHash,
      request_payload_hash: payloadHash,
      response_json: null,
      status: "processing",
      created_at: now.toISOString(),
      expires_at: expiresAt,
    });
    return created.id;
  } catch (error: any) {
    const isUniqueConflict =
      (error instanceof BaserowError &&
        ((error.status === 400 && error.errorCode === "ERROR_FIELD_DATA_CONSTRAINT") ||
          error.status === 409)) ||
      error?.message?.includes("ERROR_FIELD_DATA_CONSTRAINT") ||
      error?.message?.includes("409") ||
      error?.message?.includes("unique");

    if (isUniqueConflict) {
      return null; // Key already exists — losing concurrent request
    }
    logger.error({
      module: "idempotency",
      action: "RESERVE_ERROR",
      status: "FAILED",
      error,
      userId,
      operation,
    });
    throw new IdempotencyError("STORAGE_UNAVAILABLE", "Failed to create idempotency record");
  }
}

/**
 * Update an idempotency key record with the response directly by record ID.
 */
async function completeIdempotencyKeyInternal(
  userId: number,
  operation: string,
  recordId: number,
  response: unknown,
  success = true
): Promise<boolean> {
  const tableId = env.BASEROW_IDEMPOTENCY_TABLE_ID;

  try {
    await baserowUpdate<IdempotencyKeyRecord>(tableId, recordId, {
      response_json: JSON.stringify(response ?? null),
      status: success ? "completed" : "failed",
    });
    return true;
  } catch (error) {
    logger.error({
      module: "idempotency",
      action: "COMPLETE_ERROR",
      status: "FAILED",
      error,
      userId,
      operation,
      recordId,
    });
    return false;
  }
}

/**
 * Higher-order function to wrap a mutation with idempotency protection.
 * FAILS CLOSED: If idempotency storage is unavailable, throws an error.
 *
 * @throws IdempotencyError if storage unavailable, invalid key, conflict, or in-progress
 */
export async function withIdempotency<T, P>(
  userId: number,
  operation: string,
  idempotencyKey: string | undefined,
  payload: P,
  mutationFn: () => Promise<T>
): Promise<{ data: T; idempotent: boolean }> {
  // If no idempotency key header was provided at all, execute without idempotency
  if (idempotencyKey === undefined) {
    const data = await mutationFn();
    return { data, idempotent: false };
  }

  // Validate key format (rejects empty string "")
  validateIdempotencyKey(idempotencyKey);

  // Check existing key
  const checkResult = await checkIdempotencyKey<T>(userId, operation, idempotencyKey, payload);

  if (checkResult?.status === "completed") {
    return { data: checkResult.response, idempotent: true };
  }

  if (checkResult?.status === "conflict") {
    throw new IdempotencyError("CONFLICT", "Idempotency key reused with different payload");
  }

  if (checkResult?.status === "processing") {
    throw new IdempotencyError("IN_PROGRESS", "Request with same idempotency key is already processing");
  }

  let recordId: number | null = null;
  if (checkResult?.status === "retry") {
    // Re-claim failed/expired record
    const tableId = env.BASEROW_IDEMPOTENCY_TABLE_ID;
    try {
      await baserowUpdate<IdempotencyKeyRecord>(tableId, checkResult.recordId, {
        status: "processing",
        response_json: null,
        request_payload_hash: hashPayload(payload),
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      });
      recordId = checkResult.recordId;
    } catch {
      throw new IdempotencyError("STORAGE_UNAVAILABLE", "Failed to re-reserve idempotency record");
    }
  } else {
    // Attempt to reserve the key atomically via Baserow unique constraint on key_hash
    recordId = await tryReserveKey(userId, operation, idempotencyKey, payload);
  }

  if (!recordId) {
    // Losing concurrent request must NEVER execute the mutation
    throw new IdempotencyError("IN_PROGRESS", "Concurrent request with same idempotency key detected");
  }

  // Execute the mutation
  let data: T;
  let mutationSuccess = false;

  try {
    data = await mutationFn();
    mutationSuccess = true;
  } catch (error) {
    // Mutation itself failed: mark record failed so legitimate retry is possible
    await completeIdempotencyKeyInternal(userId, operation, recordId, { error: String(error) }, false);
    throw error;
  }

  // Record completion; if this fails, leave status as "processing" (uncertain outcome)
  // so blind retries are blocked instead of re-executing.
  if (mutationSuccess) {
    await completeIdempotencyKeyInternal(userId, operation, recordId, data, true);
  }
  return { data, idempotent: false };
}

/**
 * Clean up expired, resolved idempotency keys.
 * Never deletes unresolved "processing" records.
 */
export async function cleanupExpiredIdempotencyKeys(): Promise<number> {
  const tableId = env.BASEROW_IDEMPOTENCY_TABLE_ID;
  if (!tableId) {
    return 0;
  }

  try {
    const nowMs = Date.now();
    const results = await baserowGetAll<IdempotencyKeyRecord>(tableId, {
      filter__status__not_equal: "processing",
    });

    const expired = results.filter(
      (r) => r.status !== "processing" && r.expires_at && new Date(r.expires_at).getTime() < nowMs
    );

    let deleted = 0;
    for (const record of expired) {
      try {
        await baserowDelete(tableId, record.id);
        deleted++;
      } catch (e) {
        logger.warn({ module: "idempotency", action: "CLEANUP_DELETE_ERROR", status: "FAILED", error: e, recordId: record.id });
      }
    }

    logger.info({
      module: "idempotency",
      action: "CLEANUP",
      status: "SUCCESS",
      message: `Deleted ${deleted} expired idempotency keys`,
    });

    return deleted;
  } catch (error) {
    logger.error({
      module: "idempotency",
      action: "CLEANUP_ERROR",
      status: "FAILED",
      error,
    });
    return 0;
  }
}