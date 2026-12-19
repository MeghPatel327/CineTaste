import { z } from "zod";
import { searchTMDB, getTMDBDetails, getTMDBPosterUrl } from "@/features/movies/tmdbService";
import { getUserMovies, getMovieById, type MovieRow } from "@/features/movies/movieRepository";
import {
  addMovieService,
  updateMovieService,
  deleteMovieService,
  getMovieDetailsWithLibraryContext,
} from "@/features/movies/movieService";
import {
  getPendingQueue,
  moveMovieUp,
  moveMovieDown,
  moveQueueItemToPosition,
  reorderQueue,
} from "@/features/movies/queueService";
import { generateTasteDna } from "@/features/profile/tasteDnaService";
import { getRecommendationProfile } from "@/features/recommendations/recommendationProfileRepository";
import {
  getRecommendations,
  invalidateRecommendations,
} from "@/features/recommendations/recommendationService";
import { generateProfileAsync } from "@/features/recommendations/profileGenerator";
import { getDashboardStatsService } from "@/features/dashboard/dashboardService";
import { withIdempotency } from "@/lib/idempotency";
import { IdempotencyError } from "@/lib/idempotencyUtils";
import { ApiError } from "@/lib/ApiError";
import {
  classifyLibraryFormat,
  computeLibraryAggregates,
  normalizeTitleForMatch,
} from "./libraryContextBuilder";
import type { ToolContext, ToolDefinition, ToolExecutionOutcome } from "./toolTypes";

const statusEnum = z.enum(["completed", "pending", "dropped", "watching", "on_hold"]);

function mapMutationError(err: unknown, fallbackSummary: string): ToolExecutionOutcome<never> {
  if (err instanceof IdempotencyError) {
    if (err.code === "BUSY") return { status: "failed", summary: err.message, error: "BUSY" };
    if (err.code === "IN_PROGRESS") {
      return {
        status: "uncertain",
        summary: "This action is already in progress or could not be verified yet. I will not repeat it automatically.",
        error: err.message,
      };
    }
    return {
      status: "failed",
      summary: err.message,
      error: err.message,
    };
  }
  if (err instanceof ApiError) {
    return {
      status: "failed",
      summary: err.message,
      error: err.message,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    status: "uncertain",
    summary: `${fallbackSummary}: ${msg}`,
    error: msg,
  };
}

async function getCachedUserMovies(ctx: ToolContext): Promise<MovieRow[]> {
  if (ctx.turnCache?.movies) {
    return ctx.turnCache.movies;
  }
  const movies = await getUserMovies(ctx.username);
  if (ctx.turnCache) {
    ctx.turnCache.movies = movies;
  }
  return movies;
}

function invalidateTurnCache(ctx: ToolContext) {
  if (ctx.turnCache) {
    ctx.turnCache.movies = undefined;
    ctx.turnCache.profile = undefined;
  }
}

async function requireOwnedMovie(movieId: number, username: string, ctx?: ToolContext): Promise<MovieRow> {
  if (ctx?.turnCache?.movies) {
    const cached = ctx.turnCache.movies.find((m) => m.id === movieId);
    if (cached) return cached;
  }
  const movie = await getMovieById(movieId);
  if (!movie) {
    throw new ApiError(404, "NOT_FOUND", `Library entry #${movieId} was not found.`);
  }
  if (movie.username !== username) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to access this library entry.");
  }
  return movie;
}

function movieFingerprint(m: MovieRow): string {
  return `${m.id}:${m.status}:${m.rating}:${m.watch_order_rank ?? "null"}:${m.updated_at}`;
}

export function buildMovieStateFingerprint(m: MovieRow): string {
  return movieFingerprint(m);
}

// ─── Tool Definitions ─────────────────────────────────────────────────────────

const searchMediaTool: ToolDefinition = {
  name: "search_media",
  description: "Search TMDB for movies, TV series, or anime by title. Returns tmdbId, mediaType ('movie' or 'tv'), title, year, and overview.",
  access: "read",
  enabled: true,
  requiresConfirmation: false,
  inputSchema: z.object({
    query: z.string().min(1).max(120),
    mediaType: z.enum(["movie", "tv", "all"]).optional().default("all"),
    limit: z.number().int().min(1).max(10).optional().default(5),
  }).strict(),
  execute: async (args, ctx) => {
    const results = await searchTMDB(args.query, ctx.signal);
    const filtered = results
      .filter((r) => args.mediaType === "all" || r.media_type === args.mediaType)
      .slice(0, args.limit)
      .map((r) => ({
        tmdbId: r.id,
        mediaType: r.media_type,
        title: r.title || r.name || "Untitled",
        year: (r.release_date || r.first_air_date || "").split("-")[0] || null,
        language: r.original_language,
        overview: (r.overview || "").slice(0, 220),
      }));
    return {
      status: "executed",
      data: filtered,
      summary: `Found ${filtered.length} TMDB match(es) for "${args.query}".`,
    };
  },
};

