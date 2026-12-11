import { withLogger } from "@/lib/apiWrapper";
import { NextRequest, NextResponse } from "next/server";
import { generateProfileAsync } from "@/features/recommendations/profileGenerator";
import {
  invalidateRecommendations,
  getRecommendations,
} from "@/features/recommendations/recommendationService";
import { after } from "next/server";
import { logger } from "@/lib/logger";

import { getSession } from "@/lib/session";
import { errorResponse } from "@/lib/apiResponse";

export const POST = withLogger(async (req: NextRequest) => {
  const session = await getSession();
  if (!session) return errorResponse("Unauthorized", 401, "UNAUTHORIZED");

  try {
    const body = await req.json().catch(() => ({}));
    const requestedUsername = typeof body?.username === "string" ? body.username : session.username;
    if (requestedUsername !== session.username && session.role !== "admin") {
      return errorResponse("Forbidden", 403, "FORBIDDEN");
    }
    const username = requestedUsername;

    after(async () => {
      try {
        await generateProfileAsync(username);
        await invalidateRecommendations(username);
        // Pre-warm the fresh recommendation set in background
        await getRecommendations(username, { forceRefresh: true });
      } catch (err) {
        logger.error({
          module: "recommendations",
          action: "REBUILD_PROFILE_AND_RECOMMENDATIONS",
          status: "FAILED",
          error: err,
        });
      }
    });

    return NextResponse.json({
      success: true,
      message: "Profile and recommendation rebuild queued",
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}, "recommendations-rebuild");
