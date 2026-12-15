import { withLogger } from "@/lib/apiWrapper";
import { successResponse, handleApiError, errorResponse } from "@/lib/apiResponse";
import { getSession } from "@/lib/session";
import { getPirateSitesService } from "@/features/admin/adminService";

export const GET = withLogger(async () => {
  try {
    const session = await getSession();
    if (!session) {
      return errorResponse("Unauthorized", 401, "UNAUTHORIZED");
    }

    const sites = await getPirateSitesService();
    return successResponse(sites.filter(s => s.enabled));
  } catch (error) {
    return handleApiError(error);
  }
}, "pirate-sites");
