import assert from "node:assert/strict";

export const fixtureTable = "91";
export const fixtureToken = "pirate-sites-fixture-token";
export const initialIds = [12, 31, 7, 26];

export function pirateSitesFixture() {
  let nextId = 99;
  let successfulMoves = 0;
  let rejectAfterMoves = Infinity;
  let rejectNextUpdate = false;
  const calls = [];
  const rows = [
    { id: 12, name: "Cedar", search_url: "https://watch.test/cedar/{q}", enabled: true },
    { id: 31, name: "Elm", search_url: "https://watch.test/elm", enabled: false },
    { id: 7, name: "Juniper", search_url: "https://watch.test/juniper?q={query}", enabled: true },
    { id: 26, name: "Maple", search_url: "https://watch.test/maple", enabled: true },
  ];

  function request(url, method, body, token) {
    assert.equal(token, "Token " + fixtureToken);
    const [table, idValue, action] = url.pathname.split("/").filter(Boolean).slice(4);
    if (table !== fixtureTable) return Response.json({ results: [], next: null });
    const rowId = Number(idValue);
    const index = rows.findIndex(({ id }) => id === rowId);
    const snapshot = (row) => ({ ...row, order: (rows.indexOf(row) + 1).toFixed(4) });
    calls.push({ method, rowId, action, body });

    if (method === "GET") return Response.json({ results: rows.map(snapshot), next: null });
    if (method === "POST") {
      const row = { ...body, id: nextId++ };
      rows.push(row);
      return Response.json(snapshot(row));
    }
    if (index < 0) return Response.json({ error: "ERROR_ROW_DOES_NOT_EXIST" }, { status: 404 });
    if (method === "PATCH" && action === "move") {
      if (successfulMoves >= rejectAfterMoves) return Response.json({ error: "FIXTURE_FAILURE" }, { status: 503 });
      const before = url.searchParams.get("before_id");
      const [row] = rows.splice(index, 1);
      const destination = before === null ? rows.length : rows.findIndex(({ id }) => id === Number(before));
      assert.ok(destination >= 0);
      rows.splice(destination, 0, row);
      successfulMoves++;
      return Response.json(snapshot(row));
    }
    if (method === "PATCH") {
      if (rejectNextUpdate) {
        rejectNextUpdate = false;
        return Response.json({ error: "FIXTURE_FAILURE" }, { status: 503 });
      }
      rows[index] = { ...rows[index], ...body, id: rowId };
      return Response.json(snapshot(rows[index]));
    }
    if (method === "DELETE") {
      rows.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
  }

  return {
    request, calls,
    ids: () => rows.map(({ id }) => id),
    enableMoveFailureAfter: (count) => { rejectAfterMoves = successfulMoves + count; },
    failNextUpdate: () => { rejectNextUpdate = true; },
  };
}
