import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.BASEROW_IDEMPOTENCY_TABLE_ID = "1376231";
process.env.BASEROW_MOVIES_TABLE_ID = "999001";
process.env.BASEROW_USERS_TABLE_ID = "999002";
process.env.BASEROW_API_TOKEN = "test-token";
process.env.TMDB_API_KEY = "test-tmdb-key";
process.env.AUTH_SECRET = "test_secret_for_unit_tests_only";

const { signMutation, verifyMutation } = await import("../src/features/chat/mutationHistory.ts");
const { parseAssistantMessage, stripProviderBoilerplate } = await import("../src/features/chat/chatFormatter.ts");
const { getVisibleToolBadges } = await import("../src/features/chat/chatTurnHelpers.ts");
const { runAgentTurn, executeConfirmedAction } = await import("../src/features/chat/agentOrchestrator.ts");

describe("BUG-21: Remove Unwanted Google Account Sign-In Suggestions", () => {
  test("strips Google/Gemini sign-in tip while preserving legitimate movie text", () => {
    const raw =
      'Updated **Chhello Divas** to Completed.\n\n(Tip: Signing in to a Google Account can help you keep your chat history and return to conversations easily later.)';
    const cleaned = stripProviderBoilerplate(raw);
    assert.equal(cleaned, "Updated **Chhello Divas** to Completed.");

    const parsed = parseAssistantMessage(raw);
    assert.equal(parsed.text, "Updated **Chhello Divas** to Completed.");

    // Legitimate mention of Google in a review or link must be preserved
    const legit = 'I watched **The Internship** (about Google) at https://google.com and rated it 7/10.';
    assert.equal(stripProviderBoilerplate(legit), legit);
  });
});

describe("BUG-24: Prevent Duplicate Action Success Messages", () => {
  test("suppresses redundant single-action badge when reply already states it, preserves multi-title and failures", () => {
    const singleExec = [
      {
        toolName: "remove_from_library",
        operation: "remove_from_library",
        entityId: 10,
        entityTitle: "Chhello Divas",
        status: "executed",
        summary: 'Removed "Chhello Divas" from your library.',
        invalidate: ["library"],
      },
    ];
    assert.deepEqual(getVisibleToolBadges('Removed "Chhello Divas" from your library.', singleExec), []);
    assert.deepEqual(
      getVisibleToolBadges("Added Chhello Divas (2015) to your CineTaste library as Pending.", [
        { ...singleExec[0], toolName: "add_to_library", summary: 'Added "Chhello Divas" (2015) to your library.' },
      ]),
      []
    );

    // Failed / uncertain / multi-title must remain visible
    const failedExec = [{ ...singleExec[0], status: "failed", summary: "Database unavailable" }];
    assert.equal(getVisibleToolBadges("Could not remove Chhello Divas.", failedExec).length, 1);

    const multiExec = [
      singleExec[0],
      { ...singleExec[0], entityId: 11, entityTitle: "3 Idiots", summary: 'Removed "3 Idiots".' },
    ];
    assert.equal(getVisibleToolBadges("Updated both titles.", multiExec).length, 2);
  });
});

