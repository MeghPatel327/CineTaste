import { z } from "zod";
import bcrypt from "bcryptjs";
import { isIP } from "node:net";
import { getAllUsers, updateUserAdmin, getPirateSites, addPirateSite, updatePirateSite, deletePirateSite, movePirateSite } from "./adminRepository";
import { updateUserPassword } from "../auth/userRepository";
import { ApiError } from "@/lib/ApiError";
import { BaserowError } from "@/lib/baserow";
import { logger } from "@/lib/logger";
import { formatStreamingSearchUrl, safeWatchUrl } from "@/lib/watchLinks";

const updateUserSchema = z.object({
  role: z.enum(["user", "admin"]).optional(),
  blocked: z.boolean().optional(),
});

function isSearchTemplate(value: string) {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || /[{}@]/.test(authority) || /\s|\\/.test(value)) return false;

  const expanded = formatStreamingSearchUrl(value, "Movie title");
  const safe = safeWatchUrl(expanded);
  if (!safe || /[{}]/.test(expanded)) return false;

  const host = new URL(safe).hostname.replace(/\.$/, "");
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host) &&
    !isIP(host) && !/(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/.test(host);
}

const addSiteSchema = z.strictObject({
  name: z.string().trim().min(1, "Enter a source name.").max(200, "Source names can have up to 200 characters."),
  search_url: z.string().trim().max(4096, "Search URLs can have up to 4,096 characters.").refine(
    isSearchTemplate,
    "Enter an HTTP or HTTPS URL on a public hostname. Use {q} or {query} outside the hostname.",
  ),
  enabled: z.boolean("Enabled must be true or false."),
});

const updateSiteSchema = addSiteSchema.partial().refine((site) => Object.keys(site).length > 0, "Provide at least one field to update.");
const siteIdSchema = z.number().int().positive();
const siteOrderSchema = z.strictObject({
  currentIds: z.array(siteIdSchema).min(1),
  orderedIds: z.array(siteIdSchema).min(1),
});

export function parsePirateSiteId(value: string) {
  const parsed = siteIdSchema.safeParse(Number(value));
  if (!/^\d+$/.test(value) || !parsed.success) throw new ApiError(400, "VALIDATION_ERROR", "Invalid source ID.");
  return parsed.data;
}

function parseSiteInput<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ApiError(400, "VALIDATION_ERROR", result.error.issues[0]?.message ?? "Invalid source details.");
  }
  return result.data;
}

export async function getAllUsersService() {
  const users = await getAllUsers();
  return users.map(u => ({
    id: u.id,
    username: u.username,
    role: u.role,
    blocked: u.blocked,
    created_at: u.created_at,
    last_login: u.last_login,
  }));
}

export async function updateUserService(id: number, body: unknown) {
  const result = updateUserSchema.safeParse(body);
  if (!result.success) throw new ApiError(400, "VALIDATION_ERROR", "Validation error");
  const updatedUser = await updateUserAdmin(id, result.data);
  return { id: updatedUser.id, username: updatedUser.username, role: updatedUser.role, blocked: updatedUser.blocked };
}

export async function resetUserPasswordService(id: number, newPassword: string) {
  if (!newPassword || newPassword.length < 6) {
    throw new ApiError(400, "VALIDATION_ERROR", "Password must be at least 6 characters");
  }
  const hash = await bcrypt.hash(newPassword, 10);
  await updateUserPassword(id, hash);
}

export async function getPirateSitesService() {
  return await getPirateSites();
}

export async function addPirateSiteService(body: unknown) {
  const data = parseSiteInput(addSiteSchema, body);
  return await addPirateSite(data);
}

export { formatStreamingSearchUrl } from "@/lib/watchLinks";

export async function updatePirateSiteService(id: number, body: unknown) {
  const data = parseSiteInput(updateSiteSchema, body);
  try {
    return await updatePirateSite(id, data);
  } catch (error) {
    if (error instanceof BaserowError && error.status === 404) {
      throw new ApiError(404, "SOURCE_NOT_FOUND", "This source no longer exists.");
    }
    logger.error({ module: "admin", action: "UPDATE_PIRATE_SITE", status: "FAILED", error });
    throw new ApiError(502, "SOURCE_SAVE_FAILED", "Baserow could not save this source. Please try again.");
  }
}

export async function deletePirateSiteService(id: number) {
  await deletePirateSite(id);
}

function sameOrder(first: number[], second: number[]) {
  return first.length === second.length && first.every((id, index) => id === second[index]);
}

let reorderInProgress = false;

export async function reorderPirateSitesService(body: unknown) {
  const { currentIds, orderedIds } = parseSiteInput(siteOrderSchema, body);
  const expected = new Set(currentIds);
  if (expected.size !== currentIds.length || orderedIds.length !== currentIds.length ||
      new Set(orderedIds).size !== expected.size || orderedIds.some((id) => !expected.has(id))) {
    throw new ApiError(400, "INVALID_ORDER", "Include each source ID exactly once in both lists.");
  }
  if (reorderInProgress) throw new ApiError(409, "ORDER_BUSY", "Another reorder is in progress. Please try again.");

  reorderInProgress = true;
  try {
    const sites = await getPirateSites();
    const workingOrder = sites.map(({ id }) => id);
    if (!sameOrder(workingOrder, currentIds)) {
      throw new ApiError(409, "ORDER_CHANGED", "The saved order changed in another request.");
    }
    const disabled = new Set(sites.filter((site) => !site.enabled).map(({ id }) => id));
    if (currentIds.some((id, index) => disabled.has(id) && orderedIds[index] !== id)) {
      throw new ApiError(400, "INVALID_ORDER", "Disabled sources must stay in their saved positions.");
    }
    if (sameOrder(workingOrder, orderedIds)) return sites;

    try {
      // Place enabled rows before their desired successor, working backward. Disabled rows act as anchors.
      for (let index = orderedIds.length - 1; index >= 0; index--) {
        const id = orderedIds[index];
        const before = orderedIds[index + 1];
        const currentIndex = workingOrder.indexOf(id);
        if (disabled.has(id) || workingOrder[currentIndex + 1] === before) continue;
        await movePirateSite(id, before);
        workingOrder.splice(currentIndex, 1);
        workingOrder.splice(before === undefined ? workingOrder.length : workingOrder.indexOf(before), 0, id);
      }
      const saved = await getPirateSites();
      if (sameOrder(saved.map(({ id }) => id), orderedIds)) return saved;
    } catch (error) {
      logger.error({ module: "admin", action: "REORDER_PIRATE_SITES", status: "FAILED", error });
    }
    throw new ApiError(502, "ORDER_SAVE_FAILED", "The full order could not be saved. Some moves may have been applied.");
  } finally {
    reorderInProgress = false;
  }
}
