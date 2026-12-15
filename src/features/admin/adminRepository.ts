import { baserowGetAll, baserowCreate, baserowUpdate, baserowDelete, baserowMoveRow, type FieldSchema } from "@/lib/baserow";
import { env } from "@/lib/env";
import { type UserRow, userRowSchema } from "@/features/auth/userRepository";
import type { WatchSite } from "@/lib/watchLinks";

const pirateSiteRowSchema: FieldSchema = {
  id: "number",
  enabled: "boolean",
};

// User Admin Operations
export async function getAllUsers(): Promise<UserRow[]> {
  const results = await baserowGetAll<UserRow>(env.BASEROW_USERS_TABLE_ID, {}, userRowSchema);
  return results;
}

export async function updateUserAdmin(id: number, data: Partial<UserRow>): Promise<UserRow> {
  return baserowUpdate<UserRow>(env.BASEROW_USERS_TABLE_ID, id, data, userRowSchema);
}

// Pirate Site Operations
export async function getPirateSites(): Promise<WatchSite[]> {
  // With no field sort, Baserow returns rows in their persisted native order.
  const rows = await baserowGetAll<WatchSite>(env.BASEROW_PIRATES_TABLE_ID, {}, pirateSiteRowSchema);
  return rows.map(({ id, name, search_url, enabled }) => ({ id, name, search_url, enabled }));
}

export async function addPirateSite(data: Omit<WatchSite, "id">): Promise<WatchSite> {
  const { id, name, search_url, enabled } = await baserowCreate<WatchSite>(env.BASEROW_PIRATES_TABLE_ID, data, pirateSiteRowSchema);
  return { id, name, search_url, enabled };
}

export async function updatePirateSite(id: number, data: Partial<Omit<WatchSite, "id">>): Promise<WatchSite> {
  const { name, search_url, enabled } = await baserowUpdate<WatchSite>(env.BASEROW_PIRATES_TABLE_ID, id, data, pirateSiteRowSchema);
  return { id, name, search_url, enabled };
}

export async function movePirateSite(id: number, beforeId?: number): Promise<void> {
  return baserowMoveRow(env.BASEROW_PIRATES_TABLE_ID, id, beforeId);
}

export async function deletePirateSite(id: number): Promise<void> {
  return baserowDelete(env.BASEROW_PIRATES_TABLE_ID, id);
}