const getMediaDetailsTool: ToolDefinition = {
  name: "get_media_details",
  description: "Get full TMDB details and whether the title is already in the user's library.",
  access: "read",
  enabled: true,
  requiresConfirmation: false,
  inputSchema: z.object({
    tmdbId: z.number().int().positive(),
    mediaType: z.enum(["movie", "tv"]),
  }).strict(),
  execute: async (args, ctx) => {
    const details = await getMovieDetailsWithLibraryContext(args.tmdbId, args.mediaType, ctx.username);
    return {
      status: "executed",
      data: {
        tmdbId: details.tmdb_id,
        title: details.title,
        type: details.type,
        year: details.release_year,
        genres: details.genres,
        runtime: details.runtime,
        voteAverage: details.vote_average,
        director: details.director,
        overview: details.overview,
        inLibrary: details.inLibrary,
        libraryEntry: details.libraryData
          ? {
              movieId: details.libraryData.id,
              status: details.libraryData.status,
              rating: details.libraryData.rating,
              personalReview: details.libraryData.personal_review,
              watchOrderRank: details.libraryData.watch_order_rank,
            }
          : null,
      },
      summary: `Loaded details for "${details.title}" (${details.release_year || "N/A"}).`,
    };
  },
};

const getLibraryTool: ToolDefinition = {
  name: "get_library",
  description:
    "List titles in the user's complete library with optional filters (status, type, format 'movie'|'series'|'anime', genre, search, minRating, maxRating, hasReview) and pagination (offset, limit).",
  access: "read",
  enabled: true,
  requiresConfirmation: false,
  inputSchema: z.object({
    status: statusEnum.optional(),
    type: z.enum(["movie", "series"]).optional(),
    format: z.enum(["movie", "series", "anime"]).optional(),
    genre: z.string().min(1).max(60).optional(),
    search: z.string().min(1).max(120).optional(),
    minRating: z.number().min(0).max(10).optional(),
    maxRating: z.number().min(0).max(10).optional(),
    hasReview: z.boolean().optional(),
    offset: z.number().int().min(0).optional().default(0),
    limit: z.number().int().min(1).max(500).optional().default(100),
  }).strict(),
  execute: async (args, ctx) => {
    const movies = await getCachedUserMovies(ctx);
    let filtered = movies;
    if (args.status) filtered = filtered.filter((m) => m.status === args.status);
    if (args.type) filtered = filtered.filter((m) => m.type === args.type);
    if (args.format) filtered = filtered.filter((m) => classifyLibraryFormat(m) === args.format);
    if (args.genre) {
      const g = args.genre.toLowerCase();
      filtered = filtered.filter((m) => (m.genres || "").toLowerCase().includes(g));
    }
    if (args.search) {
      const qRaw = args.search.toLowerCase().trim();
      const qNorm = normalizeTitleForMatch(args.search);
      filtered = filtered.filter(
        (m) =>
          m.movie_name.toLowerCase().includes(qRaw) ||
          (qNorm && normalizeTitleForMatch(m.movie_name).includes(qNorm))
      );
    }
    if (args.minRating !== undefined) {
      filtered = filtered.filter((m) => Number(m.rating) >= args.minRating!);
    }
    if (args.maxRating !== undefined) {
      filtered = filtered.filter((m) => Number(m.rating) <= args.maxRating!);
    }
    if (args.hasReview !== undefined) {
      filtered = filtered.filter((m) =>
        args.hasReview ? Boolean(m.personal_review?.trim()) : !m.personal_review?.trim()
      );
    }
    const sliced = filtered.slice(args.offset, args.offset + args.limit);
    const items = sliced.map((m) => ({
      movieId: m.id,
      tmdbId: m.tmdb_id,
      title: m.movie_name,
      type: m.type,
      format: classifyLibraryFormat(m),
      status: m.status,
      rating: m.rating,
      releaseYear: m.release_year,
      genres: m.genres,
      language: m.language,
      runtime: m.runtime,
      watchOrderRank: m.watch_order_rank,
      watchLink: m.watch_link,
      personalReview: m.personal_review,
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    }));
    return {
      status: "executed",
      data: {
        totalLibraryCount: movies.length,
        totalMatched: filtered.length,
        offset: args.offset,
        limit: args.limit,
        hasMore: args.offset + items.length < filtered.length,
        items,
      },
      summary: `Retrieved ${items.length} of ${filtered.length} matching library entries (total library: ${movies.length}).`,
    };
  },
};

