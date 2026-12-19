import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.BASEROW_IDEMPOTENCY_TABLE_ID = "1376231";
process.env.BASEROW_MOVIES_TABLE_ID = "999001";
process.env.BASEROW_USERS_TABLE_ID = "999002";
process.env.BASEROW_API_TOKEN = "test-token";
process.env.TMDB_API_KEY = "test-tmdb-key";
process.env.AUTH_SECRET = "test_secret_for_unit_tests_only";

const { runAgentTurn } = await import("../src/features/chat/agentOrchestrator.ts");
const { createUserTurn, prepareRetryTurn } = await import("../src/features/chat/chatTurnHelpers.ts");
const { GeminiTimeoutError } = await import("../src/lib/gemini.ts");
const { isAnime } = await import("../src/features/movies/animeClassifier.ts");

describe("Chat Conversation & Retry Lifecycle (chatTurnHelpers)", () => {
  test("createUserTurn appends one user message with stable turnId; prepareRetryTurn does not duplicate", () => {
    let seq = 0;
    const gen = () => `id-${++seq}`;
    const t1 = createUserTurn([], "Show only the movies currently in my pending watch queue", gen);
    assert.equal(t1.nextMessages.length, 1);
    assert.equal(t1.turnId, "id-1");
    assert.equal(t1.userMessage.id, "id-2");

    const retry = prepareRetryTurn({
      turnId: t1.turnId,
      userMessageId: t1.userMessage.id,
      messagesSnapshot: t1.nextMessages,
    });
    assert.ok(retry);
    assert.equal(retry.turnId, t1.turnId);
    assert.equal(retry.messagesToSend.length, 1);
    assert.equal(retry.messagesToSend[0].id, t1.userMessage.id);
  });
});

describe("Library Card Classification (MOVIE / SERIES / ANIME)", () => {
  test("classifies Japanese animation as ANIME and Western animation as non-anime", () => {
    assert.equal(
      isAnime({ title: "Death Note", genres: ["Animation", "Mystery"], original_language: "ja" }),
      true
    );
    assert.equal(
      isAnime({ title: "Toy Story", genres: ["Animation", "Family"], original_language: "en" }),
      false
    );
  });
});

