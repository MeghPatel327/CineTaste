import { z } from "zod";
import { getUserMovies, addMovie, updateMovie, deleteMovie, getMovieById } from "./movieRepository";
import { ApiError } from "@/lib/ApiError";
import { getNextWatchOrderRank, handleStatusChange } from "./queueService";
import { generateProfileAsync } from "@/features/recommendations/profileGenerator";
import { after } from "next/server";
import { logger } from "@/lib/logger";
import {
  getTMDBDetails,
  getTMDBPosterUrl,
  extractTopCast,
  extractDirector,
  extractWriters,
  extractProductionCompanies,
  extractProductionCountries,
  type TMDBDetail,
} from "./tmdbService";
import { getFilmIndustry } from "@/lib/utils";
import { withIdempotency } from "@/lib/idempotency";

interface TMDBVideoResult {
  type: string;
  site: string;
  key: string;
}

interface TMDBSimilarResult {
  id: number;
  title?: string;
  name?: string;
  poster_path: string | null;
  release_date?: string;
  first_air_date?: string;
}

interface TMDBProductionCompany {
  name: string;
  origin_country?: string;
}

interface TMDBProductionCountry {
  name: string;
  iso_3166_1?: string;
}

interface TMDBVideoData {
  results: TMDBVideoResult[];
}

interface TMDBSimilarData {
  results: TMDBSimilarResult[];
}

interface TMDBCredits {
  cast: Array<{
    id: number;
    name: string;
    character: string;
    profile_path: string | null;
  }>;
  crew: Array<{
    job: string;
    department: string;
    name: string;
  }>;
}

interface TMDBKeywords {
  keywords?: Array<{ name: string }>;
  results?: Array<{ name: string }>;
}

interface TMDBDetailWithExtras extends TMDBDetail {
  videos?: TMDBVideoData;
  similar?: TMDBSimilarData;
  credits?: TMDBCredits;
  keywords?: TMDBKeywords;
  production_companies?: TMDBProductionCompany[];
  production_countries?: TMDBProductionCountry[];
  origin_country?: string[];
}

const addMovieSchema = z.object({
  movie_name: z.string().min(1),
  type: z.enum(["movie", "series"]),
  status: z.enum(["completed", "pending", "dropped", "watching", "on_hold"]),
  rating: z.number().min(0).max(10),
  personal_review: z.string().optional(),
  watch_order_rank: z.number().int().optional(), // No longer required
  watch_link: z.string().nullable().optional(),
  tmdb_id: z.number(),
  genres: z.string(),
  release_year: z.number(),
  runtime: z.number(),
  language: z.string(),
  poster_url: z.string(),
  overview: z.string(),
});

const updateMovieSchema = z.object({
  status: z.enum(["completed", "pending", "dropped", "watching", "on_hold"]).optional(),
  rating: z.coerce.number().min(0).max(10).optional(),
  personal_review: z.string().optional(),
  watch_order_rank: z.coerce.number().int().optional(),
  watch_link: z.string().nullable().optional(),
});

export async function getUserMoviesService(username: string) {
  return await getUserMovies(username);
}

function scheduleProfileRefresh(username: string) {
  const run = () => {
    generateProfileAsync(username).catch((err) =>
      logger.error({ module: "movieService", action: "GENERATE_PROFILE", status: "FAILED", error: err })
    );
  };
  try {
    after(run);
  } catch {
    // Outside Next.js request scope (e.g. tests/scripts)
    run();
  }
}

type AddMovieInput = z.infer<typeof addMovieSchema>;

/**
 * Core add movie logic (without idempotency)
 */
async function addMovieCore(userId: number, username: string, body: AddMovieInput) {
  const result = addMovieSchema.safeParse(body);
  if (!result.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Validation error");
  }

  const movies = await getUserMovies(username);
  const exists = movies.some(
    (m) =>
      m.movie_name.toLowerCase() === result.data.movie_name.toLowerCase() ||
      (result.data.tmdb_id > 0 && Number(m.tmdb_id) === result.data.tmdb_id && m.type === result.data.type)
  );

  if (exists) {
    throw new ApiError(409, "DUPLICATE_MOVIE", "Movie already exists in your library");
  }

  // Determine watch_order_rank based on status
  let watchOrderRank: number | null = null;
  if (result.data.status === "pending") {
    // Auto-assign next watch order position
    watchOrderRank = await getNextWatchOrderRank(username);
  }
  // For completed or dropped, watch_order_rank remains null

  const finalMovie = await addMovie({
    ...result.data,
    personal_review: result.data.personal_review ?? "",
    watch_order_rank: watchOrderRank,
    watch_link: result.data.watch_link || null,
    username,
  });

  logger.info({ module: "movieService", action: "ADD_MOVIE", status: "SUCCESS", message: `Added movie ${result.data.movie_name}` });

  scheduleProfileRefresh(username);
  return finalMovie;
}