const findLibraryEntryTool: ToolDefinition = {
  name: "find_library_entry",
  description:
    "Find titles in the user's complete library by movieId or title (exact, normalized, or partial match). Returns canonical movieId, status, rating, review, queue rank, and metadata.",
  access: "read",
  enabled: true,
  requiresConfirmation: false,
  inputSchema: z.object({
    movieId: z.number().int().positive().optional(),
    title: z.string().min(1).max(120).optional(),
  }).strict().refine((d) => d.movieId !== undefined || d.title !== undefined, {
    message: "Provide movieId or title",
  }),
  execute: async (args, ctx) => {
    const formatEntry = (m: MovieRow) => ({
      movieId: m.id,
      tmdbId: m.tmdb_id,
      title: m.movie_name,
      type: m.type,
      format: classifyLibraryFormat(m),
      status: m.status,
      rating: m.rating,
      releaseYear: m.release_year,
      genres: m.genres,
      language: m.language,
      runtime: m.runtime,
      watchOrderRank: m.watch_order_rank,
      watchLink: m.watch_link,
      personalReview: m.personal_review,
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    });

    if (args.movieId !== undefined) {
      const m = await requireOwnedMovie(args.movieId, ctx.username, ctx);
      return {
        status: "executed",
        data: [formatEntry(m)],
        summary: `Found "${m.movie_name}" (ID ${m.id}).`,
      };
    }

    const qRaw = (args.title || "").trim().toLowerCase();
    const qNorm = normalizeTitleForMatch(args.title || "");
    const movies = await getCachedUserMovies(ctx);

    const exact = movies.filter(
      (m) =>
        m.movie_name.toLowerCase() === qRaw ||
        (qNorm && normalizeTitleForMatch(m.movie_name) === qNorm)
    );
    const partial = movies.filter(
      (m) =>
        m.movie_name.toLowerCase().includes(qRaw) ||
        (qNorm && normalizeTitleForMatch(m.movie_name).includes(qNorm))
    );
    // Merge exact first, then additional partial matches without losing related titles (e.g. One Piece + One Piece Film: GOLD)
    const seen = new Set<number>();
    const combined: MovieRow[] = [];
    for (const m of [...exact, ...partial]) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        combined.push(m);
      }
    }

    return {
      status: "executed",
      data: combined.slice(0, 25).map(formatEntry),
      summary: `Found ${combined.length} library match(es) for "${args.title}".`,
    };
  },
};

const getWatchQueueTool: ToolDefinition = {
  name: "get_watch_queue",
  description:
    "Get the user's complete pending watch queue ordered by watch_order_rank, with optional format filter ('movie'|'series'|'anime') and position range (startPosition, endPosition).",
  access: "read",
  enabled: true,
  requiresConfirmation: false,
  inputSchema: z.object({
    format: z.enum(["movie", "series", "anime"]).optional(),
    startPosition: z.number().int().min(1).optional(),
    endPosition: z.number().int().min(1).optional(),
  }).strict(),
  execute: async (args, ctx) => {
    const movies = await getCachedUserMovies(ctx);
    const fullQueue = movies
      .filter((m) => m.status === "pending")
      .sort((a, b) => (a.watch_order_rank || Infinity) - (b.watch_order_rank || Infinity))
      .map((m, idx) => ({
        position: m.watch_order_rank ?? idx + 1,
        movieId: m.id,
        tmdbId: m.tmdb_id,
        title: m.movie_name,
        type: m.type,
        format: classifyLibraryFormat(m),
        status: m.status,
        rating: m.rating,
        releaseYear: m.release_year,
        genres: m.genres,
        watchOrderRank: m.watch_order_rank ?? idx + 1,
        personalReview: m.personal_review,
      }));

    let filtered = fullQueue;
    if (args.format) {
      filtered = filtered.filter((item) => item.format === args.format);
    }
    if (args.startPosition !== undefined) {
      filtered = filtered.filter((item) => item.position >= args.startPosition!);
    }
    if (args.endPosition !== undefined) {
      filtered = filtered.filter((item) => item.position <= args.endPosition!);
    }

    return {
      status: "executed",
      data: {
        totalInQueue: fullQueue.length,
        matchedCount: filtered.length,
        items: filtered,
      },
      summary: `Retrieved ${filtered.length} of ${fullQueue.length} pending queue title(s).`,
    };
  },
};

