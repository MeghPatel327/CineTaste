import type { MovieRow } from "@/features/movies/movieRepository";
import { isAnime } from "@/features/movies/animeClassifier";
import { generateTasteDna } from "@/features/profile/tasteDnaService";
import type { RecommendationProfileRow } from "@/features/recommendations/recommendationProfileRepository";
import type { RecommendationItem } from "@/features/recommendations/recommendationSetRepository";
import type { ScreenContextData } from "@/lib/screenContext";

const MAX_CONTEXT_CHARS = 48_000;

export type MediaFormat = "movie" | "series" | "anime";

export function parseMovieGenres(raw: string | undefined | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map((g) => String(g).trim()).filter(Boolean);
  } catch {
    // fallback to comma-separated
  }
  return String(raw)
    .split(",")
    .map((g) => g.trim())
    .filter(Boolean);
}

export function classifyLibraryFormat(movie: MovieRow): MediaFormat {
  const genres = parseMovieGenres(movie.genres);
  if (
    isAnime({
      title: movie.movie_name,
      genres,
      original_language: movie.language,
      type: movie.type,
    })
  ) {
    return "anime";
  }
  return movie.type === "series" ? "series" : "movie";
}

export function normalizeTitleForMatch(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface LibraryAggregates {
  total: number;
  moviesCount: number;
  seriesCount: number;
  animeCount: number;
  byStatus: {
    completed: number;
    watching: number;
    on_hold: number;
    pending: number;
    dropped: number;
  };
  ratedCount: number;
  unratedCount: number;
  avgRating: number;
  avgMovieRating: number;
  avgSeriesRating: number;
  avgAnimeRating: number;
  completionPercentage: number;
  completedHours: number;
  highestRated: Array<{ movieId: number; title: string; rating: number; format: MediaFormat }>;
  lowestRated: Array<{ movieId: number; title: string; rating: number; format: MediaFormat }>;
  perfectTens: Array<{ movieId: number; title: string; releaseYear: number; format: MediaFormat }>;
}

export function computeLibraryAggregates(movies: MovieRow[]): LibraryAggregates {
  let moviesCount = 0;
  let seriesCount = 0;
  let animeCount = 0;

  const byStatus = {
    completed: 0,
    watching: 0,
    on_hold: 0,
    pending: 0,
    dropped: 0,
  };

  let ratedSum = 0;
  let ratedCount = 0;
  let movieRatedSum = 0;
  let movieRatedCount = 0;
  let seriesRatedSum = 0;
  let seriesRatedCount = 0;
  let animeRatedSum = 0;
  let animeRatedCount = 0;
  let completedMinutes = 0;

  let maxRating = -1;
  let minRating = Infinity;

  const ratedEntries: Array<{ movieId: number; title: string; rating: number; format: MediaFormat }> = [];
  const perfectTens: Array<{ movieId: number; title: string; releaseYear: number; format: MediaFormat }> = [];

  for (const m of movies) {
    const format = classifyLibraryFormat(m);
    if (format === "anime") animeCount++;
    else if (format === "series") seriesCount++;
    else moviesCount++;

    if (m.status in byStatus) {
      byStatus[m.status as keyof typeof byStatus]++;
    }

    if (m.status === "completed" && typeof m.runtime === "number" && m.runtime > 0) {
      completedMinutes += m.runtime;
    }

    const r = Number(m.rating);
    if (Number.isFinite(r) && r > 0) {
      ratedCount++;
      ratedSum += r;
      if (format === "anime") {
        animeRatedCount++;
        animeRatedSum += r;
      } else if (format === "series") {
        seriesRatedCount++;
        seriesRatedSum += r;
      } else {
        movieRatedCount++;
        movieRatedSum += r;
      }
      if (r > maxRating) maxRating = r;
      if (r < minRating) minRating = r;
      ratedEntries.push({ movieId: m.id, title: m.movie_name, rating: r, format });
      if (r === 10) {
        perfectTens.push({
          movieId: m.id,
          title: m.movie_name,
          releaseYear: m.release_year,
          format,
        });
      }
    }
  }

  return {
    total: movies.length,
    moviesCount,
    seriesCount,
    animeCount,
    byStatus,
    ratedCount,
    unratedCount: movies.length - ratedCount,
    avgRating: ratedCount > 0 ? Number((ratedSum / ratedCount).toFixed(2)) : 0,
    avgMovieRating: movieRatedCount > 0 ? Number((movieRatedSum / movieRatedCount).toFixed(2)) : 0,
    avgSeriesRating: seriesRatedCount > 0 ? Number((seriesRatedSum / seriesRatedCount).toFixed(2)) : 0,
    avgAnimeRating: animeRatedCount > 0 ? Number((animeRatedSum / animeRatedCount).toFixed(2)) : 0,
    completionPercentage: movies.length > 0 ? Math.round((byStatus.completed / movies.length) * 100) : 0,
    completedHours: Number((completedMinutes / 60).toFixed(1)),
    highestRated: maxRating > 0 ? ratedEntries.filter((e) => e.rating === maxRating) : [],
    lowestRated: minRating < Infinity ? ratedEntries.filter((e) => e.rating === minRating) : [],
    perfectTens,
  };
}

function serializeMovieEntry(m: MovieRow): Record<string, unknown> {
  const format = classifyLibraryFormat(m);
  const entry: Record<string, unknown> = {
    id: m.id,
    tmdb_id: m.tmdb_id,
    title: m.movie_name,
    type: m.type,
    format,
    status: m.status,
    year: m.release_year || null,
    rating: Number(m.rating) > 0 ? Number(m.rating) : null,
  };
  if (m.watch_order_rank != null) entry.queue_rank = m.watch_order_rank;
  if (m.genres) entry.genres = parseMovieGenres(m.genres);
  if (m.language) entry.language = m.language;
  if (m.runtime) entry.runtime = m.runtime;
  if (m.personal_review && m.personal_review.trim()) entry.review = m.personal_review.trim();
  if (m.watch_link) entry.watch_link = m.watch_link;
  return entry;
}

export function buildScreenContextLines(screenContext?: ScreenContextData): string[] {
  if (!screenContext) return ["- Home / Dashboard"];
  const lines: string[] = [];
  const pn = screenContext.pathname || "/";
  lines.push(`- Current Screen: ${pn}`);
  if (screenContext.category) lines.push(`- Category: ${screenContext.category}`);
  if (screenContext.searchQuery) lines.push(`- Active Search Filter on Screen: "${screenContext.searchQuery}"`);
  if (screenContext.appliedFilters) {
    const { genres, era, subType, sort } = screenContext.appliedFilters;
    if (genres?.length) lines.push(`- Applied Genre Filter: ${genres.join(", ")}`);
    if (era) lines.push(`- Applied Era Filter: ${era}`);
    if (subType && subType !== "all") lines.push(`- Applied SubType: ${subType}`);
    if (sort && sort !== "recommended") lines.push(`- Active Sort: ${sort}`);
  }
  if (screenContext.displayedTitles?.length) {
    lines.push(`- Visible Titles on Screen: ${screenContext.displayedTitles.slice(0, 15).join(", ")}`);
  }
  if (screenContext.currentMovie) {
    const cur = screenContext.currentMovie;
    lines.push(
      `- Inspecting Title Modal: "${cur.title}" (${cur.year || "N/A"})` +
        `${cur.status ? ` | Status: ${cur.status}` : ""}` +
        `${cur.rating ? ` | Rating: ${cur.rating}/10` : ""}`
    );
  }
  return lines;
}

export interface ComprehensiveContextResult {
  contextText: string;
  aggregates: LibraryAggregates;
  isPartialManifest: boolean;
  includedCount: number;
}

/**
 * Restores complete authenticated user-data awareness using lossless compact JSON
 * across all statuses, queue positions, ratings, personal reviews, Taste DNA,
 * cached recommendations, and supplementary screen context.
 */
export function buildComprehensiveContext(params: {
  username: string;
  userMovies: MovieRow[];
  userProfile: RecommendationProfileRow | null;
  recommendations?: RecommendationItem[];
  screenContext?: ScreenContextData;
  contextLoadError?: string | null;
}): ComprehensiveContextResult {
  const { username, userMovies, userProfile, recommendations = [], screenContext, contextLoadError } = params;

  const aggregates = computeLibraryAggregates(userMovies);
  const tasteDna = generateTasteDna(userMovies, userProfile);

  const genreAnalytics = Object.entries(tasteDna.genreAverages)
    .sort((a, b) => b[1].avg - a[1].avg)
    .map(([genre, stat]) => `${genre}: ${stat.avg}/10 (${stat.count} titles)`);

  const watching = userMovies.filter((m) => m.status === "watching").map(serializeMovieEntry);
  const onHold = userMovies.filter((m) => m.status === "on_hold").map(serializeMovieEntry);
  const pending = userMovies
    .filter((m) => m.status === "pending")
    .sort((a, b) => (a.watch_order_rank || Infinity) - (b.watch_order_rank || Infinity))
    .map(serializeMovieEntry);
  const completed = userMovies.filter((m) => m.status === "completed").map(serializeMovieEntry);
  const dropped = userMovies.filter((m) => m.status === "dropped").map(serializeMovieEntry);

  const headerLines = [
    `USER IDENTITY & DATABASE SCOPE:`,
    `- Username: @${username}`,
    contextLoadError
      ? `- DATABASE_STATUS: ERROR (${contextLoadError}). Do NOT claim any title is absent; use read tools or report the error truthfully.`
      : `- DATABASE_STATUS: COMPLETE (${aggregates.total} total titles: ${aggregates.moviesCount} movies, ${aggregates.seriesCount} series, ${aggregates.animeCount} anime).`,
    `- BY STATUS: completed=${aggregates.byStatus.completed}, watching=${aggregates.byStatus.watching}, on_hold=${aggregates.byStatus.on_hold}, pending=${aggregates.byStatus.pending}, dropped=${aggregates.byStatus.dropped}.`,
    `- AGGREGATES: rated=${aggregates.ratedCount}, unrated=${aggregates.unratedCount}, avg_overall=${aggregates.avgRating}/10, avg_movie=${aggregates.avgMovieRating}/10, avg_series=${aggregates.avgSeriesRating}/10, avg_anime=${aggregates.avgAnimeRating}/10, completion=${aggregates.completionPercentage}%, completed_hours=${aggregates.completedHours}h.`,
    `- HIGHEST RATED: ${aggregates.highestRated.map((h) => `"${h.title}" (${h.rating}/10)`).join(", ") || "None"}`,
    `- LOWEST RATED: ${aggregates.lowestRated.map((l) => `"${l.title}" (${l.rating}/10)`).join(", ") || "None"}`,
    `- 10/10 TITLES (${aggregates.perfectTens.length}): ${aggregates.perfectTens.map((t) => `"${t.title}" (${t.releaseYear || "N/A"})`).join(", ") || "None"}`,
    ``,
    `USER TASTE DNA:`,
    `- Narrative: "${tasteDna.summaryParagraph}"`,
    `- Strong Likes: ${tasteDna.strongLikes.join(", ") || "None confirmed yet"}`,
    `- Strong Dislikes: ${tasteDna.strongDislikes.join(", ") || "None logged"}`,
    `- Storytelling Styles: ${tasteDna.storytellingStyles.join(", ") || "General"}`,
    `- Preferred Eras: ${tasteDna.preferredEras.join(", ") || "Modern & classic"}`,
    `- Highest Rated Genre: ${tasteDna.highestRatedGenre ? `${tasteDna.highestRatedGenre.genre} (${tasteDna.highestRatedGenre.avgRating}/10 across ${tasteDna.highestRatedGenre.count})` : "N/A"}`,
    `- Lowest Rated Genre: ${tasteDna.lowestRatedGenre ? `${tasteDna.lowestRatedGenre.genre} (${tasteDna.lowestRatedGenre.avgRating}/10 across ${tasteDna.lowestRatedGenre.count})` : "N/A"}`,
    `- Genre Analytics: ${genreAnalytics.join(" | ") || "None"}`,
    ``,
    `ACTIVE RECOMMENDATIONS (${recommendations.length}):`,
    recommendations.length > 0
      ? JSON.stringify(
          recommendations.slice(0, 20).map((r) => ({
            tmdb_id: r.tmdb_id,
            title: r.title,
            media_type: r.media_type,
            year: r.release_year,
            score: r.score,
            reasons: r.reasons,
          }))
        )
      : "[]",
    ``,
    `CURRENT LIVE SCREEN STATE (Supplementary only — NEVER restricts database access):`,
    ...buildScreenContextLines(screenContext),
    ``,
  ];

  const headerText = headerLines.join("\n");
  const fullManifest = {
    watching,
    on_hold: onHold,
    pending_queue: pending,
    completed,
    dropped,
  };
  const fullJson = JSON.stringify(fullManifest);

  if (headerText.length + fullJson.length <= MAX_CONTEXT_CHARS) {
    return {
      contextText: `${headerText}COMPLETE AUTHENTICATED LIBRARY MANIFEST (JSON):\n${fullJson}`,
      aggregates,
      isPartialManifest: false,
      includedCount: userMovies.length,
    };
  }

  // If library exceeds MAX_CONTEXT_CHARS, include as many complete entries as fit cleanly
  // and explicitly mark as partial so the orchestrator/model uses read tools for remaining entries.
  const orderedAll = [...watching, ...onHold, ...pending, ...completed, ...dropped];
  const included: Record<string, unknown>[] = [];
  let runningLen = headerText.length + 256;
  for (const item of orderedAll) {
    const s = JSON.stringify(item);
    if (runningLen + s.length + 2 > MAX_CONTEXT_CHARS) break;
    included.push(item);
    runningLen += s.length + 1;
  }

  return {
    contextText:
      `${headerText}PARTIAL LIBRARY MANIFEST (${included.length} of ${userMovies.length} entries shown; ` +
      `use find_library_entry / get_library / get_watch_queue / get_library_statistics for the full ${userMovies.length}-entry dataset — NEVER infer absence from this partial list):\n` +
      JSON.stringify(included),
    aggregates,
    isPartialManifest: true,
    includedCount: included.length,
  };
}
