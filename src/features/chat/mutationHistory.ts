import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { stableStringify } from "@/lib/idempotencyUtils";
import type { ToolMutationEvent } from "./toolTypes";

export function signMutation(event: ToolMutationEvent, userId: number): ToolMutationEvent {
  const fields = { ...event };
  delete fields.proof;
  const proof = createHmac("sha256", env.AUTH_SECRET)
    .update(stableStringify(["chat-history-v1", userId, JSON.parse(JSON.stringify(fields))]))
    .digest("base64url");
  return { ...fields, proof };
}

export function verifyMutation(event: ToolMutationEvent, userId: number) {
  if (!event || typeof event.proof !== "string" || !/^[\w-]{43}$/.test(event.proof)) return false;
  const expected = signMutation(event, userId).proof!;
  return timingSafeEqual(Buffer.from(event.proof), Buffer.from(expected));
}