const getTasteDnaTool: ToolDefinition = {
  name: "get_taste_dna",
  description: "Get the user's Taste DNA profile, strong likes, strong dislikes, genre averages, and preferred eras.",
  access: "read",
  enabled: true,
  requiresConfirmation: false,
  inputSchema: z.object({}).strict(),
  execute: async (_args, ctx) => {
    const [movies, profile] = await Promise.all([
      getCachedUserMovies(ctx),
      ctx.turnCache?.profile !== undefined
        ? Promise.resolve(ctx.turnCache.profile)
        : getRecommendationProfile(ctx.username),
    ]);
    const dna = generateTasteDna(movies, profile);
    return {
      status: "executed",
      data: dna,
      summary: "Loaded Taste DNA profile.",
    };
  },
};

const getRecommendationsTool: ToolDefinition = {
  name: "get_recommendations",
  description: "Get personalized movie, series, and anime recommendations for the user.",
  access: "read",
  enabled: true,
  requiresConfirmation: false,
  inputSchema: z.object({
    limit: z.number().int().min(1).max(20).optional().default(10),
  }).strict(),
  execute: async (args, ctx) => {
    const recs = await getRecommendations(ctx.username, { limit: args.limit });
    return {
      status: "executed",
      data: recs.map((r) => ({
        tmdbId: r.tmdb_id,
        title: r.title,
        mediaType: r.media_type,
        year: r.release_year,
        genres: r.genres,
        score: r.score,
        reasons: r.reasons,
      })),
      summary: `Retrieved ${recs.length} personalized recommendation(s).`,
    };
  },
};

const getDashboardStatsTool: ToolDefinition = {
  name: "get_dashboard_stats",
  description: "Get dashboard stats (counts, completion percentage, average rating, next 5 in queue, insights).",
  access: "read",
  enabled: true,
  requiresConfirmation: false,
  inputSchema: z.object({}).strict(),
  execute: async (_args, ctx) => {
    const preloadedMovies = await getCachedUserMovies(ctx);
    const dashboard = await getDashboardStatsService(ctx.username, {
      preloadedMovies,
      preloadedProfile: ctx.turnCache?.profile,
      includeRecommendations: false,
    });
    return {
      status: "executed",
      data: {
        stats: dashboard.stats,
        insights: dashboard.insights,
        favoriteGenres: dashboard.favoriteGenres,
        next5: dashboard.next5.map((m) => ({
          movieId: m.id,
          title: m.movie_name,
          watchOrderRank: m.watch_order_rank,
        })),
      },
      summary: "Loaded dashboard statistics.",
    };
  },
};

const getLibraryStatisticsTool: ToolDefinition = {
  name: "get_library_statistics",
  description: "Get complete deterministic library statistics across all entries (counts by format & status, averages, completion %, completed hours, highest/lowest rated, 10/10 titles).",
  access: "read",
  enabled: true,
  requiresConfirmation: false,
  inputSchema: z.object({}).strict(),
  execute: async (_args, ctx) => {
    const movies = await getCachedUserMovies(ctx);
    const aggregates = computeLibraryAggregates(movies);
    return {
      status: "executed",
      data: aggregates,
      summary: `Computed complete statistics across ${movies.length} library entries.`,
    };
  },
};

// ─── Write Tools ──────────────────────────────────────────────────────────────

