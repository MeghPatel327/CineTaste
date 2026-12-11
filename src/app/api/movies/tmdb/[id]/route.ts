import { withLogger } from "@/lib/apiWrapper";
import { NextRequest } from "next/server";
import { successResponse, handleApiError, errorResponse } from "@/lib/apiResponse";
import { getSession } from "@/lib/session";
import { getMovieDetailsWithLibraryContext } from "@/features/movies/movieService";

export const GET = withLogger(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const session = await getSession();
  if (!session) return errorResponse("Unauthorized", 401, "UNAUTHORIZED");

  const params = await context.params;
  const tmdbId = parseInt(params.id, 10);
  if (isNaN(tmdbId)) return errorResponse("Invalid ID", 400, "BAD_REQUEST");

  const rawType = req.nextUrl.searchParams.get("type");
  const type = rawType === "series" || rawType === "tv" ? "tv" : "movie";

  try {
    const movieDetails = await getMovieDetailsWithLibraryContext(tmdbId, type, session.username);
    return successResponse(movieDetails);
  } catch (error: unknown) {
    return handleApiError(error);
  }
}, "movies-tmdb-id");
