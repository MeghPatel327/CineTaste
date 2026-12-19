import { test } from "node:test";
import assert from "node:assert/strict";

process.env.BASEROW_API_TOKEN = "fixture-token";
process.env.BASEROW_MOVIES_TABLE_ID = "41";
process.env.BASEROW_IDEMPOTENCY_TABLE_ID = "42";
process.env.BASEROW_CHAT_TASKS_TABLE_ID = "43";
process.env.TMDB_API_KEY = "fixture-token";
process.env.CRON_SECRET = "fixture-cron";

const { runTaskWindow } = await import("../src/features/chat/chatTaskService.ts");
const { issueActionKey, validateActionKey, ACTION_TTL_MS } = await import("../src/lib/actionKey.ts");
const { baserowGetAll } = await import("../src/lib/baserow.ts");
const { cleanupExpiredIdempotencyKeys, withIdempotency } = await import("../src/lib/idempotency.ts");
const { scheduleTemporaryCleanup } = await import("../src/lib/temporaryStorageCleanup.ts");
const { GET: runCron } = await import("../src/app/api/cron/cleanup/route.ts");
const { createPendingConfirmation, verifyConfirmationToken } = await import("../src/features/chat/confirmationStore.ts");
const { GeminiProviderError } = await import("../src/lib/gemini.ts");
const { getWatchLinks } = await import("../src/lib/watchLinks.ts");
const { getVisibleToolBadges } = await import("../src/features/chat/chatTurnHelpers.ts");

const ctx = { userId: 1, username: "alice", role: "user" };
const start = Date.parse("2026-12-01T00:00:00Z");
const title = "Disposable Chhello Divas";
const batch = (...calls) => JSON.stringify({ type: "tool_calls", calls });
const call = (step, tool, args) => ({ step, tool, args });

function fixture(t) {
  let now = start;
  let id = 200;
  const tables = new Map([["41", new Map()], ["42", new Map()], ["43", new Map()]]);
  const movies = tables.get("41");
  const keys = tables.get("42");
  const tasks = tables.get("43");
  const writes = [];
  const onFetch = { before: undefined, after: undefined };
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method || "GET";
    if (url.hostname === "api.themoviedb.org" && method === "GET") {
      return Response.json({
        id: 777, title, runtime: 120, release_date: "2015-01-01",
        original_language: "gu", poster_path: null, genres: [],
      });
    }
    assert.equal(url.origin, "https://api.baserow.io", "no request to an unexpected host");
    assert.equal(init.redirect, "error");
    const [, tableId, suffix] = url.pathname.match(/\/table\/(\d+)\/(?:([^/]+)\/)?/) || [];
    const table = tables.get(tableId);
    if (!table) return Response.json({ error: "NOT_FOUND" }, { status: 404 });
    const rowId = Number(suffix);
    const body = init.body && JSON.parse(init.body);
    const interrupted = await onFetch.before?.({ tableId, method, url, body });
    if (interrupted) return interrupted;
    let response;
    if (method === "GET" && rowId) {
      response = table.has(rowId) ? Response.json(table.get(rowId)) : new Response(null, { status: 404 });
    } else if (method === "GET") {
      const rows = [...table.values()].filter(row => [...url.searchParams].every(([name, value]) => {
        if (name === "filter__expires_at__date_is_on_or_before") return row.expires_at.slice(0, 10) <= value.slice(4);
        const field = /^filter__(.+)__equal$/.exec(name)?.[1];
        return !field || String(row[field]) === value;
      }));
      const size = 2;
      const page = Number(url.searchParams.get("page") || 1);
      const next = new URL(url);
      next.protocol = "http:";
      next.searchParams.set("page", String(page + 1));
      response = Response.json({ results: rows.slice((page - 1) * size, page * size), next: rows.length > page * size ? next.href : null });
    } else if (method === "POST" && suffix === "batch-delete") {
      body.items.forEach(item => table.delete(item));
      response = new Response(null, { status: 204 });
    } else if (method === "POST") {
      if ([...table.values()].some(row => (body.key_hash && row.key_hash === body.key_hash) ||
          (body.task_hash && row.task_hash === body.task_hash))) {
        return Response.json({ error: "ERROR_FIELD_DATA_CONSTRAINT" }, { status: 400 });
      }
      const row = { ...body, id: id++ };
      table.set(row.id, row);
      response = Response.json(row);
      if (table === movies) writes.push({ method, id: row.id, body });
    } else if (method === "PATCH") {
      const row = { ...table.get(rowId), ...body, id: rowId };
      table.set(rowId, row);
      if (table === movies) writes.push({ method, id: rowId, body });
      response = Response.json(row);
    } else if (method === "DELETE") {
      table.delete(rowId);
      if (table === movies) writes.push({ method, id: rowId });
      response = new Response(null, { status: 204 });
    } else {
      throw new Error(`Unexpected method ${method}`);
    }
    await onFetch.after?.({ tableId, method, body });
    return response;
  });
  return { movies, keys, tasks, writes, onFetch, advance: ms => { now += ms; } };
}

