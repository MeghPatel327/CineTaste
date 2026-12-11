import { cleanupExpiredIdempotencyKeys, cleanupExpiredRows, withExclusiveReservation } from "./idempotency";
import { env } from "./env";
import { IdempotencyError } from "./idempotencyUtils";
import { logger } from "./logger";

let nextSweep = 0;

export async function sweepTemporaryRows() {
  if (!env.BASEROW_IDEMPOTENCY_TABLE_ID) return 0;
  try {
    return await withExclusiveReservation(0, "cleanup", "temporary-storage", async () => {
      const keys = await cleanupExpiredIdempotencyKeys();
      const tasks = await cleanupExpiredRows(env.BASEROW_CHAT_TASKS_TABLE_ID);
      return keys + tasks;
    });
  } catch (error) {
    if (error instanceof IdempotencyError && error.code === "BUSY") return 0;
    throw error;
  }
}

export function scheduleTemporaryCleanup(after: (callback: () => Promise<void>) => void) {
  const now = Date.now();
  if (now < nextSweep || !env.BASEROW_IDEMPOTENCY_TABLE_ID) return;
  nextSweep = now + 30 * 60_000;
  after(async () => {
    try {
      await sweepTemporaryRows();
    } catch (error) {
      logger.warn({ module: "temporaryStorageCleanup", action: "SWEEP_FAILED", error });
    }
  });
}