const addToLibraryTool: ToolDefinition = {
  name: "add_to_library",
  description: "Add a verified TMDB movie or TV series to the user's library. Always resolve tmdbId and mediaType via search_media first.",
  access: "write",
  enabled: true,
  requiresConfirmation: false,
  invalidate: ["library", "queue", "dashboard", "discover", "profile", "recommendations"],
  inputSchema: z.object({
    tmdbId: z.number().int().positive(),
    mediaType: z.enum(["movie", "tv"]),
    status: statusEnum.optional().default("pending"),
    rating: z.number().min(0).max(10).optional().default(0),
    personal_review: z.string().max(2000).optional().default(""),
    watch_link: z.string().url().nullable().optional(),
  }).strict(),
  execute: async (args, ctx, meta) => {
    if (!meta?.idempotencyKey) {
      return { status: "failed", summary: "Missing server idempotency key", error: "MISSING_IDEMPOTENCY_KEY" };
    }
    try {
      const tmdb = await getTMDBDetails(args.tmdbId, args.mediaType, undefined, ctx.signal);
      if (!tmdb) {
        return { status: "failed", summary: `TMDB ${args.mediaType} #${args.tmdbId} not found.`, error: "TMDB_NOT_FOUND" };
      }
      const title = tmdb.title || tmdb.name || "Untitled";
      const releaseYearStr = (tmdb.release_date || tmdb.first_air_date || "").split("-")[0];
      const releaseYear = releaseYearStr ? parseInt(releaseYearStr, 10) : 0;
      const runtime = tmdb.runtime || (tmdb.episode_run_time && tmdb.episode_run_time[0]) || 0;

      const res = await addMovieService(
        ctx.userId,
        ctx.username,
        {
          movie_name: title,
          type: args.mediaType === "tv" ? "series" : "movie",
          status: args.status,
          rating: args.rating,
          personal_review: args.personal_review,
          watch_link: args.watch_link ?? null,
          tmdb_id: tmdb.id,
          genres: JSON.stringify((tmdb.genres || []).map((g) => g.name)),
          release_year: isNaN(releaseYear) ? 0 : releaseYear,
          runtime,
          language: tmdb.original_language || "en",
          poster_url: getTMDBPosterUrl(tmdb.poster_path) || "",
          overview: tmdb.overview || "",
        },
        meta.idempotencyKey
      );

      invalidateTurnCache(ctx);
      return {
        status: res.idempotent ? "replayed" : "executed",
        data: res.data,
        entityId: res.data.id,
        entityTitle: res.data.movie_name,
        updatedMovie: res.data,
        previousState: undefined,
        resultingState: {
          status: res.data.status,
          rating: res.data.rating,
          watch_order_rank: res.data.watch_order_rank,
        },
        invalidate: ["library", "queue", "dashboard", "discover", "profile", "recommendations"],
        summary: `Added "${res.data.movie_name}" (${res.data.release_year || "N/A"}) to your library with status "${res.data.status}".`,
      };
    } catch (err) {
      return mapMutationError(err, "Failed to add title to library");
    }
  },
};

const updateLibraryEntryTool: ToolDefinition = {
  name: "update_library_entry",
  description: "Update status, rating, personal_review, and/or watch_link of an existing library entry in a single call.",
  access: "write",
  enabled: true,
  requiresConfirmation: false,
  invalidate: ["library", "queue", "dashboard", "profile", "recommendations"],
  inputSchema: z.object({
    movieId: z.number().int().positive(),
    status: statusEnum.optional(),
    rating: z.number().min(0).max(10).optional(),
    personal_review: z.string().max(2000).optional(),
    watch_link: z.string().url().nullable().optional(),
  }).strict().refine(
    (d) =>
      d.status !== undefined ||
      d.rating !== undefined ||
      d.personal_review !== undefined ||
      d.watch_link !== undefined,
    { message: "At least one field to update must be provided" }
  ),
  execute: async (args, ctx, meta) => {
    if (!meta?.idempotencyKey) {
      return { status: "failed", summary: "Missing server idempotency key", error: "MISSING_IDEMPOTENCY_KEY" };
    }
    try {
      const { movieId, ...updates } = args;
      const before = await requireOwnedMovie(movieId, ctx.username, ctx).catch(() => null);
      const previousState = before
        ? {
            status: before.status,
            rating: before.rating,
            watch_order_rank: before.watch_order_rank,
            personal_review: before.personal_review,
          }
        : undefined;
      const res = await updateMovieService(movieId, ctx.userId, ctx.username, updates, meta.idempotencyKey);
      invalidateTurnCache(ctx);
      const parts: string[] = [];
      if (updates.status !== undefined) parts.push(`status="${updates.status}"`);
      if (updates.rating !== undefined) parts.push(`rating=${updates.rating}/10`);
      if (updates.personal_review !== undefined) parts.push("review updated");
      if (updates.watch_link !== undefined) parts.push("watch link updated");

      return {
        status: res.idempotent ? "replayed" : "executed",
        data: res.data,
        entityId: res.data.id,
        entityTitle: res.data.movie_name,
        updatedMovie: res.data,
        previousState,
        resultingState: {
          status: res.data.status,
          rating: res.data.rating,
          watch_order_rank: res.data.watch_order_rank,
          personal_review: res.data.personal_review,
        },
        invalidate: updates.status !== undefined
          ? ["library", "queue", "dashboard", "profile", "recommendations"]
          : ["library", "dashboard", "profile"],
        summary: `Updated "${res.data.movie_name}" (${parts.join(", ")}).`,
      };
    } catch (err) {
      return mapMutationError(err, "Failed to update library entry");
    }
  },
};

