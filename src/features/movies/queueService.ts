import { type MovieRow, getUserMovies, updateMovie } from "./movieRepository";
import { ApiError } from "@/lib/ApiError";
import { withIdempotency } from "@/lib/idempotency";

/**
 * Get all pending movies ordered by watch_order_rank
 */
export async function getPendingQueue(username: string): Promise<MovieRow[]> {
  const movies = await getUserMovies(username);
  return movies
    .filter((m) => m.status === "pending")
    .sort((a, b) => (a.watch_order_rank || 0) - (b.watch_order_rank || 0));
}

/**
 * Renumber a queue to ensure continuous sequence (1, 2, 3...)
 * This function ensures no gaps and all pending movies have unique ranks
 */
export async function renumberQueue(username: string): Promise<void> {
  const pending = await getPendingQueue(username);
  
  for (let i = 0; i < pending.length; i++) {
    const expectedRank = i + 1;
    if (pending[i].watch_order_rank !== expectedRank) {
      await updateMovie(pending[i].id, {
        watch_order_rank: expectedRank,
      });
    }
  }
}

/**
 * Core move movie up logic (without idempotency)
 */
async function moveMovieUpCore(movieId: number, userId: number, username: string): Promise<{ moved: MovieRow; swapped: MovieRow }> {
  const movies = await getUserMovies(username);
  const movie = movies.find((m) => m.id === movieId);

  if (!movie) {
    throw new ApiError(404, "NOT_FOUND", "Movie not found");
  }

  if (movie.status !== "pending") {
    throw new ApiError(400, "INVALID_STATUS", "Only pending movies can be moved");
  }

  const pending = movies
    .filter((m) => m.status === "pending")
    .sort((a, b) => (a.watch_order_rank || 0) - (b.watch_order_rank || 0));
  const currentIndex = pending.findIndex((m) => m.id === movieId);

  if (currentIndex <= 0) {
    throw new ApiError(400, "ALREADY_FIRST", "Movie is already at the top of the queue");
  }

  const previousMovie = pending[currentIndex - 1];
  const newMovedRank = currentIndex; // 1-based rank of previousIndex (currentIndex - 1 + 1)
  const newSwappedRank = currentIndex + 1;

  // Swap in-place and repair any duplicate/gapped ranks in the same pass
  const reordered = [...pending];
  reordered[currentIndex - 1] = movie;
  reordered[currentIndex] = previousMovie;

  await Promise.all(
    reordered.map((m, idx) => {
      const targetRank = idx + 1;
      if (m.watch_order_rank !== targetRank) {
        return updateMovie(m.id, { watch_order_rank: targetRank });
      }
      return Promise.resolve(m);
    })
  );

  return {
    moved: { ...movie, watch_order_rank: newMovedRank },
    swapped: { ...previousMovie, watch_order_rank: newSwappedRank },
  };
}

/**
 * Move a movie up in the queue with idempotency support
 */
export async function moveMovieUp(
  movieId: number,
  userId: number,
  username: string,
  idempotencyKey?: string
): Promise<{ data: { moved: MovieRow; swapped: MovieRow }; idempotent: boolean }> {
  return withIdempotency(
    userId,
    "move_movie_up",
    idempotencyKey,
    { movieId },
    () => moveMovieUpCore(movieId, userId, username)
  );
}

/**
 * Core move movie down logic (without idempotency)
 */
