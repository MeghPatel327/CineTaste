import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtureTable, fixtureToken, initialIds, pirateSitesFixture } from "./pirateSites.fixture.mjs";

process.env.BASEROW_API_URL = "https://baserow.test";
process.env.BASEROW_API_TOKEN = fixtureToken;
process.env.BASEROW_PIRATES_TABLE_ID = fixtureTable;

const {
  addPirateSiteService, deletePirateSiteService, getPirateSitesService, parsePirateSiteId,
  reorderPirateSitesService, updatePirateSiteService,
} = await import("../src/features/admin/adminService.ts");
const { getWatchLinks } = await import("../src/lib/watchLinks.ts");

function setup(t) {
  const baserow = pirateSitesFixture();
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://baserow.test");
    assert.equal(options.redirect, "error");
    return baserow.request(url, options.method, options.body ? JSON.parse(options.body) : null, options.headers.Authorization);
  });
  return baserow;
}

test("editing persists on the original row and preserves enabled state and order", async (t) => {
  const baserow = setup(t);
  const changes = { name: "Updated Cedar", search_url: "https://watch.test/find/{query}?other={q}" };
  assert.deepEqual(await updatePirateSiteService(12, changes), { id: 12, enabled: true, ...changes });
  const sites = await getPirateSitesService();
  assert.deepEqual(sites[0], { id: 12, enabled: true, ...changes });
  assert.deepEqual(baserow.ids(), initialIds);
  assert.deepEqual(baserow.calls.filter(({ method }) => method !== "GET"),
    [{ method: "PATCH", rowId: 12, action: undefined, body: changes }]);
  assert.equal(getWatchLinks(sites, "A & B", null)[0].href, "https://watch.test/find/A%20%26%20B?other=A%20%26%20B");
});

test("validation rejects unsafe destinations, unknown fields and invalid IDs without any write", async (t) => {
  const baserow = setup(t);
  for (const search_url of [
    "", "relative/path", "//watch.test", "http:/watch.test", "javascript:alert(1)", "data:text/html,x",
    "https://user:pw@watch.test/{q}", "https://{q}.watch.test", "https://watch.test/{unknown}",
    "https://127.1/{q}", "https://[::1]/{q}", "https://localhost/{q}", "https://router.local/{q}",
    "https://watch.test\\@elsewhere.test", "https://watch.test/a b",
  ]) {
    await assert.rejects(updatePirateSiteService(12, { search_url }), { statusCode: 400, code: "VALIDATION_ERROR" });
    await assert.rejects(addPirateSiteService({ name: "Source", search_url, enabled: true }), { statusCode: 400 });
  }
  for (const data of [{ name: "  " }, { id: 12 }, { order: 1 }, { enabled: "true" }, {}]) {
    await assert.rejects(updatePirateSiteService(12, data), { statusCode: 400 });
  }
  for (const id of ["-5", "12junk", "1e1", "0", "9007199254740992"]) {
    assert.throws(() => parsePirateSiteId(id), { statusCode: 400 });
  }
  assert.equal(baserow.calls.length, 0);
  await assert.rejects(updatePirateSiteService(999, { name: "Missing row" }), { statusCode: 404 });
});

test("reorder persists in Baserow, keeps disabled slots fixed and follows saved order in Where to Watch", async (t) => {
  const baserow = setup(t);
  const orderedIds = [26, 31, 12, 7];
  const saved = await reorderPirateSitesService({ currentIds: initialIds, orderedIds });
  assert.deepEqual(saved.map(({ id }) => id), orderedIds);
  assert.deepEqual((await getPirateSitesService()).map(({ id }) => id), orderedIds);
  assert.deepEqual(getWatchLinks(saved, "Movie", null).map(({ id }) => Number(id)), [26, 12, 7]);
  assert.equal(saved[1].enabled, false);
  assert.ok(!baserow.calls.some(({ action, rowId }) => action === "move" && rowId === 31));
  await assert.rejects(reorderPirateSitesService({ currentIds: initialIds, orderedIds }), { code: "ORDER_CHANGED" });
  await assert.rejects(
    reorderPirateSitesService({ currentIds: orderedIds, orderedIds: [31, 26, 12, 7] }), { statusCode: 400 },
  );
  await assert.rejects(
    reorderPirateSitesService({ currentIds: orderedIds, orderedIds: [31, 26, 12, 12] }), { statusCode: 400 },
  );
  await assert.rejects(
    reorderPirateSitesService({ currentIds: orderedIds, orderedIds: [31, 26, 12, 900] }), { statusCode: 400 },
  );
  assert.deepEqual(baserow.ids(), orderedIds);
});

test("a partial reorder error leaves the saved rows readable and allows retry from their real order", async (t) => {
  const baserow = setup(t);
  const orderedIds = [26, 31, 12, 7];
  baserow.enableMoveFailureAfter(1);
  await assert.rejects(reorderPirateSitesService({ currentIds: initialIds, orderedIds }), {
    code: "ORDER_SAVE_FAILED", statusCode: 502,
  });
  const actual = (await getPirateSitesService()).map(({ id }) => id);
  assert.notDeepEqual(actual, initialIds);
  assert.notDeepEqual(actual, orderedIds);
  assert.deepEqual(new Set(actual), new Set(initialIds));
  baserow.enableMoveFailureAfter(Infinity);
  // Recover by making another valid move with the updated list and its current disabled slot.
  const retry = actual.slice();
  const enabledIndexes = retry.flatMap((id, index) => id === 31 ? [] : [index]);
  const [first, last] = [enabledIndexes[0], enabledIndexes.at(-1)];
  [retry[first], retry[last]] = [retry[last], retry[first]];
  assert.deepEqual((await reorderPirateSitesService({ currentIds: actual, orderedIds: retry })).map(({ id }) => id), retry);
});

test("add appends to the saved order, enable and disable keep position, and delete removes the same row", async (t) => {
  setup(t);
  const initial = await reorderPirateSitesService({ currentIds: initialIds, orderedIds: [7, 31, 26, 12] });
  const added = await addPirateSiteService({ name: " Willow ", search_url: "https://watch.test/static", enabled: true });
  assert.equal(added.name, "Willow");
  assert.deepEqual((await getPirateSitesService()).map(({ id }) => id), [...initial.map(({ id }) => id), added.id]);
  await updatePirateSiteService(31, { enabled: true });
  assert.equal(getWatchLinks(await getPirateSitesService(), "Movie", null)[1].id, "31");
  await updatePirateSiteService(31, { enabled: false });
  assert.ok(!getWatchLinks(await getPirateSitesService(), "Movie", null).some(({ id }) => id === "31"));
  await deletePirateSiteService(added.id);
  assert.deepEqual(await getPirateSitesService(), initial);
});