const updateWatchStatusTool: ToolDefinition = {
  name: "update_watch_status",
  description: "Update the watch status of an existing library entry ('completed', 'pending', 'watching', 'on_hold', 'dropped').",
  access: "write",
  enabled: true,
  requiresConfirmation: false,
  invalidate: ["library", "queue", "dashboard", "profile", "recommendations"],
  inputSchema: z.object({
    movieId: z.number().int().positive(),
    status: statusEnum,
  }).strict(),
  execute: async (args, ctx, meta) => {
    return updateLibraryEntryTool.execute(args, ctx, meta);
  },
};

const setRatingTool: ToolDefinition = {
  name: "set_rating",
  description: "Set the numeric rating (0 to 10) for an existing library entry.",
  access: "write",
  enabled: true,
  requiresConfirmation: false,
  invalidate: ["library", "dashboard", "profile"],
  inputSchema: z.object({
    movieId: z.number().int().positive(),
    rating: z.number().min(0).max(10),
  }).strict(),
  execute: async (args, ctx, meta) => {
    return updateLibraryEntryTool.execute(args, ctx, meta);
  },
};

const setReviewTool: ToolDefinition = {
  name: "set_review",
  description: "Set the personal review text for an existing library entry.",
  access: "write",
  enabled: true,
  requiresConfirmation: false,
  invalidate: ["library"],
  inputSchema: z.object({
    movieId: z.number().int().positive(),
    personal_review: z.string().max(2000),
  }).strict(),
  execute: async (args, ctx, meta) => {
    return updateLibraryEntryTool.execute(args, ctx, meta);
  },
};

const removeFromLibraryTool: ToolDefinition = {
  name: "remove_from_library",
  description: "Delete a title from the user's library. Always requires explicit user confirmation.",
  access: "write",
  enabled: true,
  requiresConfirmation: true,
  invalidate: ["library", "queue", "dashboard", "discover", "profile", "recommendations"],
  inputSchema: z.object({
    movieId: z.number().int().positive(),
  }).strict(),
  buildConfirmationPreview: async (args, ctx) => {
    const movie = await requireOwnedMovie(args.movieId, ctx.username);
    return {
      preview: `Remove "${movie.movie_name}" (${movie.release_year || "N/A"}) from your library? Its rating, review and queue position will be removed.`,
      entityId: movie.id,
      entityTitle: movie.movie_name,
      stateFingerprint: movieFingerprint(movie),
    };
  },
  execute: async (args, ctx, meta) => {
    if (!meta?.idempotencyKey) {
      return { status: "failed", summary: "Missing server idempotency key", error: "MISSING_IDEMPOTENCY_KEY" };
    }
    try {
      const existing = await requireOwnedMovie(args.movieId, ctx.username);
      const previousState = {
        status: existing.status,
        rating: existing.rating,
        watch_order_rank: existing.watch_order_rank,
      };
      const res = await deleteMovieService(args.movieId, ctx.userId, ctx.username, meta.idempotencyKey);
      invalidateTurnCache(ctx);
      return {
        status: res.idempotent ? "replayed" : "executed",
        data: { deletedId: args.movieId, title: existing.movie_name },
        entityId: args.movieId,
        entityTitle: existing.movie_name,
        previousState,
        resultingState: undefined,
        invalidate: ["library", "queue", "dashboard", "discover", "profile", "recommendations"],
        summary: `Removed "${existing.movie_name}" from your library.`,
      };
    } catch (err) {
      return mapMutationError(err, "Failed to remove title from library");
    }
  },
};

const addToQueueTool: ToolDefinition = {
  name: "add_to_queue",
  description: "Add a title to the user's pending watch queue. Provide movieId for an existing library entry, or tmdbId + mediaType for a new title.",
  access: "write",
  enabled: true,
  requiresConfirmation: false,
  invalidate: ["library", "queue", "dashboard"],
  inputSchema: z.object({
    movieId: z.number().int().positive().optional(),
    tmdbId: z.number().int().positive().optional(),
    mediaType: z.enum(["movie", "tv"]).optional(),
  }).strict().refine(
    (d) => d.movieId !== undefined || (d.tmdbId !== undefined && d.mediaType !== undefined),
    { message: "Provide movieId, or both tmdbId and mediaType" }
  ),
  execute: async (args, ctx, meta) => {
    if (args.movieId !== undefined) {
      return updateLibraryEntryTool.execute({ movieId: args.movieId, status: "pending" }, ctx, meta);
    }
    return addToLibraryTool.execute(
      {
        tmdbId: args.tmdbId!,
        mediaType: args.mediaType!,
        status: "pending",
        rating: 0,
        personal_review: "",
      },
      ctx,
      meta
    );
  },
};

