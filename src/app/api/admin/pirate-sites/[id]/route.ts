import { withLogger } from "@/lib/apiWrapper";
import type { NextRequest } from "next/server";
import { updatePirateSiteService, deletePirateSiteService, parsePirateSiteId } from "@/features/admin/adminService";
import { successResponse, handleApiError, errorResponse } from "@/lib/apiResponse";
import { getSession } from "@/lib/session";

export const PATCH = withLogger(async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const session = await getSession();
  if (!session || session.role !== "admin") return errorResponse("Forbidden", 403, "FORBIDDEN");

  try {
    const { id } = await params;
    const siteId = parsePirateSiteId(id);
    const body: unknown = await req.json().catch(() => null);
    const updatedSite = await updatePirateSiteService(siteId, body);
    return successResponse(updatedSite, "Pirate site updated");
  } catch (error) {
    return handleApiError(error);
  }
}, "admin-pirate-sites-id");

export const DELETE = withLogger(async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const session = await getSession();
  if (!session || session.role !== "admin") return errorResponse("Forbidden", 403, "FORBIDDEN");

  try {
    const { id } = await params;
    const siteId = parsePirateSiteId(id);
    await deletePirateSiteService(siteId);
    return successResponse(null, "Pirate site deleted");
  } catch (error) {
    return handleApiError(error);
  }
}, "admin-pirate-sites-id");
