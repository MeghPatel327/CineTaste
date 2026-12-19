import { withBaserowDeadline, baserowCreate, baserowUpdate, baserowGetAll, baserowDelete, baserowDeleteBatch, BaserowError } from "./baserow";
import { env } from "./env";
import { ACTION_TTL_MS } from "./actionKey";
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
  | { status: "expired" }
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

    if (Date.parse(existing.expires_at) <= Date.now()) return { status: "expired" };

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

    // Legacy failed records can overlap partially applied writes. Require reconciliation.
    return { status: "processing" };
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
  const now = new Date(Date.now());
  const expiresAt = new Date(now.getTime() + ACTION_TTL_MS).toISOString();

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
  } catch (error) {
    const isUniqueConflict = error instanceof BaserowError &&
      ((error.status === 400 && error.errorCode === "ERROR_FIELD_DATA_CONSTRAINT") || error.status === 409);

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
  response: unknown
): Promise<boolean> {
  const tableId = env.BASEROW_IDEMPOTENCY_TABLE_ID;

  try {
    await baserowUpdate<IdempotencyKeyRecord>(tableId, recordId, {
      response_json: JSON.stringify(response ?? null),
      status: "completed",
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

  if (checkResult?.status === "expired") {
    throw new IdempotencyError("EXPIRED", "This action has expired.");
  }

  const recordId = await tryReserveKey(userId, operation, idempotencyKey, payload);

  if (!recordId) {
    // Losing concurrent request must NEVER execute the mutation
    throw new IdempotencyError("IN_PROGRESS", "Concurrent request with same idempotency key detected");
  }

  // A rejected request can follow a partially applied multi-row mutation.
  // Retain the reservation if its outcome cannot be proven.
  let data: T;
  try {
    data = await mutationFn();
  } catch (error) {
    // A busy exclusive reservation guarantees that the protected mutation never started.
    if (error instanceof IdempotencyError && error.code === "BUSY") {
      await baserowDelete(env.BASEROW_IDEMPOTENCY_TABLE_ID, recordId);
    }
    throw error;
  }
  await completeIdempotencyKeyInternal(userId, operation, recordId, data);
  return { data, idempotent: false };
}

export async function withExclusiveReservation<T>(
  userId: number,
  operation: string,
  key: string,
  execute: (abandoned: boolean) => Promise<T>,
): Promise<T> {
  const tableId = env.BASEROW_IDEMPOTENCY_TABLE_ID;
  if (!tableId) throw new IdempotencyError("STORAGE_UNAVAILABLE", "Reservation storage is not configured.");
  let recordId = await tryReserveKey(userId, operation, key, {});
  let abandoned = false;
  if (!recordId) {
    const [existing] = await baserowGetAll<IdempotencyKeyRecord>(tableId, {
      filter__key_hash__equal: hashString(`${userId}:${operation}:${key}`),
    });
    // The stale reservation interval exceeds the longest route duration (100 seconds).
    if (existing && Date.parse(existing.created_at) <= Date.now() - 120_000) {
      await baserowDelete(tableId, existing.id);
      abandoned = true;
    }
    if (!existing || abandoned) recordId = await tryReserveKey(userId, operation, key, {});
  }
  if (!recordId) throw new IdempotencyError("BUSY", "Another request is processing this action.");
  try {
    return await execute(abandoned);
  } finally {
    await withBaserowDeadline(AbortSignal.timeout(3000), () => baserowDelete(tableId, recordId)).catch(error => {
      logger.warn({ module: "idempotency", action: "RELEASE_ERROR", error });
    });
  }
}

/** Baserow date filters are day-granular. Confirm the exact timestamp locally. */
export async function cleanupExpiredRows(tableId: string, now = Date.now()): Promise<number> {
  if (!tableId) return 0;
  const utcDay = new Date(now).toISOString().slice(0, 10);
  const candidates = await baserowGetAll<{ id: number; expires_at: string }>(tableId, {
    filter__expires_at__date_is_on_or_before: `UTC?${utcDay}`,
  });
  let deleted = 0;
  const expired = candidates.filter(row => Date.parse(row.expires_at) <= now);
  for (let offset = 0; offset < expired.length; offset += 50) {
    const ids = expired.slice(offset, offset + 50).map(row => row.id);
    try {
      await baserowDeleteBatch(tableId, ids);
      deleted += ids.length;
    } catch (error) {
      // A concurrent sweep or a lost response may have already removed some IDs.
      // Only fall back on a definitive batch rejection. Transient failures retry next sweep.
      if (!(error instanceof BaserowError) || ![400, 404, 405].includes(error.status)) throw error;
      for (const id of ids) {
        await baserowDelete(tableId, id);
        deleted++;
      }
    }
  }
  return deleted;
}

export async function cleanupExpiredIdempotencyKeys(): Promise<number> {
  return cleanupExpiredRows(env.BASEROW_IDEMPOTENCY_TABLE_ID);
}
