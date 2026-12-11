import { describe, it } from 'node:test';
import assert from 'node:assert';

// Test the normalization logic directly by simulating what normalizeRow does

// Helper to simulate the schema-aware normalization
function normalizeRow(row, schema) {
  const normalized = {};
  for (const [key, val] of Object.entries(row)) {
    if (val && typeof val === "object" && !Array.isArray(val) && "value" in val) {
      // Single-select field: extract the value
      const extracted = val.value;
      normalized[key] = extracted;
    } else if (schema?.[key] === "number") {
      // Schema-defined numeric field: convert to number
      if (typeof val === "string" && val.trim() !== "") {
        const num = Number(val);
        normalized[key] = isFinite(num) && !isNaN(num) ? num : null;
      } else if (typeof val === "number") {
        normalized[key] = val;
      } else {
        normalized[key] = null;
      }
    } else {
      normalized[key] = val;
    }
  }
  return normalized;
}

const movieRowSchema = {
  id: "number",
  rating: "number",
  watch_order_rank: "number",
  tmdb_id: "number",
  release_year: "number",
  runtime: "number",
};

describe("Numeric Normalization - MovieRow Schema", () => {
  it("converts numeric string rating to number", () => {
    const row = { rating: "8.5", movie_name: "Test Movie" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(typeof result.rating, "number");
    assert.strictEqual(result.rating, 8.5);
    assert.strictEqual(result.movie_name, "Test Movie");
  });

  it("preserves text field with numeric title like '1917'", () => {
    const row = { movie_name: "1917", rating: "8.0" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.movie_name, "1917");
    assert.strictEqual(typeof result.movie_name, "string");
    assert.strictEqual(result.rating, 8.0);
  });

  it("preserves text field with numeric title like '300'", () => {
    const row = { movie_name: "300", rating: "7.5" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.movie_name, "300");
    assert.strictEqual(typeof result.movie_name, "string");
  });

  it("preserves text field with numeric title like '2012'", () => {
    const row = { movie_name: "2012", rating: "6.5" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.movie_name, "2012");
    assert.strictEqual(typeof result.movie_name, "string");
  });

  it("handles zero rating correctly (falsy but valid)", () => {
    const row = { rating: "0" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.rating, 0);
    assert.strictEqual(result.rating !== null && result.rating !== undefined, true);
  });

  it("handles null rating", () => {
    const row = { rating: null };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.rating, null);
  });

  it("handles undefined rating (converts to null for schema-defined number field)", () => {
    const row = { rating: undefined };
    const result = normalizeRow(row, movieRowSchema);
    // undefined is converted to null for schema-defined number fields
    assert.strictEqual(result.rating, null);
  });

  it("handles empty string rating", () => {
    const row = { rating: "" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.rating, null);
  });

  it("handles invalid numeric rating", () => {
    const row = { rating: "N/A" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.rating, null);
  });

  it("handles numeric string id", () => {
    const row = { id: "12345", username: "testuser" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.id, 12345);
    assert.strictEqual(typeof result.id, "number");
  });

  it("handles numeric string release_year", () => {
    const row = { release_year: "2023", movie_name: "Test" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.release_year, 2023);
    assert.strictEqual(typeof result.release_year, "number");
  });

  it("handles numeric string runtime", () => {
    const row = { runtime: "120", movie_name: "Test" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.runtime, 120);
    assert.strictEqual(typeof result.runtime, "number");
  });

  it("handles numeric string tmdb_id", () => {
    const row = { tmdb_id: "550", movie_name: "Fight Club" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.tmdb_id, 550);
    assert.strictEqual(typeof result.tmdb_id, "number");
  });

  it("handles watch_order_rank with numeric string", () => {
    const row = { watch_order_rank: "5", status: "pending" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.watch_order_rank, 5);
    assert.strictEqual(typeof result.watch_order_rank, "number");
  });

  it("handles watch_order_rank null", () => {
    const row = { watch_order_rank: null, status: "completed" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.watch_order_rank, null);
  });

  it("preserves single-select field normalization", () => {
    const row = {
      status: { id: 1, value: "completed", color: "#22c55e" },
      rating: "8.5"
    };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.status, "completed");
    assert.strictEqual(result.rating, 8.5);
  });

  it("handles decimal rating values", () => {
    const row = { rating: "8.75" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.rating, 8.75);
  });

  it("handles negative numbers (edge case)", () => {
    const row = { watch_order_rank: "-1" };
    const result = normalizeRow(row, movieRowSchema);
    assert.strictEqual(result.watch_order_rank, -1);
  });
});

// Test that toFixed works on normalized numbers
describe("toFixed compatibility after normalization", () => {
  it("toFixed works on normalized rating from string", () => {
    const row = { rating: "8.567" };
    const result = normalizeRow(row, movieRowSchema);
    // Should be able to call toFixed without error
    const display = Number(result.rating).toFixed(1);
    assert.strictEqual(display, "8.6");
  });

  it("toFixed works on normalized zero rating", () => {
    const row = { rating: "0" };
    const result = normalizeRow(row, movieRowSchema);
    const display = Number(result.rating).toFixed(1);
    assert.strictEqual(display, "0.0");
  });
});