describe("Agent Timeout, Turn Cache, Retry Idempotency & Partial Success", () => {
  let originalFetch;
  let moviesDb;
  let idempotencyStore;
  let baserowGetCount;
  let nextId;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    baserowGetCount = 0;
    nextId = 300;
    idempotencyStore = [];
    moviesDb = [
      {
        id: 11,
        username: "alice",
        movie_name: "1917",
        type: "movie",
        status: "pending",
        rating: 0,
        personal_review: "",
        watch_order_rank: 1,
        watch_link: null,
        tmdb_id: 530915,
        genres: '["War","Drama"]',
        release_year: 2019,
        runtime: 119,
        language: "en",
        poster_url: "",
        overview: "WWI race against time.",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ];

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      const method = (init.method || "GET").toUpperCase();

      if (urlStr.includes("/table/1376231/")) {
        const u = new URL(urlStr);
        if (method === "GET") {
          const kh = u.searchParams.get("filter__key_hash__equal");
          const rows = kh ? idempotencyStore.filter((r) => r.key_hash === kh) : idempotencyStore;
          return new Response(JSON.stringify({ count: rows.length, next: null, results: rows }), { status: 200 });
        }
        if (method === "POST") {
          const body = JSON.parse(init.body);
          if (idempotencyStore.some((r) => r.key_hash === body.key_hash)) {
            return new Response(JSON.stringify({ error: "ERROR_FIELD_DATA_CONSTRAINT" }), { status: 400 });
          }
          const rec = { id: nextId++, ...body };
          idempotencyStore.push(rec);
          return new Response(JSON.stringify(rec), { status: 200 });
        }
        if (method === "PATCH") {
          const rowId = Number(urlStr.match(/\/1376231\/(\d+)\//)?.[1]);
          const body = JSON.parse(init.body);
          const idx = idempotencyStore.findIndex((r) => r.id === rowId);
          idempotencyStore[idx] = { ...idempotencyStore[idx], ...body };
          return new Response(JSON.stringify(idempotencyStore[idx]), { status: 200 });
        }
        if (method === "DELETE") {
          const rowId = Number(new URL(urlStr).pathname.split("/").filter(Boolean).at(-1));
          idempotencyStore = idempotencyStore.filter(row => row.id !== rowId);
          return new Response(null, { status: 204 });
        }
      }

      if (urlStr.includes("/table/999001/")) {
        const u = new URL(urlStr);
        if (method === "GET") {
          baserowGetCount++;
          const singleMatch = urlStr.match(/\/999001\/(\d+)\//);
          if (singleMatch) {
            const found = moviesDb.find((m) => m.id === Number(singleMatch[1]));
            return found
              ? new Response(JSON.stringify(found), { status: 200 })
              : new Response("Not found", { status: 404 });
          }
          const uname = u.searchParams.get("filter__username__equal");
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

      return new Response(JSON.stringify({ count: 0, next: null, results: [] }), { status: 200 });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("simple read query completes in 1 model call without redundant Baserow re-fetches", async () => {
    const res = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Show only the movies currently in my pending watch queue." }],
      chatFn: async () => "Your pending queue has 1 movie: **1917** (#1).",
    });

    assert.equal(res.diagnostics?.modelCalls, 1);
    assert.equal(res.diagnostics?.toolCalls, 0);
    assert.equal(baserowGetCount, 1); // Only 1 initial getUserMovies fetch
    assert.ok(res.reply.includes("1917"));
  });

  test("turnCache reuses preloaded movies across multiple read tools in one turn", async () => {
    let step = 0;
    const res = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Check queue and stats" }],
      chatFn: async () => {
        step++;
        if (step === 1) {
          return JSON.stringify({
            type: "tool_calls",
            calls: [
              { tool: "get_watch_queue", args: {} },
              { tool: "get_library_statistics", args: {} },
            ],
          });
        }
        return "You have 1 pending movie (1917).";
      },
    });

    assert.equal(res.diagnostics?.toolCalls, 2);
    assert.equal(baserowGetCount, 1); // Both read tools reused turnCache!
  });

  test("retrying the same turnId replays the write idempotently instead of double-writing", async () => {
    const turnId = "stable-turn-123";
    const mockChat = async (opts) => {
      const last = opts.messages[opts.messages.length - 1].content;
      if (last.includes("[TOOL_RESULTS")) return "Rated 1917 as 9/10.";
      return JSON.stringify({
        type: "tool_calls",
        calls: [{ tool: "set_rating", args: { movieId: 11, rating: 9 } }],
      });
    };

    const first = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Rate 1917 9" }],
      turnId,
      chatFn: mockChat,
    });
    assert.equal(first.toolExecutions[0].status, "executed");

    const retry = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Rate 1917 9" }],
      turnId,
      chatFn: mockChat,
    });
    assert.equal(retry.toolExecutions[0].status, "replayed");
  });

  test("preserves successful write result if subsequent AI summarization times out", async () => {
    let step = 0;
    const res = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Rate 1917 8" }],
      chatFn: async () => {
        step++;
        if (step === 1) {
          return JSON.stringify({
            type: "tool_calls",
            calls: [{ tool: "set_rating", args: { movieId: 11, rating: 8 } }],
          });
        }
        throw new GeminiTimeoutError("AI provider request timed out after 28s");
      },
    });

    assert.equal(res.toolExecutions[0].status, "executed");
    assert.ok(res.invalidate.includes("library"));
    assert.ok(res.reply.includes("1917"));
    assert.equal(moviesDb[0].rating, 8);
  });

  test("provider timeout before any tool execution throws GeminiTimeoutError cleanly", async () => {
    await assert.rejects(
      () =>
        runAgentTurn({
          ctx: { userId: 1, username: "alice", role: "user" },
          messages: [{ role: "user", content: "Hello" }],
          chatFn: async () => {
            throw new GeminiTimeoutError("AI provider request timed out after 28s");
          },
        }),
      (err) => err instanceof GeminiTimeoutError
    );
  });

  test("malformed JSON tool response is treated safely as plain text without executing tools", async () => {
    const res = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Hello" }],
      chatFn: async () => '{"type":"tool_calls","calls":[{"tool":"remove_from_library", broken json',
    });
    assert.equal(res.toolExecutions.length, 0);
    assert.equal(moviesDb.length, 1);
  });
});

const { ChatRequest } = await import("../src/features/chat/chatRequest.ts");

test("a shared request keeps its task key, context and budget across view changes", async t => {
  let now = 100;
  t.mock.method(Date, "now", () => now);
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ reply: "ok" });
  });
  const floating = new ChatRequest();
  const body = { taskKey: "fixture", screenContext: { pathname: "/library" } };
  await floating.send(body, () => {});
  const dedicated = floating;
  now += 61500;
  await dedicated.send(body, () => {});
  assert.deepEqual(bodies, [{...body, budgetMs: 90000}, {...body, budgetMs: 28500}]);
  now += 28500;
  await assert.rejects(floating.send(body, () => {}), /90-second/);
  assert.equal(bodies.length, 2);
});

test("definitive errors, cancellation and final timeout do not repeat a submission", async t => {
  const request = new ChatRequest();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    if (calls === 1) return Response.json({error:"Invalid input"}, {status:400});
    return Response.json({ expired:true, error:"90-second limit", progress:{toolExecutions:[{summary:"Saved"}]} }, {status:504});
  });
  await assert.rejects(request.send({}, () => {}), /Invalid input/);
  let saved;
  await assert.rejects(request.send({}, data => { saved = data; }), /90-second/);
  assert.equal(saved.toolExecutions[0].summary, "Saved");
  request.controller.abort();
  await assert.rejects(request.send({}, () => {}), {name:"AbortError"});
  assert.equal(calls, 2);
});