const messages = content => [{ role: "user", content }];

test("30 titles execute across windows and replay a lost post-write checkpoint without an extra database write", async t => {
  const db = fixture(t);
  for (let id = 1; id <= 30; id++) {
    db.movies.set(id, { id, username: ctx.username, movie_name: `Title ${id}`, status: "pending", watch_order_rank: id, rating: 0 });
  }
  let dropped = false;
  db.onFetch.before = ({ tableId, method, body }) => {
    if (tableId === "43" && method === "PATCH" && db.writes.some(write => write.body?.status === "completed") &&
        body?.checkpoint && !dropped) {
      dropped = true;
      throw new Error("simulated lost progress write after the movie update was committed");
    }
  };
  db.onFetch.after = ({ tableId, method, body }) => {
    if (tableId === "43" && method === "PATCH" && body?.checkpoint) db.advance(700);
  };
  const key = issueActionKey(ctx.userId, "chat");
  let modelCalls = 0;
  const chatFn = async ({ messages }) => {
    modelCalls++;
    const ledger = messages.at(-1).content;
    if (ledger.includes("[TOOL_RESULTS")) {
      assert.ok(ledger.includes("Title 30"));
      return "Report: all 30 titles were updated.";
    }
    if (modelCalls > 1) throw new Error("the persisted plan must be reused");
    return batch(...Array.from({ length: 30 }, (_, index) =>
      call("Complete all titles", "update_library_entry", { movieId: index + 1, status: "completed", rating: 8 })));
  };
  await assert.rejects(runTaskWindow({ key, messages: messages("Mark all 30 completed and report") }, ctx, { chatFn, maxDurationMs: 12_000 }), /lost progress write/);
  let result;
  let windows = 0;
  do {
    result = await runTaskWindow({ key }, ctx, { chatFn, maxDurationMs: 12_000 });
    assert.ok(++windows < 30, "fixture must make forward progress");
  } while (result.task.state === "running");
  assert.ok(windows > 1);
  assert.equal(result.task.state, "complete");
  assert.equal(result.task.completed, 30);
  assert.equal(db.writes.filter(write => write.body?.status === "completed").length, 30);
  assert.ok([...db.movies.values()].every(row => row.status === "completed" && row.rating === 8 && row.watch_order_rank === null));
  assert.equal(new Set(result.toolExecutions.map(event => event.executionId)).size, 30);
  assert.equal(result.operations.filter(step => step.status === "PASS").length, 30);
  assert.match(result.reply, /all 30/);
});

