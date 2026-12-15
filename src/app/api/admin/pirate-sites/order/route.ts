import type { NextRequest } from "next/server";
import { reorderPirateSitesService } from "@/features/admin/adminService";
import { errorResponse, handleApiError, successResponse } from "@/lib/apiResponse";
import { withLogger } from "@/lib/apiWrapper";
import { getSession } from "@/lib/session";

export const PATCH = withLogger(async (req: NextRequest) => {
  const session = await getSession();
  if (!session || session.role !== "admin") return errorResponse("Forbidden", 403, "FORBIDDEN");

  try {
    const body: unknown = await req.json().catch(() => null);
    return successResponse(await reorderPirateSitesService(body), "Source order saved");
  } catch (error) {
    return handleApiError(error);
  }
}, "admin-pirate-sites-order");
