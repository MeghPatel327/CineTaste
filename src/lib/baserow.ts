import { setTimeout as sleep } from "node:timers/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { env } from "./env";
import { logger } from "./logger";

export class BaserowError extends Error {
  public readonly status: number;
  public readonly errorCode: string | null;
  public readonly detail?: string;

  constructor(
    status: number,
    errorCode: string | null,
    message: string,
    detail?: string
  ) {
    super(message);
    this.name = "BaserowError";
    this.status = status;
    this.errorCode = errorCode;
    this.detail = detail;
  }
}

function parseBaserowErrorPayload(raw: string): { errorCode: string | null; detail?: string } {
  try {
    const parsed = JSON.parse(raw);
    return {
      errorCode: typeof parsed?.error === "string" ? parsed.error : null,
      detail: typeof parsed?.detail === "string" ? parsed.detail : undefined,
    };
  } catch {
    return { errorCode: null };
  }
}

const defaultHeaders = {
  Authorization: `Token ${env.BASEROW_API_TOKEN}`,
  "Content-Type": "application/json",
};

/**
 * Field type definitions for schema-aware normalization.
 * Each entry maps a table type identifier to its field type definitions.
 */
export type FieldType = "number" | "string" | "select" | "date" | "text" | "url" | "long_text" | "boolean";

export interface FieldSchema {
  [key: string]: FieldType;
}

// Register numeric fields by table name/type identifier
export const numericFields: Record<string, Set<string>> = {
  // MovieRow numeric fields
  "movies": new Set(["id", "rating", "watch_order_rank", "tmdb_id", "release_year", "runtime"]),
  // Users table numeric fields
  "users": new Set(["id"]),
  // Recommendation profile numeric fields
  "recommendation_profile": new Set(["id"]),
  // Recommendation sets
  "recommendation_sets": new Set(["id", "item_count"]),
  // Idempotency keys
  "idempotency_keys": new Set(["user_id"]),
};

/**
 * Baserow single_select fields return objects like { id, value, color }.
 * This normalizer flattens them to plain string values so our app
 * can work with them transparently.
 *
 * Numeric fields in the valueSchema are converted from strings to numbers.
 */
export function normalizeRow<T>(row: Record<string, unknown>, valueSchema?: FieldSchema): T {
  const normalized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(row)) {
    if (val && typeof val === "object" && !Array.isArray(val) && "value" in val) {
      // Single-select field: extract the value
      const extracted = val.value;
      normalized[key] = extracted;
    } else if (valueSchema?.[key] === "boolean") {
      if (typeof val === "boolean") {
        normalized[key] = val;
      } else if (typeof val === "number") {
        normalized[key] = val !== 0;
      } else if (typeof val === "string") {
        const s = val.trim().toLowerCase();
        normalized[key] = s === "true" || s === "1";
      } else {
        normalized[key] = false;
      }
    } else if (valueSchema?.[key] === "number") {
      // Schema-defined numeric field: convert to number
      if (typeof val === "string" && val.trim() !== "") {
        const num = Number(val);
        normalized[key] = isFinite(num) && !isNaN(num) ? num : null;
      } else if (typeof val === "number") {
        normalized[key] = isFinite(val) ? val : null;
      } else {
        normalized[key] = null;
      }
    } else {
      normalized[key] = val;
    }
  }
  return normalized as T;
}

/**
 * Retry-aware fetch wrapper. Retries on network errors and 429/5xx responses.
 * Uses exponential backoff: 500ms, 1000ms, 2000ms.
 */
const requestDeadline = new AsyncLocalStorage<AbortSignal>();

export function withBaserowDeadline<T>(signal: AbortSignal, run: () => Promise<T>) {
  return requestDeadline.run(signal, run);
}