async function moveMovieDownCore(movieId: number, userId: number, username: string): Promise<{ moved: MovieRow; swapped: MovieRow }> {
  const movies = await getUserMovies(username);
  const movie = movies.find((m) => m.id === movieId);

  if (!movie) {
    throw new ApiError(404, "NOT_FOUND", "Movie not found");
  }

  if (movie.status !== "pending") {
    throw new ApiError(400, "INVALID_STATUS", "Only pending movies can be moved");
  }

  const pending = movies
    .filter((m) => m.status === "pending")
    .sort((a, b) => (a.watch_order_rank || 0) - (b.watch_order_rank || 0));
  const currentIndex = pending.findIndex((m) => m.id === movieId);

  if (currentIndex >= pending.length - 1) {
    throw new ApiError(400, "ALREADY_LAST", "Movie is already at the bottom of the queue");
  }

  const nextMovie = pending[currentIndex + 1];
  const newMovedRank = currentIndex + 2; // 1-based rank of currentIndex + 1
  const newSwappedRank = currentIndex + 1;

  const reordered = [...pending];
  reordered[currentIndex] = nextMovie;
  reordered[currentIndex + 1] = movie;

  await Promise.all(
    reordered.map((m, idx) => {
      const targetRank = idx + 1;
      if (m.watch_order_rank !== targetRank) {
        return updateMovie(m.id, { watch_order_rank: targetRank });
      }
      return Promise.resolve(m);
    })
  );

  return {
    moved: { ...movie, watch_order_rank: newMovedRank },
    swapped: { ...nextMovie, watch_order_rank: newSwappedRank },
  };
}

/**
 * Move a movie down in the queue with idempotency support
 */
export async function moveMovieDown(
  movieId: number,
  userId: number,
  username: string,
  idempotencyKey?: string
): Promise<{ data: { moved: MovieRow; swapped: MovieRow }; idempotent: boolean }> {
  return withIdempotency(
    userId,
    "move_movie_down",
    idempotencyKey,
    { movieId },
    () => moveMovieDownCore(movieId, userId, username)
  );
}

/**
 * Get the next watch order rank (max + 1) or 1 if queue is empty
 */
/**
 * Move a pending movie to an explicit 1-based queue position, keeping 1..N integrity.
 */
async function moveQueueItemToPositionCore(
  movieId: number,
  targetPosition: number,
  username: string
): Promise<{ moved: MovieRow; queue: MovieRow[] }> {
  const pending = await getPendingQueue(username);
  const currentIndex = pending.findIndex((m) => m.id === movieId);
  if (currentIndex === -1) {
    throw new ApiError(404, "NOT_FOUND", "Pending movie not found in queue");
  }

  const clampedIdx = Math.max(0, Math.min(pending.length - 1, Math.floor(targetPosition) - 1));
  const reordered = [...pending];
  const [item] = reordered.splice(currentIndex, 1);
  reordered.splice(clampedIdx, 0, item);

  const updatedQueue = await Promise.all(
    reordered.map(async (m, idx) => {
      const targetRank = idx + 1;
      if (m.watch_order_rank !== targetRank) {
        await updateMovie(m.id, { watch_order_rank: targetRank });
      }
      return { ...m, watch_order_rank: targetRank };
    })
  );

  return {
    moved: updatedQueue[clampedIdx],
    queue: updatedQueue,
  };
}

export async function moveQueueItemToPosition(
  movieId: number,
  targetPosition: number,
  userId: number,
  username: string,
  idempotencyKey?: string
): Promise<{ data: { moved: MovieRow; queue: MovieRow[] }; idempotent: boolean }> {
  return withIdempotency(
    userId,
    "move_queue_position",
    idempotencyKey,
    { movieId, targetPosition },
    () => moveQueueItemToPositionCore(movieId, targetPosition, username)
  );
}

/**
 * Reorder the pending queue according to an explicit ordered list of movie IDs.
 * Any pending movies not listed are appended at the end in their existing relative order.
 */
