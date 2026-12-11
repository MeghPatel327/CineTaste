import { validateActionKey } from "@/lib/actionKey";
import { withLogger } from "@/lib/apiWrapper";
import { NextRequest } from "next/server";
import { successResponse, handleApiError, errorResponse } from "@/lib/apiResponse";
import { getSession } from "@/lib/session";
import { updateMovieService, deleteMovieService } from "@/features/movies/movieService";

function getIdempotencyKey(req: NextRequest): string | undefined {
  return req.headers.get("Idempotency-Key") || req.headers.get("idempotency-key") || undefined;
}

export const PATCH = withLogger(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const session = await getSession();
  if (!session) return errorResponse("Unauthorized", 401, "UNAUTHORIZED");

  try {
    const { id } = await params;
    const movieId = parseInt(id, 10);
    const body = await req.json();
    const idempotencyKey = getIdempotencyKey(req);
    if (idempotencyKey !== undefined) validateActionKey(idempotencyKey, session.userId, "manual");
    const result = await updateMovieService(movieId, session.userId, session.username, body, idempotencyKey);
    return successResponse(result.data, "Movie updated successfully");
  } catch (error: unknown) {
    return handleApiError(error);
  }
}, "movies-id");

export const DELETE = withLogger(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const session = await getSession();
  if (!session) return errorResponse("Unauthorized", 401, "UNAUTHORIZED");

  try {
    const { id } = await params;
    const movieId = parseInt(id, 10);
    const idempotencyKey = getIdempotencyKey(req);
    if (idempotencyKey !== undefined) validateActionKey(idempotencyKey, session.userId, "manual");
    const result = await deleteMovieService(movieId, session.userId, session.username, idempotencyKey);
    return successResponse(result.data, "Movie deleted successfully");
  } catch (error: unknown) {
    return handleApiError(error);
  }
}, "movies-id");

export const maxDuration = 60;