test("ordered acceptance scenario verifies intermediate database values and resumes after a single deletion confirmation", async t => {
  const db = fixture(t);
  for (let i = 1; i <= 18; i++) {
    db.movies.set(i, { id: i, username: ctx.username, movie_name: `Queued ${i}`, status: "pending", watch_order_rank: i, rating: 0 });
  }
  db.onFetch.after = ({ tableId, method }) => {
    if (tableId === "43" && method === "PATCH") db.advance(1200);
  };
  const key = issueActionKey(ctx.userId, "chat");
  const find = step => call(step, "find_library_entry", { title });
  const add = step => call(step, "add_to_library", { tmdbId: 777, mediaType: "movie" });
  const chatFn = async ({ messages }) => {
    const results = messages.at(-1).content;
    const movie = [...db.movies.values()].find(row => row.movie_name === title);
    if (!results.includes("[TOOL_RESULTS")) return batch(find("1"));
    if (results.includes('"step":"18"')) return "Report: verified ratings 8 and 9, deletion, re-addition, duplicate prevention and queue rank 19.";
    if (results.includes('"step":"15"')) return batch(find("16"), find("17"), call("18", "get_watch_queue", {}));
    if (results.includes('"step":"12"') && movie) return batch(find("14"), add("15"));
    if (results.includes('"step":"11"')) return batch(find("12"), add("13"));
    if (results.includes('"step":"4"')) return batch(
      call("5", "set_rating", { movieId: movie.id, rating: 9 }),
      call("6", "update_library_entry", { movieId: movie.id, status: "completed", personal_review: "Fixture review" }),
      find("7"), find("8"), call("11", "remove_from_library", { movieId: movie.id }),
    );
    if (!movie) return batch(add("2"));
    return batch(call("3", "update_library_entry", { movieId: movie.id, status: "completed", rating: 8 }), find("4"));
  };
  let result = await runTaskWindow({ key, messages: messages("Run the ordered scenario and report") }, ctx, { chatFn, maxDurationMs: 12_000 });
  const continueTask = async () => {
    for (let i = 0; result.task.state === "running"; i++) {
      assert.ok(i < 20);
      result = await runTaskWindow({ key }, ctx, { chatFn, maxDurationMs: 12_000 });
    }
  };
  await continueTask();
  assert.equal(result.task.state, "confirmation");
  const original = [...db.movies.values()].find(row => row.movie_name === title);
  assert.equal(original.rating, 9);
  assert.equal(original.personal_review, "Fixture review");
  assert.equal(result.operations.find(step => step.step === "4").actual[0].rating, 8);
  assert.equal(result.operations.find(step => step.step === "8").actual[0].rating, 9);
  assert.equal(db.writes.filter(write => write.method === "DELETE").length, 0);
  result = await runTaskWindow({ key, confirmationToken: result.pendingConfirmations[0].confirmationToken }, ctx, { chatFn, maxDurationMs: 12_000 });
  await continueTask();
  assert.equal(result.task.state, "complete");
  assert.equal(db.writes.filter(write => write.method === "DELETE").length, 1);
  const final = [...db.movies.values()].filter(row => row.movie_name === title);
  assert.equal(final.length, 1);
  assert.notEqual(final[0].id, original.id);
  assert.equal(final[0].status, "pending");
  assert.equal(final[0].watch_order_rank, db.movies.size);
  assert.deepEqual(result.operations.find(step => step.step === "12").actual, []);
  assert.equal(result.operations.find(step => step.step === "15").status, "FAIL");
  assert.match(result.reply, /queue rank 19/);
});

test("provider rate limit keeps a retryable task and cancellation blocks future writes", async t => {
  const db = fixture(t);
  const key = issueActionKey(ctx.userId, "chat");
  const chatFn = async () => { throw new GeminiProviderError(429, "provider rate limit"); };
  const first = await runTaskWindow({ key, messages: messages("Add title") }, ctx, { chatFn });
  assert.equal(first.task.state, "running");
  assert.equal(first.task.retryAfterMs, 2000);
  await runTaskWindow({ key, cancel: true }, ctx);
  db.advance(3000);
  const result = await runTaskWindow({ key }, ctx, { chatFn: async () => batch(call("1", "add_to_library", { tmdbId: 777, mediaType: "movie" })) });
  assert.equal(result.task.state, "cancelled");
  assert.equal(db.writes.length, 0);
});

