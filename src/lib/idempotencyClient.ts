"use client";

/**
 * Client-side idempotency key management.
 * Implements a per-logical-action lifecycle:
 * - Generates a fresh UUID key for each new logical action.
 * - Prevents duplicate submissions while an action is pending.
 * - Reuses the same key only on retry after an uncertain outcome (network error / 5xx).
 * - Releases the action state after a definitive outcome (2xx / 4xx).
 */

import { useCallback, useRef } from "react";

interface ActionState {
  key: string;
  status: "pending" | "uncertain";
}

/**
 * Generate a new UUID for idempotency keys
 */
export function generateIdempotencyKey(): string {
  return crypto.randomUUID();
}

export async function getServerActionKey(scope: "chat" | "manual", signal?: AbortSignal) {
  const response = await fetch(`/api/action-key?scope=${scope}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Could not start a protected action.");
  const { key } = await response.json();
  if (typeof key !== "string") throw new Error("Invalid action identity.");
  return key;
}

function stablePayloadString(payload: unknown): string {
  if (payload === null) return "null";
  if (payload === undefined) return "undefined";
  if (typeof payload !== "object") return JSON.stringify(payload);
  if (Array.isArray(payload)) {
    return "[" + payload.map(stablePayloadString).join(",") + "]";
  }
  const keys = Object.keys(payload as Record<string, unknown>).sort();
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${stablePayloadString((payload as Record<string, unknown>)[k])}`).join(",") + "}";
}

/**
 * Centralized mutation lifecycle hook.
 */
export function useIdempotentMutation() {
  const actionsRef = useRef<Map<string, ActionState>>(new Map());
  const inFlightRef = useRef<Set<string>>(new Set());

  const run = useCallback(
    async (
      actionType: string,
      entityId: string | number | undefined | null,
      payload: unknown,
      fetcher: (idempotencyKey: string) => Promise<Response>
    ): Promise<{ response: Response; blocked: false } | { response: null; blocked: true }> => {
      const scopeKey = `${actionType}:${entityId ?? "new"}`;
      if (inFlightRef.current.has(scopeKey)) {
        return { response: null, blocked: true };
      }

      const actionSignature = `${scopeKey}:${stablePayloadString(payload)}`;
      const existing = actionsRef.current.get(actionSignature);
      const hasUncertainAction = [...actionsRef.current].some(([signature, action]) =>
        signature.startsWith(`${scopeKey}:`) && action.status === "uncertain"
      );
      if (hasUncertainAction && !existing) return { response: null, blocked: true };
      inFlightRef.current.add(scopeKey);
      let key = existing?.key;

      try {
        key ??= await getServerActionKey("manual");
        actionsRef.current.set(actionSignature, { key, status: "pending" });
        const response = await fetcher(key);
        if (response.status === 409) {
          // Retain key for IDEMPOTENCY_IN_PROGRESS; release on definitive CONFLICT
          let errorCode: string | null = null;
          try {
            const cloned = response.clone();
            const body = await cloned.json();
            errorCode = body?.error_code || body?.code || null;
          } catch {
            // ignore parse error
          }
          if (errorCode === "IDEMPOTENCY_IN_PROGRESS" || errorCode === "IN_PROGRESS") {
            actionsRef.current.set(actionSignature, { key, status: "uncertain" });
          } else if (errorCode !== "IDEMPOTENCY_BUSY") {
            actionsRef.current.delete(actionSignature);
          }
        } else if (response.status < 500) {
          actionsRef.current.delete(actionSignature);
        } else {
          actionsRef.current.set(actionSignature, { key, status: "uncertain" });
        }
        return { response, blocked: false };
      } catch (error) {
        if (key) actionsRef.current.set(actionSignature, { key, status: "uncertain" });
        throw error;
      } finally {
        inFlightRef.current.delete(scopeKey);
      }
    },
    []
  );

  const settle = useCallback((actionType: string, entityId: string | number, payload: unknown) => {
    actionsRef.current.delete(`${actionType}:${entityId}:${stablePayloadString(payload)}`);
  }, []);

  return { run, settle };
}

/**
 * Legacy hook preserved for backwards compatibility.
 * Prefer `useIdempotentMutation` for new code.
 */
export function useIdempotencyKey(actionType: string, entityId?: number | string) {
  const keyRef = useRef<{ key: string; createdAt: number } | null>(null);

  const getKey = useCallback((): string => {
    if (!keyRef.current) {
      keyRef.current = {
        key: generateIdempotencyKey(),
        createdAt: Date.now(),
      };
    }
    return keyRef.current.key;
  }, []);

  const resetKey = useCallback(() => {
    keyRef.current = null;
  }, []);

  const getActionIdentifier = useCallback((): string => {
    const id = entityId ?? "new";
    return `${actionType}:${id}`;
  }, [actionType, entityId]);

  return { getKey, resetKey, getActionIdentifier };
}

/**
 * Helper to add idempotency key to fetch options
 */
export function withIdempotencyKey<T extends RequestInit>(
  init: T,
  key: string
): T {
  return {
    ...init,
    headers: {
      ...init.headers,
      "Idempotency-Key": key,
    },
  };
}

/**
 * Handle idempotency error responses
 */
export function isIdempotencyError(response: Response): boolean {
  return response.status === 409;
}

/**
 * Extract normalized idempotency error code from response
 */
export async function getIdempotencyErrorCode(response: Response): Promise<string | null> {
  try {
    const data = await response.json();
    const raw: string | null = data.error_code || data.code || data.message?.split(":")[0] || null;
    if (!raw) return null;
    return raw.startsWith("IDEMPOTENCY_") ? raw.slice("IDEMPOTENCY_".length) : raw;
  } catch {
    return null;
  }
}