async function reorderQueueCore(
  orderedMovieIds: number[],
  username: string
): Promise<MovieRow[]> {
  const pending = await getPendingQueue(username);
  const byId = new Map(pending.map((m) => [m.id, m]));
  const seen = new Set<number>();
  const reordered: MovieRow[] = [];

  for (const id of orderedMovieIds) {
    const item = byId.get(id);
    if (!item) {
      throw new ApiError(400, "INVALID_QUEUE_ITEM", `Movie ${id} is not in your pending queue`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      reordered.push(item);
    }
  }
  for (const item of pending) {
    if (!seen.has(item.id)) {
      reordered.push(item);
    }
  }

  return Promise.all(
    reordered.map(async (m, idx) => {
      const targetRank = idx + 1;
      if (m.watch_order_rank !== targetRank) {
        await updateMovie(m.id, { watch_order_rank: targetRank });
      }
      return { ...m, watch_order_rank: targetRank };
    })
  );
}

export async function reorderQueue(
  orderedMovieIds: number[],
  userId: number,
  username: string,
  idempotencyKey?: string
): Promise<{ data: MovieRow[]; idempotent: boolean }> {
  return withIdempotency(
    userId,
    "reorder_queue",
    idempotencyKey,
    { orderedMovieIds },
    () => reorderQueueCore(orderedMovieIds, username)
  );
}

export async function getNextWatchOrderRank(username: string): Promise<number> {
  const pending = await getPendingQueue(username);
  if (pending.length === 0) return 1;
  const maxRank = Math.max(...pending.map((m) => m.watch_order_rank || 0));
  return maxRank + 1;
}

/**
 * Handle status change: update queue accordingly.
 *
 * IMPORTANT: by the time this function is called, the movie's new status
 * has already been committed to the DB (updateMovie was called first in
 * updateMovieService). This means getPendingQueue will NOT include the
 * transitioning movie, so renumbering is safe.
 *
 * - Pending → Completed/Dropped: clear rank on the removed movie, then
 *   shift all movies that were ranked below it down by one to close the gap.
 * - Completed/Dropped → Pending: append to end of queue.
 * - Other transitions: no queue changes.
 */
export async function handleStatusChange(
  movieId: number,
  username: string,
  oldStatus: string,
  newStatus: string
): Promise<void> {
  if (oldStatus === newStatus) return;

  // Pending → Non-pending (leaves queue)
  if (oldStatus === "pending" && newStatus !== "pending") {
    const movies = await getUserMovies(username);
    const movie = movies.find((m) => m.id === movieId);
    const removedRank = movie?.watch_order_rank ?? 0;

    // Clear the rank on the removed movie (status already updated in DB)
    if (removedRank) {
      await updateMovie(movieId, { watch_order_rank: null });
    }

    // Shift every pending movie ranked above the removed one down by 1
    const below = movies.filter(
      (m) => m.status === "pending" && (m.watch_order_rank ?? 0) > removedRank
    );
    await Promise.all(
      below.map((m) =>
        updateMovie(m.id, { watch_order_rank: (m.watch_order_rank ?? 0) - 1 })
      )
    );
    return;
  }

  // Non-pending → Pending: append to end of queue
  if (oldStatus !== "pending" && newStatus === "pending") {
    const nextRank = await getNextWatchOrderRank(username);
    await updateMovie(movieId, { watch_order_rank: nextRank });
  }
}

/**
 * Migrate existing data: ensure all pending movies have unique sequential ranks
 * Completed/Dropped movies should have NULL ranks
 * This should be called once when the feature is introduced
 */
export async function migrateQueueData(username: string): Promise<{ fixed: number }> {
  const movies = await getUserMovies(username);
  let fixed = 0;
  
  // First pass: set non-pending movies to NULL
  for (const movie of movies) {
    if (movie.status !== "pending" && movie.watch_order_rank) {
      await updateMovie(movie.id, { watch_order_rank: null });
      fixed++;
    }
  }
  
  // Second pass: renumber pending movies
  const pending = await getPendingQueue(username);
  for (let i = 0; i < pending.length; i++) {
    const expectedRank = i + 1;
    if ((pending[i].watch_order_rank || 0) !== expectedRank) {
      await updateMovie(pending[i].id, { watch_order_rank: expectedRank });
      fixed++;
    }
  }
  
  return { fixed };
}
