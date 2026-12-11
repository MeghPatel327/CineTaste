import { baserowGetAll, baserowCreate, baserowUpdate, baserowDelete, type FieldSchema } from "@/lib/baserow";
import { env } from "@/lib/env";
import { UserRow, userRowSchema } from "@/features/auth/userRepository";

export interface PirateSiteRow {
  id: number;
  name: string;
  search_url: string;
  enabled: boolean;
}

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
export async function getPirateSites(): Promise<PirateSiteRow[]> {
  const results = await baserowGetAll<PirateSiteRow>(env.BASEROW_PIRATES_TABLE_ID, {}, pirateSiteRowSchema);
  return results;
}

export async function addPirateSite(data: Omit<PirateSiteRow, "id">): Promise<PirateSiteRow> {
  return baserowCreate<PirateSiteRow>(env.BASEROW_PIRATES_TABLE_ID, data, pirateSiteRowSchema);
}

export async function updatePirateSite(id: number, data: Partial<PirateSiteRow>): Promise<PirateSiteRow> {
  return baserowUpdate<PirateSiteRow>(env.BASEROW_PIRATES_TABLE_ID, id, data, pirateSiteRowSchema);
}

export async function deletePirateSite(id: number): Promise<void> {
  return baserowDelete(env.BASEROW_PIRATES_TABLE_ID, id);
}
