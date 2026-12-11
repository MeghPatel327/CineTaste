import { baserowCreate, baserowGet, baserowGetAll, baserowUpdate, type FieldSchema } from "@/lib/baserow";
import { env } from "@/lib/env";

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: "user" | "admin";
  blocked: boolean;
  created_at: string;
  last_login: string | null;
}

export const userRowSchema: FieldSchema = {
  id: "number",
  blocked: "boolean",
};

export async function findUserByUsername(username: string): Promise<UserRow | null> {
  const results = await baserowGetAll<UserRow>(env.BASEROW_USERS_TABLE_ID, {
    filter__username__equal: username,
  }, userRowSchema);
  return results.find((u) => u.username === username) || null;
}

export async function createUser(data: Omit<UserRow, "id">): Promise<UserRow> {
  return baserowCreate<UserRow>(env.BASEROW_USERS_TABLE_ID, data, userRowSchema);
}

export async function updateUserLastLogin(id: number): Promise<UserRow> {
  return baserowUpdate<UserRow>(env.BASEROW_USERS_TABLE_ID, id, {
    last_login: new Date().toISOString(),
  }, userRowSchema);
}

export async function getUserById(id: number): Promise<UserRow | null> {
  return baserowGet<UserRow>(env.BASEROW_USERS_TABLE_ID, id, userRowSchema);
}

export async function updateUserPassword(id: number, password_hash: string): Promise<UserRow> {
  return baserowUpdate<UserRow>(env.BASEROW_USERS_TABLE_ID, id, {
    password_hash,
  }, userRowSchema);
}