test("24-hour expiration, authenticated daily cleanup, and throttled opportunistic cleanup", async t => {
  const db = fixture(t);
  const key = issueActionKey(ctx.userId, "manual");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const nonCanonical = key.slice(0, -1) + alphabet[alphabet.indexOf(key.at(-1)) + 1];
  assert.throws(() => validateActionKey(nonCanonical, ctx.userId, "manual"), /Invalid/);
  await withIdempotency(ctx.userId, "manual-test", key, {}, async () => ({ ok: true }));
  const record = [...db.keys.values()][0];
  assert.equal(Date.parse(record.expires_at) - Date.parse(record.created_at), ACTION_TTL_MS);
  db.advance(ACTION_TTL_MS - 1);
  const result = await withIdempotency(ctx.userId, "manual-test", key, {}, () => assert.fail("must replay"));
  assert.ok(result.idempotent);
  assert.equal(db.keys.get(record.id).expires_at, record.expires_at);
  assert.ok(validateActionKey(key, ctx.userId, "manual"));
  db.keys.set(1, { id: 1, expires_at: new Date(start + ACTION_TTL_MS).toISOString(), status: "processing" });
  db.keys.set(2, { id: 2, expires_at: new Date(start + ACTION_TTL_MS + 5_000).toISOString(), status: "processing" });
  db.keys.set(3, { id: 3, expires_at: new Date(start + 10_000).toISOString(), status: "failed" });
  db.advance(1);
  assert.throws(() => validateActionKey(key, ctx.userId, "manual"), /expired/);
  await assert.rejects(runTaskWindow({ key: issueActionKey(ctx.userId, "manual") }, ctx), /Invalid/);
  const endpoint = "https://fixture.test/api/cron/cleanup";
  assert.equal((await runCron(new Request(endpoint))).status, 401);
  const response = await runCron(new Request(endpoint, { headers: { authorization: "Bearer fixture-cron" } }));
  assert.deepEqual(await response.json(), { deleted: 3 });
  assert.deepEqual([...db.keys.keys()], [2]);
  db.advance(5001);
  let callback;
  scheduleTemporaryCleanup(work => { callback = work; });
  scheduleTemporaryCleanup(() => assert.fail("must throttle consecutive calls"));
  await callback();
  assert.equal(db.keys.size, 0);
  assert.throws(() => validateActionKey(key, ctx.userId, "manual"), /expired/);
});

test("expired task and confirmation cannot restart after cleanup", async t => {
  const db = fixture(t);
  const taskKey = issueActionKey(ctx.userId, "chat");
  const confirmation = createPendingConfirmation({
    userId: ctx.userId, toolName: "remove_from_library", args: { movieId: 1 },
    preview: "Remove fixture?", stateFingerprint: "fixture",
  });
  assert.equal(verifyConfirmationToken(confirmation.confirmationToken, ctx.userId).valid, true);
  await runTaskWindow({ key: taskKey, cancel: true }, ctx);
  db.advance(ACTION_TTL_MS);
  const response = await runCron(new Request("https://fixture.test/api/cron/cleanup", { headers: { authorization: "Bearer fixture-cron" } }));
  assert.deepEqual(await response.json(), { deleted: 1 });
  assert.equal(db.tasks.size, 0);
  assert.equal(verifyConfirmationToken(confirmation.confirmationToken, ctx.userId).valid, false);
  await assert.rejects(runTaskWindow({ key: taskKey, messages: messages("Start again") }, ctx), /expired/);
  assert.equal(db.writes.length, 0);
});

test("partial cleanup batch failure leaves remaining rows eligible for a later sweep", async t => {
  const db = fixture(t);
  for (let id = 1; id <= 51; id++) {
    db.keys.set(id, { id, expires_at: new Date(start - 1).toISOString(), status: "processing" });
  }
  db.onFetch.before = ({ method, url, body }) => method === "POST" && url.pathname.includes("batch-delete") && body.items.includes(51)
    ? new Response(null, { status: 500 }) : undefined;
  await assert.rejects(cleanupExpiredIdempotencyKeys(), /batch deletion failed/);
  assert.deepEqual([...db.keys.keys()], [51]);
  db.onFetch.before = undefined;
  assert.equal(await cleanupExpiredIdempotencyKeys(), 1);
  assert.equal(db.keys.size, 0);
});