/**
 * Add movie with idempotency support
 */
export async function addMovieService(
  userId: number,
  username: string,
  body: AddMovieInput,
  idempotencyKey?: string
) {
  return withIdempotency(
    userId,
    "add_movie",
    idempotencyKey,
    body,
    () => addMovieCore(userId, username, body)
  );
}

type UpdateMovieInput = z.infer<typeof updateMovieSchema>;

/**
 * Core update movie logic (without idempotency)
 */
async function updateMovieCore(id: number, userId: number, username: string, body: UpdateMovieInput) {
  const movie = await getMovieById(id);
  if (!movie) {
    throw new ApiError(404, "NOT_FOUND", "Not found");
  }
  if (movie.username !== username) {
    throw new ApiError(403, "FORBIDDEN", "Forbidden");
  }

  const result = updateMovieSchema.safeParse(body);
  if (!result.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Validation error");
  }

  // Apply the data change FIRST so the movie's new status is committed to the
  // database before any queue-renumbering logic runs.  Previously the order was
  // reversed: handleStatusChange → renumberQueue would still see this movie as
  // "pending" (old status) and assign it rank 1, then updateMovie would stamp
  // status = "completed" but leave watch_order_rank = 1 in the row.
  const updatedMovie = await updateMovie(id, result.data);

  // Now handle queue changes — the DB already reflects the new status so
  // getPendingQueue / renumberQueue will see the correct picture.
  if (result.data.status && result.data.status !== movie.status) {
    await handleStatusChange(id, username, movie.status, result.data.status);
  }

  logger.info({ module: "movieService", action: "UPDATE_MOVIE", status: "SUCCESS", message: `Updated movie ID ${id}` });

  scheduleProfileRefresh(username);
  return updatedMovie;
}

/**
 * Update movie with idempotency support
 */
export async function updateMovieService(
  id: number,
  userId: number,
  username: string,
  body: UpdateMovieInput,
  idempotencyKey?: string
) {
  return withIdempotency(
    userId,
    "update_movie",
    idempotencyKey,
    { id, ...body },
    () => updateMovieCore(id, userId, username, body)
  );
}

/**
 * Core delete movie logic (without idempotency)
 */
async function deleteMovieCore(id: number, userId: number, username: string) {
  const movie = await getMovieById(id);
  if (!movie) {
    throw new ApiError(404, "NOT_FOUND", "Not found");
  }
  if (movie.username !== username) {
    throw new ApiError(403, "FORBIDDEN", "Forbidden");
  }

  // If the movie was pending, repair the queue after deletion:
  // shift all higher-ranked pending movies down by one to close the gap.
  if (movie.status === "pending" && movie.watch_order_rank) {
    const deletedRank = movie.watch_order_rank;
    await deleteMovie(id);
    // Now shift all remaining pending movies that were ranked below the deleted one
    const remaining = await getUserMovies(username);
    const below = remaining.filter(
      (m) => m.status === "pending" && (m.watch_order_rank ?? 0) > deletedRank
    );
    await Promise.all(
      below.map((m) =>
        updateMovie(m.id, { watch_order_rank: (m.watch_order_rank ?? 0) - 1 })
      )
    );
  } else {
    await deleteMovie(id);
  }

  logger.info({ module: "movieService", action: "DELETE_MOVIE", status: "SUCCESS", message: `Deleted movie ID ${id}` });

  scheduleProfileRefresh(username);
}

/**
 * Delete movie with idempotency support
 */
export async function deleteMovieService(
  id: number,
  userId: number,
  username: string,
  idempotencyKey?: string
) {
  return withIdempotency(
    userId,
    "delete_movie",
    idempotencyKey,
    { id },
    () => deleteMovieCore(id, userId, username)
  );
}



