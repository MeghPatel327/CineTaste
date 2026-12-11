import { validateActionKey } from "@/lib/actionKey";
import { NextRequest } from "next/server";
import { successResponse, handleApiError, errorResponse } from "@/lib/apiResponse";
import { getSession } from "@/lib/session";
import { withLogger } from "@/lib/apiWrapper";
import { getUserMoviesService, addMovieService } from "@/features/movies/movieService";

function getIdempotencyKey(req: NextRequest): string | undefined {
  return req.headers.get("Idempotency-Key") || req.headers.get("idempotency-key") || undefined;
}

export const GET = withLogger(async () => {
  const session = await getSession();
  if (!session) return errorResponse("Unauthorized", 401, "UNAUTHORIZED");

  try {
    const movies = await getUserMoviesService(session.username);
    return successResponse(movies);
  } catch (error: unknown) {
    return handleApiError(error);
  }
}, "movies-list");

export const POST = withLogger(async (req: NextRequest) => {
  const session = await getSession();
  if (!session) return errorResponse("Unauthorized", 401, "UNAUTHORIZED");

  try {
    const body = await req.json();
    const idempotencyKey = getIdempotencyKey(req);
    if (idempotencyKey !== undefined) validateActionKey(idempotencyKey, session.userId, "manual");
    const result = await addMovieService(session.userId, session.username, body, idempotencyKey);
    return successResponse(result.data, "Movie added successfully");
  } catch (error: unknown) {
    return handleApiError(error);
  }
}, "movies-add");

export const maxDuration = 60;