test("fresh requests recover from a hallucinated zero-call refusal", async t => {
  fixture(t);
  const key = issueActionKey(ctx.userId, "chat");
  let calls = 0;
  const result = await runTaskWindow({ key, messages: messages("Check whether the disposable title is saved") }, ctx, {
    chatFn: async () => {
      calls++;
      if (calls === 1) return "I have 0 tool calls remaining in the current execution budget.";
      if (calls === 2) return batch(call("Check title", "find_library_entry", { title }));
      return "The title was absent.";
    },
  });
  assert.equal(calls, 3);
  assert.equal(result.task.state, "complete");
  assert.equal(result.task.completed, 1);
  assert.equal(result.reply, "The title was absent.");
});

test("pagination upgrades same-origin HTTP and rejects foreign continuation before a request", async t => {
  const db = fixture(t);
  for (let i = 1; i <= 5; i++) db.movies.set(i, { id: i });
  assert.equal((await baserowGetAll("41")).length, 5);
  db.onFetch.before = () => Response.json({ results: [], next: "http://untrusted.test/api/database/rows/table/41/" });
  await assert.rejects(baserowGetAll("41"), /Unexpected Baserow pagination destination/);
});

test("watch URL construction and stable de-duplication preserve distinct actions", () => {
  assert.deepEqual(getWatchLinks([
    { id: 1, name: "Configured", search_url: "https://fixture.test/?q={q}&alt={query}", enabled: true },
    { id: 2, name: "Disabled", search_url: "https://fixture.test", enabled: false },
    { id: 3, name: "Invalid", search_url: "javascript:void(0)", enabled: true },
  ], "A & B", "https://other.test/title").map(link => link.href), [
    "https://other.test/title", "https://fixture.test/?q=A%20%26%20B&alt=A%20%26%20B",
  ]);
  const one = { executionId: "a", status: "executed", summary: "Rating changed to 8." };
  const two = { ...one, executionId: "b", summary: "Rating changed to 9." };
  assert.deepEqual(getVisibleToolBadges("Rating changed to 8.", [one, two, two]), [two]);
});

for (const latency of [500, 8100, 31000, 61000, 89999, 90001]) {
  test(`model completion at ${latency} ms respects the logical deadline`, async t => {
    const db = fixture(t);
    const key = issueActionKey(ctx.userId, "chat");
    const task = runTaskWindow({ key, messages: messages("Recommend a film"), deadline: start + 90000 }, ctx, {
      chatFn: async ({ timeoutMs }) => {
        assert.equal(timeoutMs, 90000);
        db.advance(latency);
        return "Try Arrival.";
      },
    });
    if (latency >= 90000) await assert.rejects(task, /deadline exceeded/);
    else assert.equal((await task).reply, "Try Arrival.");
  });
}

test("retry uses the same budget including task backoff", async t => {
  const db = fixture(t);
  const key = issueActionKey(ctx.userId, "chat");
  const request = { key, deadline: start + 90000, messages: messages("Suggest one film") };
  const result = await runTaskWindow(request, ctx, { chatFn: async () => {
    db.advance(60000);
    throw new GeminiProviderError(503, "busy");
  } });
  db.advance(result.task.retryAfterMs);
  await runTaskWindow(request, ctx, { chatFn: async ({timeoutMs}) => {
    assert.equal(timeoutMs, 28000);
    return "Arrival";
  } });
});

test("a verified write survives final model timeout and same-key resume", async t => {
  const db = fixture(t);
  const key = issueActionKey(ctx.userId, "chat");
  let progress;
  let calls = 0;
  await assert.rejects(runTaskWindow({
    key, deadline: start + 90000, messages: messages("Add Chhello Divas"),
    onProgress: data => { progress = data; },
  }, ctx, { chatFn: async () => {
    if (!calls++) return batch(call("1", "add_to_library", { tmdbId: 777, mediaType: "movie" }));
    db.advance(90001);
    return "Too late";
  } }), /deadline exceeded/);
  assert.equal(progress.toolExecutions[0].status, "executed");
  const done = await runTaskWindow({ key }, ctx, { chatFn: async () => "Done" });
  assert.equal(done.toolExecutions.length, 1);
  assert.equal(db.movies.size, 1);
});