/**
 * Get full TMDB movie details with library context (in-library flag, library data,
 * similar movies filtering out library titles).
 * This moves complex business logic out of the API route into the service layer.
 */
export async function getMovieDetailsWithLibraryContext(
  tmdbId: number,
  type: "movie" | "tv",
  username: string
) {
  const tmdbData = await getTMDBDetails(tmdbId, type) as TMDBDetailWithExtras | null;
  if (!tmdbData) {
    throw new ApiError(404, "NOT_FOUND", "Not found");
  }

  const userMovies = await getUserMovies(username);
  const libraryMovie = userMovies.find((m) => Number(m.tmdb_id) === tmdbId);
  const libraryIds = new Set(userMovies.map((m) => Number(m.tmdb_id)));
  const libraryTitles = new Set(userMovies.map((m) => m.movie_name.toLowerCase().trim()));
  const libraryNorm = new Set(
    userMovies.map((m) => m.movie_name.toLowerCase().replace(/[^a-z0-9]/g, ""))
  );

  const trailer = tmdbData.videos?.results?.find(
    (v: TMDBVideoResult) => v.type === "Trailer" && v.site === "YouTube"
  );

  const similarMovies =
    tmdbData.similar?.results
      ?.filter((s: TMDBSimilarResult) => {
        if (!s?.id || libraryIds.has(Number(s.id))) return false;
        const title = (s.title || s.name || "").toLowerCase().trim();
        if (libraryTitles.has(title)) return false;
        const norm = title.replace(/[^a-z0-9]/g, "");
        if (norm && libraryNorm.has(norm)) return false;
        return true;
      })
      ?.slice(0, 10).map((s: TMDBSimilarResult) => ({
        tmdb_id: s.id,
        title: s.title || s.name,
        poster_url: getTMDBPosterUrl(s.poster_path),
        release_year:
          s.release_date
            ? parseInt(s.release_date.split("-")[0], 10)
            : s.first_air_date
            ? parseInt(s.first_air_date.split("-")[0], 10)
            : 0,
      })) || [];

  return {
    tmdb_id: tmdbData.id,
    title: tmdbData.title || tmdbData.name,
    original_title: tmdbData.original_title || tmdbData.original_name,
    overview: tmdbData.overview,
    poster_url: getTMDBPosterUrl(tmdbData.poster_path),
    backdrop_url: tmdbData.backdrop_path
      ? `https://image.tmdb.org/t/p/w1280${tmdbData.backdrop_path}`
      : null,
    genres: tmdbData.genres.map((g) => g.name).join(", "),
    release_year:
      tmdbData.release_date
        ? parseInt(tmdbData.release_date.split("-")[0], 10)
        : tmdbData.first_air_date
        ? parseInt(tmdbData.first_air_date.split("-")[0], 10)
        : 0,
    runtime:
      tmdbData.runtime ||
      (tmdbData.episode_run_time && tmdbData.episode_run_time[0]) ||
      0,
    original_language: tmdbData.original_language,
    film_industry: getFilmIndustry(tmdbData),
    tagline: tmdbData.tagline,
    vote_average: tmdbData.vote_average
      ? parseFloat(tmdbData.vote_average.toFixed(1))
      : 0,
    vote_count: tmdbData.vote_count || 0,
    cast: (extractTopCast(tmdbData.credits, 15) as TMDBCredits['cast']).map((c) => ({
      id: c.id,
      name: c.name,
      character: c.character,
      profile_url: getTMDBPosterUrl(c.profile_path, "w185"),
    })),
    director: extractDirector(tmdbData.credits)?.name || null,
    writers: (extractWriters(tmdbData.credits) as TMDBCredits['crew']).map((w) => w.name),
    production_companies: extractProductionCompanies(tmdbData).map(
      (p) => p.name
    ),
    production_countries: extractProductionCountries(tmdbData).map(
      (p) => p.name
    ),
    trailer_key: trailer ? trailer.key : null,
    similar_movies: similarMovies,
    type: type === "tv" ? "series" : "movie",
    inLibrary: !!libraryMovie,
    libraryData: libraryMovie || null,
  };
}
