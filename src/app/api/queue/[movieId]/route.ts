import { validateActionKey } from "@/lib/actionKey";
import { NextRequest } from "next/server";
import { successResponse, handleApiError, errorResponse } from "@/lib/apiResponse";
import { getSession } from "@/lib/session";
import { moveMovieUp, moveMovieDown } from "@/features/movies/queueService";
import { withLogger } from "@/lib/apiWrapper";

function getIdempotencyKey(req: NextRequest): string | undefined {
  return req.headers.get("Idempotency-Key") || req.headers.get("idempotency-key") || undefined;
}

export const POST = withLogger(async (
  req: NextRequest,
  { params }: { params: Promise<{ movieId: string }> }
) => {
  const session = await getSession();
  if (!session) return errorResponse("Unauthorized", 401, "UNAUTHORIZED");

  try {
    const { movieId } = await params;
    const movieIdNum = parseInt(movieId, 10);
    const { direction } = await req.json();
    const idempotencyKey = getIdempotencyKey(req);
    if (idempotencyKey !== undefined) validateActionKey(idempotencyKey, session.userId, "manual");

    if (direction === "up") {
      const result = await moveMovieUp(movieIdNum, session.userId, session.username, idempotencyKey);
      return successResponse(result.data, "Movie moved up");
    } else if (direction === "down") {
      const result = await moveMovieDown(movieIdNum, session.userId, session.username, idempotencyKey);
      return successResponse(result.data, "Movie moved down");
    } else {
      return errorResponse("Invalid direction", 400, "INVALID_DIRECTION");
    }
  } catch (error: unknown) {
    return handleApiError(error);
  }
}, "queue-move");

export const maxDuration = 60;