const removeFromQueueTool: ToolDefinition = {
  name: "remove_from_queue",
  description: "Remove a pending title from the watch queue by setting its status to 'on_hold', 'completed', or 'dropped' (default 'on_hold').",
  access: "write",
  enabled: true,
  requiresConfirmation: false,
  invalidate: ["library", "queue", "dashboard"],
  inputSchema: z.object({
    movieId: z.number().int().positive(),
    newStatus: z.enum(["on_hold", "completed", "dropped"]).optional().default("on_hold"),
  }).strict(),
  execute: async (args, ctx, meta) => {
    return updateLibraryEntryTool.execute({ movieId: args.movieId, status: args.newStatus }, ctx, meta);
  },
};

const moveQueueItemTool: ToolDefinition = {
  name: "move_queue_item",
  description: "Move a pending library title up, down, or to an explicit 1-based queue position.",
  access: "write",
  enabled: true,
  requiresConfirmation: false,
  invalidate: ["library", "queue", "dashboard"],
  inputSchema: z.object({
    movieId: z.number().int().positive(),
    direction: z.enum(["up", "down"]).optional(),
    position: z.number().int().min(1).optional(),
  }).strict().refine((d) => d.direction !== undefined || d.position !== undefined, {
    message: "Provide either direction ('up'|'down') or position (>= 1)",
  }),
  execute: async (args, ctx, meta) => {
    if (!meta?.idempotencyKey) {
      return { status: "failed", summary: "Missing server idempotency key", error: "MISSING_IDEMPOTENCY_KEY" };
    }
    try {
      await requireOwnedMovie(args.movieId, ctx.username);
      if (args.position !== undefined) {
        const res = await moveQueueItemToPosition(args.movieId, args.position, ctx.userId, ctx.username, meta.idempotencyKey);
        invalidateTurnCache(ctx);
        return {
          status: res.idempotent ? "replayed" : "executed",
          data: res.data.moved,
          entityId: res.data.moved.id,
          entityTitle: res.data.moved.movie_name,
          updatedMovie: res.data.moved,
          invalidate: ["library", "queue", "dashboard"],
          summary: `Moved "${res.data.moved.movie_name}" to queue position #${res.data.moved.watch_order_rank}.`,
        };
      }
      const fn = args.direction === "up" ? moveMovieUp : moveMovieDown;
      const res = await fn(args.movieId, ctx.userId, ctx.username, meta.idempotencyKey);
      invalidateTurnCache(ctx);
      return {
        status: res.idempotent ? "replayed" : "executed",
        data: res.data,
        entityId: res.data.moved.id,
        entityTitle: res.data.moved.movie_name,
        updatedMovie: res.data.moved,
        invalidate: ["library", "queue", "dashboard"],
        summary: `Moved "${res.data.moved.movie_name}" ${args.direction} to queue position #${res.data.moved.watch_order_rank}.`,
      };
    } catch (err) {
      return mapMutationError(err, "Failed to move queue item");
    }
  },
};

const reorderQueueTool: ToolDefinition = {
  name: "reorder_queue",
  description: "Reorder the pending watch queue using an explicit array of movieIds. Requires confirmation if more than 3 items are reordered.",
  access: "write",
  enabled: true,
  requiresConfirmation: (args) => Array.isArray(args.orderedMovieIds) && args.orderedMovieIds.length > 3,
  invalidate: ["library", "queue", "dashboard"],
  inputSchema: z.object({
    orderedMovieIds: z.array(z.number().int().positive()).min(1).max(50),
  }).strict(),
  buildConfirmationPreview: async (args, ctx) => {
    const queue = await getPendingQueue(ctx.username);
    const byId = new Map(queue.map((m) => [m.id, m.movie_name]));
    const names = (args.orderedMovieIds as number[]).map((id) => byId.get(id) || `#${id}`);
    return {
      preview: `Reorder ${args.orderedMovieIds.length} items in your watch queue to: ${names.slice(0, 5).join(" → ")}${names.length > 5 ? " ..." : ""}?`,
      stateFingerprint: queue.map((m) => `${m.id}:${m.watch_order_rank}`).join(","),
    };
  },
  execute: async (args, ctx, meta) => {
    if (!meta?.idempotencyKey) {
      return { status: "failed", summary: "Missing server idempotency key", error: "MISSING_IDEMPOTENCY_KEY" };
    }
    try {
      const res = await reorderQueue(args.orderedMovieIds, ctx.userId, ctx.username, meta.idempotencyKey);
      invalidateTurnCache(ctx);
      return {
        status: res.idempotent ? "replayed" : "executed",
        data: res.data.map((m) => ({ movieId: m.id, title: m.movie_name, rank: m.watch_order_rank })),
        invalidate: ["library", "queue", "dashboard"],
        summary: `Reordered ${res.data.length} item(s) in your watch queue.`,
      };
    } catch (err) {
      return mapMutationError(err, "Failed to reorder watch queue");
    }
  },
};

