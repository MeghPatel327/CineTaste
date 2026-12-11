import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.BASEROW_IDEMPOTENCY_TABLE_ID = "1376231";
process.env.BASEROW_MOVIES_TABLE_ID = "999001";
process.env.BASEROW_USERS_TABLE_ID = "999002";
process.env.BASEROW_API_TOKEN = "test-token";

const { handleApiError } = await import("../src/lib/apiResponse.ts");
const { ApiError } = await import("../src/lib/ApiError.ts");
const { IdempotencyError } = await import("../src/lib/idempotencyUtils.ts");
const { withIdempotency, cleanupExpiredIdempotencyKeys } = await import("../src/lib/idempotency.ts");
const { normalizeRow } = await import("../src/lib/baserow.ts");
const { userRowSchema } = await import("../src/features/auth/userRepository.ts");
const { moveMovieUp, moveQueueItemToPosition, reorderQueue } = await import("../src/features/movies/queueService.ts");

describe("HTTP Error Mapping (handleApiError)", () => {
  test("maps IdempotencyError INVALID_KEY to HTTP 400", async () => {
    const res = handleApiError(new IdempotencyError("INVALID_KEY", "Empty key"));
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error_code, "IDEMPOTENCY_INVALID_KEY");
  });

  test("maps IdempotencyError CONFLICT to HTTP 409", async () => {
    const res = handleApiError(new IdempotencyError("CONFLICT", "Different payload"));
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.error_code, "IDEMPOTENCY_CONFLICT");
  });

  test("maps IdempotencyError IN_PROGRESS to HTTP 409", async () => {
    const res = handleApiError(new IdempotencyError("IN_PROGRESS", "Already processing"));
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.error_code, "IDEMPOTENCY_IN_PROGRESS");
  });

  test("maps IdempotencyError STORAGE_UNAVAILABLE to HTTP 503", async () => {
    const res = handleApiError(new IdempotencyError("STORAGE_UNAVAILABLE", "Down"));
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error_code, "IDEMPOTENCY_STORAGE_UNAVAILABLE");
  });

  test("maps ApiError to its statusCode", async () => {
    const res = handleApiError(new ApiError(403, "FORBIDDEN", "Nope"));
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error_code, "FORBIDDEN");
  });
});

describe("Boolean and Numeric Normalization", () => {
  test("preserves boolean blocked field on userRowSchema", () => {
    const rowTrue = normalizeRow({ id: "42", username: "007", blocked: true }, userRowSchema);
    const rowFalse = normalizeRow({ id: "43", username: "008", blocked: false }, userRowSchema);
    const rowStr = normalizeRow({ id: "44", username: "009", blocked: "true" }, userRowSchema);
    const rowZero = normalizeRow({ id: "45", username: "010", blocked: 0 }, userRowSchema);

    assert.equal(rowTrue.id, 42);
    assert.equal(rowTrue.username, "007");
    assert.equal(rowTrue.blocked, true);
    assert.equal(rowFalse.blocked, false);
    assert.equal(rowStr.blocked, true);
    assert.equal(rowZero.blocked, false);
  });

  test("rejects NaN and Infinity in numeric fields", () => {
    const row = normalizeRow({ rating: Infinity, runtime: "not-a-num" }, { rating: "number", runtime: "number" });
    assert.equal(row.rating, null);
    assert.equal(row.runtime, null);
  });
});

