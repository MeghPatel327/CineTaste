import { baserowCreate, baserowDelete, baserowGet, baserowGetAll, baserowUpdate, type FieldSchema } from "@/lib/baserow";
import { env } from "@/lib/env";

export interface MovieRow {
  id: number;
  username: string;
  movie_name: string;
  type: "movie" | "series";
  status: "completed" | "pending" | "dropped" | "watching" | "on_hold";
  rating: number;
  personal_review: string;
  watch_order_rank: number | null;
  watch_link: string | null;
  tmdb_id: number;
  genres: string; // Stored as comma separated or JSON string
  release_year: number;
  runtime: number;
  language: string;
  poster_url: string;
  overview: string;
  created_at: string;
  updated_at: string;
}

// Schema for numeric fields in MovieRow - only actual numbers
const movieRowSchema: FieldSchema = {
  id: "number",
  rating: "number",
  watch_order_rank: "number",
  tmdb_id: "number",
  release_year: "number",
  runtime: "number",
};

export async function getUserMovies(username: string): Promise<MovieRow[]> {
  const results = await baserowGetAll<MovieRow>(env.BASEROW_MOVIES_TABLE_ID, {
    filter__username__equal: username,
  }, movieRowSchema);
  return results.filter((m) => m.username === username);
}

export async function addMovie(data: Omit<MovieRow, "id" | "created_at" | "updated_at">): Promise<MovieRow> {
  const now = new Date().toISOString();
  return baserowCreate<MovieRow>(env.BASEROW_MOVIES_TABLE_ID, {
    ...data,
    created_at: now,
    updated_at: now,
  }, movieRowSchema);
}

export async function updateMovie(id: number, data: Partial<Omit<MovieRow, "id" | "created_at" | "username">>): Promise<MovieRow> {
  const now = new Date().toISOString();
  return baserowUpdate<MovieRow>(env.BASEROW_MOVIES_TABLE_ID, id, {
    ...data,
    updated_at: now,
  }, movieRowSchema);
}

export async function deleteMovie(id: number): Promise<void> {
  return baserowDelete(env.BASEROW_MOVIES_TABLE_ID, id);
}

export async function getMovieById(id: number): Promise<MovieRow | null> {
  return baserowGet<MovieRow>(env.BASEROW_MOVIES_TABLE_ID, id, movieRowSchema);
}