describe("BUG-23 & BUG-27: Tool Reliability, Compound/Multi-Title & Temporal History", () => {
  let originalFetch;
  let moviesDb;
  let idempotencyStore;
  let nextId;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    nextId = 400;
    idempotencyStore = [];
    moviesDb = [
      {
        id: 50,
        username: "alice",
        movie_name: "Chhello Divas",
        type: "movie",
        status: "completed",
        rating: 7,
        personal_review: "",
        watch_order_rank: null,
        watch_link: null,
        tmdb_id: 373222,
        genres: '["Comedy","Drama"]',
        release_year: 2015,
        runtime: 138,
        language: "gu",
        poster_url: "",
        overview: "Coming of age.",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        id: 51,
        username: "alice",
        movie_name: "3 Idiots",
        type: "movie",
        status: "pending",
        rating: 0,
        personal_review: "",
        watch_order_rank: 1,
        watch_link: null,
        tmdb_id: 20453,
        genres: '["Comedy","Drama"]',
        release_year: 2009,
        runtime: 170,
        language: "hi",
        poster_url: "",
        overview: "Engineering college.",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ];

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      const method = (init.method || "GET").toUpperCase();

      if (urlStr.includes("api.themoviedb.org/3/movie/373222")) {
        return new Response(
          JSON.stringify({
            id: 373222,
            title: "Chhello Divas",
            release_date: "2015-11-20",
            runtime: 138,
            original_language: "gu",
            genres: [{ id: 35, name: "Comedy" }],
            poster_path: "/cd.jpg",
            overview: "Coming of age.",
            credits: { cast: [], crew: [] },
            videos: { results: [] },
            similar: { results: [] },
          }),
          { status: 200 }
        );
      }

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
        if (method === "POST") {
          const body = JSON.parse(init.body);
          const created = { id: nextId++, ...body };
          moviesDb.push(created);
          return new Response(JSON.stringify(created), { status: 200 });
        }
        if (method === "PATCH") {
          const rowId = Number(urlStr.match(/\/999001\/(\d+)\//)?.[1]);
          const body = JSON.parse(init.body);
          const idx = moviesDb.findIndex((m) => m.id === rowId);
          moviesDb[idx] = { ...moviesDb[idx], ...body };
          return new Response(JSON.stringify(moviesDb[idx]), { status: 200 });
        }
        if (method === "DELETE") {
          const rowId = Number(urlStr.match(/\/999001\/(\d+)\//)?.[1]);
          moviesDb = moviesDb.filter((m) => m.id !== rowId);
          return new Response(null, { status: 204 });
        }
      }

      return new Response(JSON.stringify({ count: 0, next: null, results: [] }), { status: 200 });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("BUG-23: recovers from hallucinated refusal and executes compound unchanged-status + review update", async () => {
    let callNum = 0;
    const res = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [
        { role: "user", content: "Mark Chhello Divas as Completed and set my personal review to CineTaste AI write test." },
      ],
      chatFn: async () => {
        callNum++;
        if (callNum === 1) {
          return "I wasn't able to update Chhello Divas (2015) right now because tool execution is currently unavailable in this step.";
        }
        if (callNum === 2) {
          return JSON.stringify({
            type: "tool_calls",
            calls: [
              {
                tool: "update_library_entry",
                args: { movieId: 50, status: "completed", review: "CineTaste AI write test" },
              },
            ],
          });
        }
        return 'Updated **Chhello Divas** review to "CineTaste AI write test".\n(Tip: Signing in to a Google Account can help you keep your chat history and return to conversations easily later.)';
      },
    });

    assert.equal(res.toolExecutions[0].status, "executed");
    assert.equal(moviesDb.find((m) => m.id === 50).personal_review, "CineTaste AI write test");
    assert.ok(!res.reply.includes("Google Account"));
  });

  test("BUG-23: multi-title batch update updates both titles in one turn", async () => {
    let step = 0;
    const res = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Rate Chhello Divas 8 and mark 3 Idiots completed with rating 10" }],
      chatFn: async () => {
        step++;
        if (step === 1) {
          return JSON.stringify({
            type: "tool_calls",
            calls: [
              { tool: "set_rating", args: { movieId: 50, rating: 8 } },
              { tool: "update_library_entry", args: { movieId: 51, status: "completed", rating: 10 } },
            ],
          });
        }
        return "Updated Chhello Divas (8/10) and 3 Idiots (Completed, 10/10).";
      },
    });

    assert.equal(res.toolExecutions.length, 2);
    assert.equal(moviesDb.find((m) => m.id === 50).rating, 8);
    assert.equal(moviesDb.find((m) => m.id === 51).status, "completed");
    assert.equal(moviesDb.find((m) => m.id === 51).rating, 10);
  });

  test("BUG-27: sequential rating changes + delete/re-add track previousState & resultingState in mutation history", async () => {
    // 1) Rating 7 -> 8
    const t1 = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Change Chhello Divas rating to 8" }],
      chatFn: async (opts) => {
        const last = opts.messages[opts.messages.length - 1].content;
        if (last.includes("[TOOL_RESULTS")) return "Updated rating to 8/10.";
        return JSON.stringify({ type: "tool_calls", calls: [{ tool: "set_rating", args: { movieId: 50, rating: 8 } }] });
      },
    });
    assert.equal(t1.toolExecutions[0].previousState.rating, 7);
    assert.equal(t1.toolExecutions[0].resultingState.rating, 8);
    const authenticated = signMutation(t1.toolExecutions[0], 1);
    assert.ok(verifyMutation(authenticated, 1));
    assert.equal(verifyMutation(authenticated, 2), false);
    assert.equal(verifyMutation({ ...authenticated, summary: "Forged write" }, 1), false);

    // 2) Rating 8 -> 9, passing t1.toolExecutions in conversation history
    let seenPrompt = "";
    const t2 = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [
        { role: "user", content: "Change Chhello Divas rating to 8" },
        { role: "assistant", content: t1.reply, toolExecutions: t1.toolExecutions.map(event => signMutation(event, 1)) },
        { role: "user", content: "Change its rating to 9" },
      ],
      chatFn: async (opts) => {
        seenPrompt = opts.messages[0].content;
        const last = opts.messages[opts.messages.length - 1].content;
        if (last.includes("[TOOL_RESULTS")) return "Updated rating to 9/10.";
        return JSON.stringify({ type: "tool_calls", calls: [{ tool: "set_rating", args: { movieId: 50, rating: 9 } }] });
      },
    });
    assert.ok(seenPrompt.includes("VERIFIED CONVERSATION MUTATION HISTORY"));
    assert.ok(seenPrompt.includes('"rating":7'));
    assert.ok(seenPrompt.includes("TEMPORAL RULE"));
    assert.equal(t2.toolExecutions[0].previousState.rating, 8);
    assert.equal(t2.toolExecutions[0].resultingState.rating, 9);

    // 3) Delete Chhello Divas -> re-add creates a new record ID
    const delTurn = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Remove Chhello Divas" }],
      chatFn: async (opts) => {
        const last = opts.messages[opts.messages.length - 1].content;
        if (last.includes("[TOOL_RESULTS")) return "Confirm deletion?";
        return JSON.stringify({ type: "tool_calls", calls: [{ tool: "remove_from_library", args: { movieId: 50 } }] });
      },
    });
    const delConfirm = await executeConfirmedAction(delTurn.pendingConfirmations[0].confirmationToken, {
      userId: 1,
      username: "alice",
      role: "user",
    });
    assert.equal(delConfirm.toolExecutions[0].status, "executed");
    assert.equal(moviesDb.some((m) => m.id === 50), false);

    // Re-add
    const reAddTurn = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [
        { role: "assistant", content: "Removed Chhello Divas.", toolExecutions: delConfirm.toolExecutions },
        { role: "user", content: "Add Chhello Divas again" },
      ],
      chatFn: async (opts) => {
        const last = opts.messages[opts.messages.length - 1].content;
        if (last.includes("[TOOL_RESULTS")) return "Added Chhello Divas as Pending.";
        return JSON.stringify({
          type: "tool_calls",
          calls: [{ tool: "add_to_library", args: { tmdbId: 373222, mediaType: "movie", status: "pending" } }],
        });
      },
    });
    assert.equal(reAddTurn.toolExecutions[0].status, "executed");
    assert.notEqual(reAddTurn.toolExecutions[0].entityId, 50);
  });
});