const regenerateRecommendationsTool: ToolDefinition = {
  name: "regenerate_recommendations",
  description: "Regenerate the user's Taste DNA profile and refresh personalized recommendations.",
  access: "write",
  enabled: true,
  requiresConfirmation: false,
  invalidate: ["profile", "recommendations", "dashboard"],
  inputSchema: z.object({}).strict(),
  execute: async (_args, ctx, meta) => {
    if (!meta?.idempotencyKey) return { status: "failed", summary: "Missing server idempotency key" };
    try {
      const result = await withIdempotency(ctx.userId, "regenerate_recommendations", meta.idempotencyKey, {}, async () => {
        await generateProfileAsync(ctx.username);
        await invalidateRecommendations(ctx.username);
        const recs = await getRecommendations(ctx.username, { limit: 10, forceRefresh: true });
        return {
          picks: recs.slice(0, 5).map((r) => ({ title: r.title, score: r.score, mediaType: r.media_type })),
          count: recs.length,
        };
      });
      return {
        status: result.idempotent ? "replayed" : "executed",
        data: result.data.picks,
        invalidate: ["profile", "recommendations", "dashboard"],
        summary: `Regenerated Taste DNA and ${result.data.count} fresh recommendations.`,
      };
    } catch (err) {
      return mapMutationError(err, "Failed to regenerate recommendations");
    }
  },
};

// ─── Registry ─────────────────────────────────────────────────────────────────

const ALL_TOOLS: ToolDefinition[] = [
  // Read tools
  searchMediaTool,
  getMediaDetailsTool,
  getLibraryTool,
  findLibraryEntryTool,
  getWatchQueueTool,
  getTasteDnaTool,
  getRecommendationsTool,
  getDashboardStatsTool,
  getLibraryStatisticsTool,
  // Write tools
  addToLibraryTool,
  updateLibraryEntryTool,
  updateWatchStatusTool,
  setRatingTool,
  setReviewTool,
  removeFromLibraryTool,
  addToQueueTool,
  removeFromQueueTool,
  moveQueueItemTool,
  reorderQueueTool,
  regenerateRecommendationsTool,
];

export const TOOL_REGISTRY = new Map<string, ToolDefinition>(
  ALL_TOOLS.map((tool) => [tool.name, tool])
);

export function getRegisteredTool(name: string): ToolDefinition | null {
  const tool = TOOL_REGISTRY.get(name);
  if (!tool || !tool.enabled) return null;
  return tool;
}

export function listEnabledTools(): ToolDefinition[] {
  return ALL_TOOLS.filter((t) => t.enabled);
}

export async function verifyTargetStateFingerprint(
  toolName: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  expectedFingerprint: string
): Promise<{ valid: boolean; reason?: string }> {
  if (toolName === "remove_from_library") {
    const movieId = Number(args.movieId);
    const movie = await getMovieById(movieId);
    if (!movie || movie.username !== ctx.username) {
      return { valid: false, reason: "The target title is no longer in your library." };
    }
    if (movieFingerprint(movie) !== expectedFingerprint) {
      return { valid: false, reason: "The target title was modified since this confirmation was created. Please request the action again." };
    }
  } else if (toolName === "reorder_queue") {
    const queue = await getPendingQueue(ctx.username);
    const fp = queue.map((m) => `${m.id}:${m.watch_order_rank}`).join(",");
    if (fp !== expectedFingerprint) {
      return { valid: false, reason: "Your watch queue changed since this confirmation was created. Please request the reorder again." };
    }
  }
  return { valid: true };
}