describe("Persistent Idempotency (Server Mock Integration)", () => {
  let originalFetch;
  let idempotencyStore;
  let nextRowId;
  let failNextPatch;
  let simulateUniqueRace;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    idempotencyStore = [];
    nextRowId = 100;
    failNextPatch = false;
    simulateUniqueRace = false;

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      const method = (init.method || "GET").toUpperCase();

      if (urlStr.includes("/table/1376231/")) {
        const parsedUrl = new URL(urlStr);
        if (method === "GET") {
          const keyHash = parsedUrl.searchParams.get("filter__key_hash__equal");
          const userId = parsedUrl.searchParams.get("filter__user_id__equal");
          const notStatus = parsedUrl.searchParams.get("filter__status__not_equal");
          let results = [...idempotencyStore];
          if (keyHash) results = results.filter((r) => r.key_hash === keyHash);
          if (userId) results = results.filter((r) => String(r.user_id) === userId);
          if (notStatus) results = results.filter((r) => r.status !== notStatus);
          return new Response(JSON.stringify({ count: results.length, next: null, results }), { status: 200 });
        }
        if (method === "POST" && new URL(urlStr).pathname.endsWith("/batch-delete/")) {
          const { items } = JSON.parse(init.body);
          idempotencyStore = idempotencyStore.filter(row => !items.includes(row.id));
          return new Response(null, { status: 204 });
        }
        if (method === "POST") {
          const body = JSON.parse(init.body);
          if (simulateUniqueRace || idempotencyStore.some((r) => r.key_hash === body.key_hash)) {
            return new Response(
              JSON.stringify({ error: "ERROR_FIELD_DATA_CONSTRAINT", detail: "Duplicate key_hash" }),
              { status: 400 }
            );
          }
          const created = { id: nextRowId++, ...body };
          idempotencyStore.push(created);
          return new Response(JSON.stringify(created), { status: 200 });
        }
        if (method === "PATCH") {
          if (failNextPatch) {
            failNextPatch = false;
            return new Response(JSON.stringify({ error: "SERVER_ERROR" }), { status: 500 });
          }
          const rowId = Number(urlStr.match(/\/1376231\/(\d+)\//)?.[1]);
          const body = JSON.parse(init.body);
          const idx = idempotencyStore.findIndex((r) => r.id === rowId);
          if (idx === -1) return new Response("Not found", { status: 404 });
          idempotencyStore[idx] = { ...idempotencyStore[idx], ...body };
          return new Response(JSON.stringify(idempotencyStore[idx]), { status: 200 });
        }
        if (method === "DELETE") {
          const rowId = Number(urlStr.match(/\/1376231\/(\d+)\//)?.[1]);
          idempotencyStore = idempotencyStore.filter((r) => r.id !== rowId);
          return new Response(null, { status: 204 });
        }
      }

      return new Response("Not found", { status: 404 });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("new mutation executes once, retry replays cached response, new key executes again", async () => {
    let execCount = 0;
    const r1 = await withIdempotency(1, "update_movie", "key-A", { id: 127, rating: 8 }, async () => {
      execCount++;
      return { id: 127, rating: 8 };
    });
    assert.equal(r1.idempotent, false);
    assert.equal(execCount, 1);

    // Retry same key + payload -> replay
    const r2 = await withIdempotency(1, "update_movie", "key-A", { id: 127, rating: 8 }, async () => {
      execCount++;
      return { id: 127, rating: 8 };
    });
    assert.equal(r2.idempotent, true);
    assert.equal(r2.data.rating, 8);
    assert.equal(execCount, 1);

    // New key with updated rating -> executes independently
    const r3 = await withIdempotency(1, "update_movie", "key-B", { id: 127, rating: 9 }, async () => {
      execCount++;
      return { id: 127, rating: 9 };
    });
    assert.equal(r3.idempotent, false);
    assert.equal(r3.data.rating, 9);
    assert.equal(execCount, 2);
  });

  test("conflicting payload with same key throws CONFLICT", async () => {
    await withIdempotency(1, "update_movie", "key-C", { id: 127, rating: 8 }, async () => ({ ok: true }));
    await assert.rejects(
      () => withIdempotency(1, "update_movie", "key-C", { id: 127, rating: 9 }, async () => ({ ok: true })),
      (err) => err instanceof IdempotencyError && err.code === "CONFLICT"
    );
  });

  test("empty idempotency key throws INVALID_KEY", async () => {
    await assert.rejects(
      () => withIdempotency(1, "update_movie", "   ", { id: 127 }, async () => ({ ok: true })),
      (err) => err instanceof IdempotencyError && err.code === "INVALID_KEY"
    );
  });

  test("duplicate reservation loser cannot execute mutation", async () => {
    simulateUniqueRace = true;
    let executed = false;
    await assert.rejects(
      () =>
        withIdempotency(1, "update_movie", "key-race", { id: 127 }, async () => {
          executed = true;
          return { ok: true };
        }),
      (err) => err instanceof IdempotencyError && err.code === "IN_PROGRESS"
    );
    assert.equal(executed, false);
  });

  test("uncertain completion leaves status processing and blocks unsafe retry", async () => {
    failNextPatch = true;
    let execCount = 0;
    const res = await withIdempotency(1, "update_movie", "key-uncertain", { id: 127 }, async () => {
      execCount++;
      return { ok: true };
    });
    assert.equal(res.data.ok, true);
    assert.equal(execCount, 1);
    assert.equal(idempotencyStore[0].status, "processing");

    // Subsequent retry must be blocked with IN_PROGRESS, NOT re-executed
    await assert.rejects(
      () =>
        withIdempotency(1, "update_movie", "key-uncertain", { id: 127 }, async () => {
          execCount++;
          return { ok: true };
        }),
      (err) => err instanceof IdempotencyError && err.code === "IN_PROGRESS"
    );
    assert.equal(execCount, 1);
  });

  test("void mutation result replays cleanly without re-executing", async () => {
    let execCount = 0;
    await withIdempotency(1, "delete_movie", "key-del", { id: 127 }, async () => {
      execCount++;
    });
    const replay = await withIdempotency(1, "delete_movie", "key-del", { id: 127 }, async () => {
      execCount++;
    });
    assert.equal(replay.idempotent, true);
    assert.equal(execCount, 1);
  });

  test("cleanupExpiredIdempotencyKeys deletes expired completed and abandoned rows and preserves active operations", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 60_000).toISOString();
    idempotencyStore.push(
      { id: 1, key_hash: "h1", status: "completed", expires_at: past },
      { id: 2, key_hash: "h2", status: "processing", expires_at: past },
      { id: 3, key_hash: "h3", status: "completed", expires_at: future }
    );
    const deleted = await cleanupExpiredIdempotencyKeys();
    assert.equal(deleted, 2);
    assert.deepEqual(
      idempotencyStore.map((r) => r.id),
      [3]
    );
  });
});

describe("Queue Integrity (moveMovieUp, moveQueueItemToPosition, reorderQueue)", () => {
  let originalFetch;
  let moviesDb;
  let lockId;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    lockId = 200;
    moviesDb = [
      { id: 1, username: "alice", movie_name: "A", status: "pending", watch_order_rank: 1 },
      { id: 2, username: "alice", movie_name: "B", status: "pending", watch_order_rank: 5 }, // gap
      { id: 3, username: "alice", movie_name: "C", status: "pending", watch_order_rank: 5 }, // duplicate
      { id: 4, username: "bob", movie_name: "D", status: "pending", watch_order_rank: 1 },
    ];

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      const method = (init.method || "GET").toUpperCase();
      if (urlStr.includes("/table/1376231/")) {
        if (method === "POST") return Response.json({ id: lockId++, ...JSON.parse(init.body) });
        if (method === "DELETE") return new Response(null, { status: 204 });
      }
      if (urlStr.includes("/table/999001/")) {
        if (method === "GET") {
          const uname = new URL(urlStr).searchParams.get("filter__username__equal");
          const rows = uname ? moviesDb.filter((m) => m.username === uname) : moviesDb;
          return new Response(JSON.stringify({ count: rows.length, next: null, results: rows }), { status: 200 });
        }
        if (method === "PATCH") {
          const rowId = Number(urlStr.match(/\/999001\/(\d+)\//)?.[1]);
          const body = JSON.parse(init.body);
          const idx = moviesDb.findIndex((m) => m.id === rowId);
          moviesDb[idx] = { ...moviesDb[idx], ...body };
          return new Response(JSON.stringify(moviesDb[idx]), { status: 200 });
        }
      }
      return new Response("Not found", { status: 404 });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("moveMovieUp repairs gaps/duplicates and maintains sequential 1..N ranks", async () => {
    const res = await moveMovieUp(3, 1, "alice");
    assert.equal(res.data.moved.id, 3);
    assert.equal(res.data.moved.watch_order_rank, 2);
    const aliceRanks = moviesDb
      .filter((m) => m.username === "alice")
      .sort((a, b) => a.watch_order_rank - b.watch_order_rank)
      .map((m) => [m.id, m.watch_order_rank]);
    assert.deepEqual(aliceRanks, [[1, 1], [3, 2], [2, 3]]);
  });

  test("moveQueueItemToPosition moves item to position 1 cleanly", async () => {
    const res = await moveQueueItemToPosition(3, 1, 1, "alice");
    assert.equal(res.data.moved.watch_order_rank, 1);
    assert.deepEqual(
      res.data.queue.map((m) => [m.id, m.watch_order_rank]),
      [[3, 1], [1, 2], [2, 3]]
    );
  });

  test("reorderQueue rejects movie owned by another user", async () => {
    await assert.rejects(
      () => reorderQueue([4, 1], 1, "alice"),
      (err) => err instanceof ApiError && err.statusCode === 400
    );
  });
});