async function fetchWithRetry(
  url: string,
  options: RequestInit,
  retries = 3
): Promise<Response> {
  let lastError: Error | null = null;
  const method = (options.method || "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD";
  const deadline = requestDeadline.getStore();

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (deadline?.aborted) throw deadline.reason;
    try {
      const requestSignal = options.signal ?? deadline ?? AbortSignal.timeout(15_000);
      const fetchOptions: RequestInit = {
        ...options,
        cache: "no-store",
        redirect: "error",
        signal: deadline ? AbortSignal.any([requestSignal, deadline]) : requestSignal,
      };
      const start = Date.now();
      const response = await fetch(url, fetchOptions);
      const durationMs = Date.now() - start;

      // Retry reads on 429 or 5xx; retry writes ONLY on 429 (rate limit before execution)
      const shouldRetryStatus = response.status === 429 || (isRead && response.status >= 500);
      if (shouldRetryStatus && attempt < retries) {
        logger.warn({ module: "baserow", action: "FETCH_RETRY", status: "FAILED", durationMs, message: `Retrying Baserow request: ${response.status} on ${url}` });
        const retryAfter = Number(response.headers.get("retry-after"));
        const delay = retryAfter > 0 ? Math.min(3_000, retryAfter * 1_000) : 500 * Math.pow(2, attempt);
        await sleep(delay, undefined, { signal: deadline });
        continue;
      }

      logger.debug({ module: "baserow", action: "FETCH", status: "SUCCESS", durationMs, message: `Baserow request succeeded: ${response.status} on ${url}` });

      return response;
    } catch (error) {
      lastError = error as Error;
      // Never blindly retry non-idempotent writes on network/timeout errors
      if (isRead && attempt < retries && !deadline?.aborted) {
        logger.warn({ module: "baserow", action: "FETCH_RETRY", status: "FAILED", error: lastError, message: `Retrying Baserow request on error for ${url}` });
        const delay = 500 * Math.pow(2, attempt);
        await sleep(delay, undefined, { signal: deadline });
        continue;
      }
      break;
    }
  }

  throw lastError || new Error("fetchWithRetry: all retries exhausted");
}

export async function baserowGetAll<T>(tableId: string, queryParams: Record<string, string> = {}, schema?: FieldSchema): Promise<T[]> {
  if (!tableId || !tableId.trim() || !env.BASEROW_API_TOKEN) {
    return [];
  }
  let allResults: T[] = [];
  const url = new URL(`${env.BASEROW_API_URL}/api/database/rows/table/${tableId}/`);
  url.searchParams.append("user_field_names", "true");
  url.searchParams.append("size", "200"); // Maximum allowed size per request

  for (const [key, value] of Object.entries(queryParams)) {
    url.searchParams.append(key, value);
  }

  let currentUrl: string | null = url.toString();

  const visited = new Set<string>();
  while (currentUrl) {
    if (visited.has(currentUrl)) throw new Error("Baserow returned a pagination cycle");
    visited.add(currentUrl);
    const response = await fetchWithRetry(currentUrl, {
      method: "GET",
      headers: defaultHeaders,
    });

    if (!response.ok) {
      const msg = `Baserow GET Error: ${response.status} ${response.statusText}`;
      logger.error({ module: "baserow", action: "GET_ALL", status: "FAILED", message: msg, tableId });
      throw new Error(msg);
    }

    const data = await response.json();
    const normalizedResults = data.results.map((row: Record<string, unknown>) => normalizeRow<T>(row, schema));
    allResults = allResults.concat(normalizedResults);

    if (!data.next) break;
    if (typeof data.next !== "string") throw new Error("Invalid Baserow pagination URL");
    const next: URL = new URL(data.next, currentUrl);
    if (url.protocol === "https:" && next.protocol === "http:") next.protocol = "https:";
    if (next.origin !== url.origin || next.username || next.password || next.pathname !== url.pathname) {
      throw new Error("Unexpected Baserow pagination destination");
    }
    currentUrl = next.href;
  }

  return allResults;
}

