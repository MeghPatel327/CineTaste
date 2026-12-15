import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { SignJWT } from "jose";
import { fixtureTable, fixtureToken, initialIds, pirateSitesFixture } from "./pirateSites.fixture.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.CINETASTE_PLAYWRIGHT || "playwright-core");
const authSecret = "cinetaste-pirate-sites-browser-fixture";
const fixture = pirateSitesFixture();
const database = createServer(async (request, response) => {
  try {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : null;
    const result = fixture.request(new URL(request.url, "http://localhost"), request.method, body, request.headers.authorization);
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) {
    console.error(error);
    response.writeHead(500).end();
  }
});

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const close = (server) => new Promise((resolve) => server.close(resolve));
const testPort = createServer();
const appPort = await listen(testPort);
await close(testPort);
const databasePort = await listen(database);
const base = `http://127.0.0.1:${appPort}`;
const app = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(appPort)], {
  env: {
    ...process.env,
    AUTH_SECRET: authSecret,
    BASEROW_API_URL: `http://127.0.0.1:${databasePort}`,
    BASEROW_API_TOKEN: fixtureToken,
    BASEROW_PIRATES_TABLE_ID: fixtureTable,
    BASEROW_USERS_TABLE_ID: "92",
    NEXT_PUBLIC_APP_URL: base,
  },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
let serverOutput = "";
for (const stream of [app.stdout, app.stderr]) stream.on("data", (chunk) => { serverOutput = (serverOutput + chunk).slice(-16000); });
let browser;

try {
  let ready = false;
  for (let attempt = 0; attempt < 100 && app.exitCode === null; attempt++) {
    ready = await fetch(base + "/api/auth/session").then(({ status }) => status === 401).catch(() => false);
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready, "The production build must be available before running this browser test.");
  browser = await chromium.launch({
    ...(process.env.CINETASTE_BROWSER ? { executablePath: process.env.CINETASTE_BROWSER } : {}),
    headless: true,
  });
  const movie = {
    id: 71, tmdb_id: 42, username: "ui-user", movie_name: "Fixture Movie", type: "movie",
    status: "completed", rating: 7, release_year: 2020, runtime: 100, genres: '["Drama"]', poster_url: null,
  };
  async function signedContext(role) {
    const context = await browser.newContext();
    const session = await new SignJWT({ userId: role === "admin" ? 9000 : 9001, username: "ui-" + role, role })
      .setProtectedHeader({ alg: "HS256" }).setExpirationTime("10m").sign(new TextEncoder().encode(authSecret));
    await context.addCookies([{ name: "cinetaste_session", value: session, url: base, httpOnly: true }]);
    // Keep the site, action-key, session, and user APIs real. Stub unrelated movie and health calls.
    await context.route("**/api/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.includes("pirate-sites") || ["/api/action-key", "/api/auth/session", "/api/admin/users"].includes(pathname)) {
        return route.continue();
      }
      if (pathname === "/api/movies") return route.fulfill({ json: { data: [movie] } });
      if (pathname === "/api/movies/tmdb/42") return route.fulfill({
        json: { data: {
          libraryData: movie, inLibrary: true, title: movie.movie_name, type: "movie", tmdb_id: 42,
          release_year: 2020, runtime: 100, original_language: "en", genres: "Drama",
          overview: "Fixture synopsis", vote_average: 7, vote_count: 10, film_industry: "English",
        } },
      });
      return route.fulfill({ status: 503, json: { message: "Unrelated fixture endpoint." } });
    });
    return context;
  }

  const admin = await signedContext("admin");
  const page = await admin.newPage();
  page.setDefaultTimeout(10000);
  const sites = page.getByRole("list", { name: "Sources in display order" });
  const row = (id) => sites.locator(`[data-site-id="${id}"]`);
  const inOrder = async (ids) => {
    await sites.locator(`[data-site-id="${ids.at(-1)}"]:last-child`).waitFor();
    assert.deepEqual(await sites.locator("[data-site-id]").evaluateAll((items) => items.map((el) => Number(el.dataset.siteId))), ids);
  };

  await page.goto(base + "/admin");
  await inOrder(initialIds);
  await page.getByRole("button", { name: "Edit Cedar", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit Source" });
  const name = editor.getByLabel("Source Name");
  const url = editor.getByLabel("Search URL Template");
  const save = editor.getByRole("button", { name: "Save Changes" });
  assert.equal(await name.inputValue(), "Cedar");
  assert.equal(await url.inputValue(), "https://watch.test/cedar/{q}");
  assert.equal(await editor.getByRole("checkbox", { name: "Enabled" }).isChecked(), true);
  await name.fill("Cedar Edited");
  await url.fill("javascript:alert(1)");
  await save.click();
  await editor.getByRole("alert").filter({ hasText: "HTTP or HTTPS" }).waitFor();
  assert.equal(await name.inputValue(), "Cedar Edited");
  assert.equal(await url.inputValue(), "javascript:alert(1)");
  page.once("dialog", async (confirmation) => {
    assert.match(confirmation.message(), /Discard unsaved/);
    await confirmation.dismiss();
  });
  await page.keyboard.press("Escape");
  await editor.waitFor();

  const newUrl = "https://watch.test/cedar?name={query}&related={q}";
  await url.fill(newUrl);
  fixture.failNextUpdate();
  await save.click();
  await editor.getByRole("alert").filter({ hasText: "Baserow could not save" }).waitFor();
  assert.equal(await name.inputValue(), "Cedar Edited");
  assert.equal(await url.inputValue(), newUrl);
  await save.click();
  await editor.waitFor({ state: "hidden" });
  await row(12).getByText("Cedar Edited").waitFor();
  assert.deepEqual(fixture.ids(), initialIds);
  await page.reload();
  await page.getByRole("button", { name: "Edit Cedar Edited", exact: true }).click();
  assert.equal(await url.inputValue(), newUrl);
  await editor.getByRole("button", { name: "Cancel" }).click();

  await row(26).locator("[data-drag-handle]").dragTo(row(12));
  await page.getByText("Source order saved.", { exact: true }).waitFor();
  await inOrder([26, 31, 12, 7]);
  assert.equal(await row(31).getByRole("button", { name: "Move Elm up" }).isDisabled(), true);

  await page.setViewportSize({ width: 390, height: 844 });
  const moveDown = page.getByRole("button", { name: "Move Maple down" });
  await moveDown.focus();
  await page.keyboard.press("Enter");
  await page.getByText("Source order saved.", { exact: true }).waitFor();
  await inOrder([12, 31, 26, 7]);
  await page.reload();
  await inOrder([12, 31, 26, 7]);
  assert.deepEqual(fixture.ids(), [12, 31, 26, 7]);

  const user = await signedContext("user");
  const watchPage = await user.newPage();
  await watchPage.goto(base + "/library");
  await watchPage.getByText("Fixture Movie", { exact: true }).first().click();
  const whereToWatch = watchPage.getByRole("heading", { name: "Where to Watch" }).locator("..");
  await whereToWatch.getByRole("link", { name: "Juniper" }).waitFor();
  assert.deepEqual(await whereToWatch.getByRole("link").allTextContents(), ["Cedar Edited", "Maple", "Juniper"]);
  assert.equal(await whereToWatch.getByRole("link", { name: "Cedar Edited" }).getAttribute("href"),
    "https://watch.test/cedar?name=Fixture%20Movie&related=Fixture%20Movie");
  assert.equal(await whereToWatch.getByRole("link", { name: "Elm" }).count(), 0);
  const publicSites = await (await user.request.get(base + "/api/pirate-sites")).json();
  assert.deepEqual(publicSites.data.map(({ id }) => id), [12, 26, 7]);
  assert.ok(!JSON.stringify(publicSites).includes(fixtureToken));

  const writes = fixture.calls.filter(({ method }) => method !== "GET").length;
  await watchPage.goto(base + "/admin");
  assert.equal(new URL(watchPage.url()).pathname, "/dashboard");
  assert.equal((await user.request.get(base + "/api/admin/pirate-sites")).status(), 403);
  assert.equal((await user.request.patch(base + "/api/admin/pirate-sites/12", { data: { name: "Unauthorized edit" } })).status(), 403);
  assert.equal((await user.request.patch(base + "/api/admin/pirate-sites/order", {
    data: { currentIds: [12, 31, 26, 7], orderedIds: [7, 31, 26, 12] },
  })).status(), 403);
  assert.equal((await (await browser.newContext()).request.patch(base + "/api/admin/pirate-sites/12", { data: { name: "Anonymous" } })).status(), 403);
  assert.equal(fixture.calls.filter(({ method }) => method !== "GET").length, writes);

  await page.setViewportSize({ width: 1280, height: 850 });
  fixture.enableMoveFailureAfter(1);
  await row(7).locator("[data-drag-handle]").dragTo(row(12));
  await page.getByRole("alert").filter({ hasText: "The saved order has been reloaded." }).waitFor();
  const partiallySaved = fixture.ids();
  assert.notDeepEqual(partiallySaved, [12, 31, 26, 7]);
  assert.notDeepEqual(partiallySaved, [7, 31, 12, 26]);
  await inOrder(partiallySaved);
  fixture.enableMoveFailureAfter(Infinity);

  const add = page.getByRole("button", { name: "Add Source Template" });
  await page.getByLabel("Source Name", { exact: true }).fill("Willow");
  await page.getByLabel("Search URL Template", { exact: true }).fill("https://watch.test/willow");
  await add.click();
  await page.getByText("Source added.", { exact: true }).waitFor();
  await inOrder([...partiallySaved, 99]);
  await page.getByRole("button", { name: "Enable Elm", exact: true }).click();
  await page.getByText("Source enabled.", { exact: true }).waitFor();
  await inOrder([...partiallySaved, 99]);
  await page.getByRole("button", { name: "Disable Elm", exact: true }).click();
  await page.getByText("Source disabled.", { exact: true }).waitFor();
  page.once("dialog", (confirmation) => confirmation.accept());
  await page.getByRole("button", { name: "Delete Willow", exact: true }).click();
  await page.getByText("Source deleted.", { exact: true }).waitFor();
  await inOrder(partiallySaved);

  console.log("Pirate-sites browser acceptance passed using the production Next.js build, real route authorization, and an isolated Baserow fixture.");
} catch (error) {
  console.error(serverOutput);
  throw error;
} finally {
  await browser?.close();
  app.kill();
  await close(database);
}
