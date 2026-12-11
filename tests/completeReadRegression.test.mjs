import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.BASEROW_IDEMPOTENCY_TABLE_ID = "1376231";
process.env.BASEROW_MOVIES_TABLE_ID = "999001";
process.env.BASEROW_USERS_TABLE_ID = "999002";
process.env.BASEROW_API_TOKEN = "test-token";
process.env.TMDB_API_KEY = "test-tmdb-key";
process.env.AUTH_SECRET = "test_secret_for_unit_tests_only";

const {
  buildComprehensiveContext,
  computeLibraryAggregates,
} = await import("../src/features/chat/libraryContextBuilder.ts");
const { getRegisteredTool } = await import("../src/features/chat/toolRegistry.ts");
const {
  runAgentTurn,
  executeConfirmedAction,
  cancelPendingAction,
} = await import("../src/features/chat/agentOrchestrator.ts");

function buildLargeDataset() {
  const rows = [];
  const statuses = ["completed", "watching", "on_hold", "pending", "dropped"];
  let queueRank = 1;

  for (let i = 1; i <= 120; i++) {
    const status = statuses[(i - 1) % statuses.length];
    const isAnimeEntry = i % 3 === 0;
    const isSeries = isAnimeEntry || i % 2 === 0;
    const rank = status === "pending" ? queueRank++ : null;
    const rating = status === "pending" ? 0 : ((i % 10) + 1);
    rows.push({
      id: i,
      username: "alice",
      movie_name: isAnimeEntry ? `Anime Title ${i}` : isSeries ? `Series Title ${i}` : `Movie Title ${i}`,
      type: isSeries ? "series" : "movie",
      status,
      rating,
      personal_review: i % 4 === 0 ? `Personal review for title ${i}` : "",
      watch_order_rank: rank,
      watch_link: null,
      tmdb_id: 10000 + i,
      genres: isAnimeEntry ? '["Animation","Action"]' : '["Drama","Thriller"]',
      release_year: 2000 + (i % 25),
      runtime: isSeries ? 24 : 120,
      language: isAnimeEntry ? "ja" : "en",
      poster_url: "",
      overview: `Overview ${i}`,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
  }

  // Mandatory One Piece entries placed at end of dataset (page 2, beyond top-10 & top-rated)
  rows.push(
    {
      id: 185,
      username: "alice",
      movie_name: "One Piece",
      type: "series",
      status: "on_hold",
      rating: 9,
      personal_review: "Epic worldbuilding in Wano",
      watch_order_rank: null,
      watch_link: null,
      tmdb_id: 37854,
      genres: '["Animation","Action","Adventure"]',
      release_year: 1999,
      runtime: 24,
      language: "ja",
      poster_url: "",
      overview: "Monkey D. Luffy sails to find the One Piece.",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
    {
      id: 190,
      username: "alice",
      movie_name: "One Piece Film: GOLD",
      type: "movie",
      status: "completed",
      rating: 8,
      personal_review: "Fun casino heist!",
      watch_order_rank: null,
      watch_link: null,
      tmdb_id: 374205,
      genres: '["Animation","Action","Adventure"]',
      release_year: 2016,
      runtime: 120,
      language: "ja",
      poster_url: "",
      overview: "Gran Tesoro casino adventure.",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
    // Another user's private record — must NEVER leak to alice
    {
      id: 999,
      username: "bob",
      movie_name: "Bob Secret Movie",
      type: "movie",
      status: "completed",
      rating: 10,
      personal_review: "Top secret bob review",
      watch_order_rank: null,
      watch_link: null,
      tmdb_id: 99999,
      genres: '["Drama"]',
      release_year: 2024,
      runtime: 110,
      language: "en",
      poster_url: "",
      overview: "Secret",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    }
  );

  return rows;
}

describe("Complete Original Read Capabilities + Paginated 120+ Entry Regression", () => {
  let originalFetch;
  let moviesDb;
  let idempotencyStore;
  let nextId;
  let tmdbCalled;
  let dbFailing;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    moviesDb = buildLargeDataset();
    idempotencyStore = [];
    nextId = 500;
    tmdbCalled = false;
    dbFailing = false;

    globalThis.fetch = async (url, init = {}) => {
      const urlStr = String(url);
      const method = (init.method || "GET").toUpperCase();

      if (urlStr.includes("api.themoviedb.org")) {
        tmdbCalled = true;
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }

      if (dbFailing) {
        return new Response(JSON.stringify({ error: "DB_DOWN" }), { status: 500 });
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
          const allMatching = uname ? moviesDb.filter((m) => m.username === uname) : moviesDb;
          // Simulate 2-page Baserow pagination (page 1 = first 80, page 2 = remainder)
          const page = Number(u.searchParams.get("page") || "1");
          const pageSize = 80;
          const start = (page - 1) * pageSize;
          const slice = allMatching.slice(start, start + pageSize);
          const hasNext = start + pageSize < allMatching.length;
          const nextUrl = hasNext
            ? `https://api.baserow.io/api/database/rows/table/999001/?user_field_names=true&filter__username__equal=${encodeURIComponent(uname || "")}&page=${page + 1}`
            : null;
          return new Response(JSON.stringify({ count: allMatching.length, next: nextUrl, results: slice }), {
            status: 200,
          });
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

  test("Mandatory One Piece scenario: finds both page-2 entries across active screen filter without TMDB", async () => {
    let seenSystemPrompt = "";
    const result = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [
        {
          role: "user",
          content: "What are my watch statuses, personal ratings and reviews for One Piece and One Piece Film: GOLD?",
        },
      ],
      screenContext: {
        pathname: "/library",
        searchQuery: "one pi",
        displayedTitles: ["One Piece", "One Piece Film: GOLD"],
      },
      chatFn: async (opts) => {
        seenSystemPrompt = opts.messages[0].content;
        return "**One Piece**: On Hold, rated 9/10, review: \"Epic worldbuilding in Wano\". **One Piece Film: GOLD**: Completed, rated 8/10, review: \"Fun casino heist!\".";
      },
    });

    assert.equal(tmdbCalled, false);
    assert.ok(seenSystemPrompt.includes("COMPLETE AUTHENTICATED LIBRARY MANIFEST"));
    assert.ok(seenSystemPrompt.includes("One Piece"));
    assert.ok(seenSystemPrompt.includes("One Piece Film: GOLD"));
    assert.ok(seenSystemPrompt.includes("Epic worldbuilding in Wano"));
    assert.ok(seenSystemPrompt.includes("Fun casino heist!"));
    assert.ok(!seenSystemPrompt.includes("Bob Secret Movie"));
    assert.ok(!seenSystemPrompt.includes("password_hash"));
    assert.ok(result.reply.includes("9/10"));
    assert.ok(result.reply.includes("8/10"));
  });

  test("find_library_entry normalizes punctuation and finds titles on page 2 without TMDB", async () => {
    const tool = getRegisteredTool("find_library_entry");
    assert.ok(tool);
    const res = await tool.execute({ title: "one piece film gold" }, { userId: 1, username: "alice", role: "user" });
    assert.equal(res.status, "executed");
    assert.equal(res.data.length, 1);
    assert.equal(res.data[0].title, "One Piece Film: GOLD");
    assert.equal(res.data[0].rating, 8);
    assert.equal(res.data[0].personalReview, "Fun casino heist!");
    assert.equal(tmdbCalled, false);
  });

  test("get_watch_queue returns positions beyond 10 and filters pending movies only", async () => {
    const tool = getRegisteredTool("get_watch_queue");
    assert.ok(tool);
    const rangeRes = await tool.execute(
      { startPosition: 11, endPosition: 20 },
      { userId: 1, username: "alice", role: "user" }
    );
    assert.equal(rangeRes.status, "executed");
    assert.equal(rangeRes.data.totalInQueue, 24);
    assert.equal(rangeRes.data.items.length, 10);
    assert.equal(rangeRes.data.items[0].position, 11);

    const moviesOnly = await tool.execute(
      { format: "movie" },
      { userId: 1, username: "alice", role: "user" }
    );
    assert.ok(moviesOnly.data.items.length > 0);
    assert.ok(moviesOnly.data.items.every((item) => item.format === "movie"));
  });

  test("get_library_statistics computes exact aggregates across all 122 paginated entries", async () => {
    const tool = getRegisteredTool("get_library_statistics");
    assert.ok(tool);
    const res = await tool.execute({}, { userId: 1, username: "alice", role: "user" });
    assert.equal(res.status, "executed");
    assert.equal(res.data.total, 122);
    assert.equal(res.data.byStatus.completed, 25); // 24 + One Piece Film: GOLD
    assert.equal(res.data.byStatus.on_hold, 25); // 24 + One Piece
    assert.ok(res.data.animeCount >= 42);
    assert.ok(res.data.completedHours > 0);
  });

  test("write + immediate read sees updated rating right away", async () => {
    const setRating = getRegisteredTool("set_rating");
    const findEntry = getRegisteredTool("find_library_entry");
    assert.ok(setRating && findEntry);

    const writeRes = await setRating.execute(
      { movieId: 185, rating: 10 },
      { userId: 1, username: "alice", role: "user" },
      { idempotencyKey: "k-onepiece-10" }
    );
    assert.equal(writeRes.status, "executed");

    const readRes = await findEntry.execute({ movieId: 185 }, { userId: 1, username: "alice", role: "user" });
    assert.equal(readRes.data[0].rating, 10);
  });

  test("cancelled confirmation cannot be executed afterwards", async () => {
    const turn = await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Delete One Piece" }],
      chatFn: async (opts) => {
        const last = opts.messages[opts.messages.length - 1].content;
        if (last.includes("[TOOL_RESULTS")) return "Confirm deletion of One Piece?";
        return JSON.stringify({ type: "tool_calls", calls: [{ tool: "remove_from_library", args: { movieId: 185 } }] });
      },
    });
    assert.equal(turn.pendingConfirmations.length, 1);
    const token = turn.pendingConfirmations[0].confirmationToken;

    const cancelled = await cancelPendingAction(token, { userId: 1, username: "alice", role: "user" });
    assert.equal(cancelled.cancelled, true);

    const afterCancel = await executeConfirmedAction(token, { userId: 1, username: "alice", role: "user" });
    assert.equal(afterCancel.toolExecutions.length, 0);
    assert.ok(afterCancel.reply.toLowerCase().includes("cancelled"));
    assert.ok(moviesDb.some((m) => m.id === 185));
  });

  test("database failure marks DATABASE_STATUS ERROR instead of falsely claiming library is empty", async () => {
    dbFailing = true;
    let seenPrompt = "";
    await runAgentTurn({
      ctx: { userId: 1, username: "alice", role: "user" },
      messages: [{ role: "user", content: "Is One Piece in my library?" }],
      chatFn: async (opts) => {
        seenPrompt = opts.messages[0].content;
        return "I cannot verify your library right now because the database is unavailable.";
      },
    });
    assert.ok(seenPrompt.includes("DATABASE_STATUS: ERROR"));
  });

  test("buildComprehensiveContext marks PARTIAL LIBRARY MANIFEST when dataset exceeds 48KB", () => {
    const huge = Array.from({ length: 400 }, (_, idx) => ({
      id: idx + 1,
      username: "alice",
      movie_name: `Long Movie Title Number ${idx + 1}`,
      type: "movie",
      status: "completed",
      rating: 8,
      personal_review: "A".repeat(120),
      watch_order_rank: null,
      watch_link: null,
      tmdb_id: 20000 + idx,
      genres: '["Drama"]',
      release_year: 2020,
      runtime: 120,
      language: "en",
      poster_url: "",
      overview: "",
      created_at: "",
      updated_at: "",
    }));

    const ctx = buildComprehensiveContext({
      username: "alice",
      userMovies: huge,
      userProfile: null,
    });
    assert.equal(ctx.isPartialManifest, true);
    assert.ok(ctx.includedCount < 400);
    assert.ok(ctx.contextText.includes("PARTIAL LIBRARY MANIFEST"));
    assert.equal(ctx.aggregates.total, 400);
  });
});