export async function baserowCreate<T>(tableId: string, data: Record<string, unknown>, schema?: FieldSchema): Promise<T> {
  const url = new URL(`${env.BASEROW_API_URL}/api/database/rows/table/${tableId}/?user_field_names=true`);

  const response = await fetchWithRetry(url.toString(), {
    method: "POST",
    headers: defaultHeaders,
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    const { errorCode, detail } = parseBaserowErrorPayload(raw);
    const msg = `Baserow POST Error: ${response.status} ${response.statusText}${errorCode ? ` (${errorCode})` : ""}`;
    logger.error({ module: "baserow", action: "CREATE", status: "FAILED", message: msg, tableId });
    throw new BaserowError(response.status, errorCode, msg, detail);
  }

  const result = await response.json();
  return normalizeRow<T>(result, schema);
}

export async function baserowUpdate<T>(tableId: string, rowId: number, data: Record<string, unknown>, schema?: FieldSchema): Promise<T> {
  const url = new URL(`${env.BASEROW_API_URL}/api/database/rows/table/${tableId}/${rowId}/?user_field_names=true`);

  const response = await fetchWithRetry(url.toString(), {
    method: "PATCH",
    headers: defaultHeaders,
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    const { errorCode, detail } = parseBaserowErrorPayload(raw);
    const msg = `Baserow PATCH Error: ${response.status} ${response.statusText}${errorCode ? ` (${errorCode})` : ""}`;
    logger.error({ module: "baserow", action: "UPDATE", status: "FAILED", message: msg, tableId, rowId });
    throw new BaserowError(response.status, errorCode, msg, detail);
  }

  const result = await response.json();
  return normalizeRow<T>(result, schema);
}

export async function baserowGet<T>(tableId: string, rowId: number, schema?: FieldSchema): Promise<T | null> {
  const url = `${env.BASEROW_API_URL}/api/database/rows/table/${tableId}/${rowId}/?user_field_names=true`;

  try {
    const response = await fetchWithRetry(url, {
      method: "GET",
      headers: defaultHeaders,
    });

    if (response.status === 404) return null;

    if (!response.ok) {
      const msg = `Baserow GET Row Error: ${response.status} ${response.statusText}`;
      logger.error({ module: "baserow", action: "GET_ROW", status: "FAILED", message: msg, tableId, rowId });
      throw new Error(msg);
    }

    const result = await response.json();
    return normalizeRow<T>(result, schema);
  } catch (error) {
    if (error instanceof Error && error.message.includes("404")) return null;
    throw error;
  }
}

export async function baserowDeleteBatch(tableId: string, ids: number[]): Promise<void> {
  const url = `${env.BASEROW_API_URL}/api/database/rows/table/${tableId}/batch-delete/`;
  const response = await fetchWithRetry(url, {
    method: "POST",
    headers: defaultHeaders,
    body: JSON.stringify({ items: ids }),
  });
  if (!response.ok) throw new BaserowError(response.status, null, "Baserow batch deletion failed.");
}

export async function baserowMoveRow(tableId: string, rowId: number, beforeId?: number): Promise<void> {
  const url = new URL(`${env.BASEROW_API_URL}/api/database/rows/table/${tableId}/${rowId}/move/`);
  if (beforeId !== undefined) url.searchParams.set("before_id", String(beforeId));
  const response = await fetchWithRetry(url.toString(), { method: "PATCH", headers: defaultHeaders });
  if (!response.ok) {
    const { errorCode } = parseBaserowErrorPayload(await response.text().catch(() => ""));
    throw new BaserowError(response.status, errorCode, "Baserow could not move the row.");
  }
}

export async function baserowDelete(tableId: string, rowId: number): Promise<void> {
  const url = new URL(`${env.BASEROW_API_URL}/api/database/rows/table/${tableId}/${rowId}/`);

  const response = await fetchWithRetry(url.toString(), {
    method: "DELETE",
    headers: defaultHeaders,
  });

  if (!response.ok && response.status !== 404) {
    const msg = `Baserow DELETE Error: ${response.status} ${response.statusText}`;
    logger.error({ module: "baserow", action: "DELETE", status: "FAILED", message: msg, tableId, rowId });
    throw new Error(msg);
  }
}
