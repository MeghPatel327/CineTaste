import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SignJWT } from "jose";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.CINETASTE_PLAYWRIGHT || "playwright-core");
const base = process.env.CINETASTE_TEST_URL || "http://localhost:3210";
const browser = await chromium.launch({
  ...(process.env.CINETASTE_BROWSER ? { executablePath: process.env.CINETASTE_BROWSER } : {}),
  headless: true,
});
try {
  const context = await browser.newContext();
  const session = await new SignJWT({ userId: 9001, username: "ui-fixture", role: "user" })
    .setProtectedHeader({ alg: "HS256" }).setExpirationTime("10m")
    .sign(new TextEncoder().encode(process.env.AUTH_SECRET || "cinetaste-browser-fixture"));
  await context.addCookies([{ name: "cinetaste_session", value: session, url: base, httpOnly: true }]);
  let saved = {
    id: 71, tmdb_id: 42, username: "ui-fixture", movie_name: "Fixture Movie", type: "movie",
    status: "completed", rating: 7, personal_review: "Saved original review", watch_link: "https://watch.test/personal",
    release_year: 2020, runtime: 100, genres: '["Drama"]', poster_url: null, watch_order_rank: null,
  };
  let writes = 0;
  let rejectSave = false;
  let chatWindows = 0;
  const confirmation = { actionId: "fixture-confirm", confirmationToken: "fixture-confirm-token",
    toolName: "remove_from_library", args: {}, preview: "Confirm the disposable removal?",
    expiresAt: "2099-01-01T00:00:00Z" };
  const actions = [
    { executionId: "op-1", status: "executed", toolName: "set_rating", summary: "Rating changed to 8.", invalidate: [] },
    { executionId: "op-2", status: "executed", toolName: "set_rating", summary: "Rating changed to 9.", invalidate: [] },
  ];
  const sites = [
    { id: 1, name: "Configured search", enabled: true, search_url: "https://watch.test/?q={q}" },
    { id: 2, name: "Disabled search", enabled: false, search_url: "https://watch.test/disabled" },
    { id: 3, name: "Invalid search", enabled: true, search_url: "javascript:void(0)" },
  ];
  await context.route("https://watch.test/**", route => route.fulfill({ status: 200, body: "Fixture watch site" }));
  await context.route("**/api/**", async route => {
    const { pathname } = new URL(route.request().url());
    const json = (data, status = 200) => route.fulfill({ status, json: { data } });
    if (pathname === "/api/auth/session") return json({ username: saved.username, role: "user" });
    if (pathname === "/api/chat") {
      const input = route.request().postDataJSON();
      assert.equal(input.taskKey, "browser-test-key");
      chatWindows++;
      if (chatWindows === 3) assert.equal(input.confirmationToken, confirmation.confirmationToken);
      const state = chatWindows === 2 ? "confirmation" : chatWindows === 4 ? "complete" : "running";
      return route.fulfill({ json: {
        task: { key: input.taskKey, state, completed: chatWindows >= 3 ? 2 : 1, pending: 1 },
        reply: chatWindows === 4 ? "Fixture task finished." : "",
        pendingConfirmations: chatWindows === 2 ? [confirmation] : [],
        toolExecutions: chatWindows >= 3 ? actions : actions.slice(0, 1),
        operations: chatWindows === 4 ? actions.map((action, i) => ({
          id: action.executionId, step: `Rating update ${i + 1}`, status: "PASS", summary: action.summary,
        })) : undefined,
      } });
    }
    if (pathname === "/api/movies") return json([saved]);
    if (pathname === "/api/pirate-sites") return json(sites);
    if (pathname === "/api/action-key") return route.fulfill({ json: { key: "browser-test-key" } });
    if (pathname === "/api/movies/tmdb/42") return json({
      libraryData: saved, inLibrary: true, title: saved.movie_name, type: "movie", tmdb_id: 42, release_year: 2020,
      runtime: 100, original_language: "en", genres: "Drama", overview: "Fixture synopsis",
      vote_average: 7, vote_count: 10, film_industry: "English",
    });
    if (pathname === "/api/movies/71" && route.request().method() === "PATCH") {
      assert.equal(route.request().headers()["idempotency-key"], "browser-test-key");
      if (rejectSave) return route.fulfill({ status: 422, json: { message: "Fixture rejected the update." } });
      writes++;
      saved = { ...saved, ...route.request().postDataJSON() };
      return json(saved);
    }
    return json(null, 404);
  });
  const page = await context.newPage();
  await page.goto(base + "/library");
  const openDetails = async () => {
    await page.getByText("Fixture Movie", { exact: true }).first().click();
    await page.getByRole("button", { name: "Edit", exact: true }).waitFor();
  };
  await openDetails();
  assert.equal(await page.getByRole("heading", { name: "Where to Watch" }).count(), 1);
  assert.equal(await page.getByRole("link", { name: "Disabled search" }).count(), 0);
  assert.equal(await page.getByRole("link", { name: "Invalid search" }).count(), 0);
  const review = page.getByText("Your Review", { exact: true });
  const watch = page.getByRole("heading", { name: "Where to Watch" });
  assert.ok(await review.evaluate((element, other) => Boolean(element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING), await watch.elementHandle()));
  const link = page.getByRole("link", { name: "Configured search" });
  assert.equal(await link.getAttribute("href"), "https://watch.test/?q=Fixture%20Movie");
  assert.equal(await link.getAttribute("target"), "_blank");
  assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
  await link.focus();
  const keyboardPopup = page.waitForEvent("popup");
  await page.keyboard.press("Enter");
  await (await keyboardPopup).close();
  const mousePopup = page.waitForEvent("popup");
  await link.click();
  await (await mousePopup).close();
  assert.equal(await page.getByRole("button", { name: "Close modal" }).count(), 1);

  const edit = page.getByRole("button", { name: "Edit", exact: true });
  const rating = page.getByLabel("Rating (0-10)", { exact: true });
  await edit.click();
  await rating.fill("9");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await edit.waitFor();
  assert.equal(writes, 0);
  await edit.click();
  assert.equal(await rating.inputValue(), "7");
  await rating.fill("9");
  const draft = page.getByLabel("Personal Review (Optional)");
  await draft.fill("Verified updated review");
  rejectSave = true;
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await page.getByText("Fixture rejected the update.").waitFor();
  assert.equal(await rating.inputValue(), "9");
  assert.equal(await draft.inputValue(), "Verified updated review");
  assert.equal(writes, 0);
  rejectSave = false;
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await page.getByText("Verified updated review", { exact: false }).waitFor();
  assert.equal(await edit.count(), 1);
  assert.equal(await page.getByRole("button", { name: "Remove", exact: true }).count(), 1);
  assert.equal(writes, 1);
  await page.reload();
  await openDetails();
  await page.getByText("Verified updated review", { exact: false }).waitFor();
  await edit.click();
  assert.equal(await rating.inputValue(), "9");
  await rating.fill("8");
  saved = { ...saved, rating: 6, personal_review: "" };
  await page.evaluate(updatedMovie => window.dispatchEvent(new CustomEvent("cinetaste:agent-mutated", {
    detail: { toolExecutions: [{ toolName: "set_rating", status: "executed", updatedMovie }] },
  })), saved);
  assert.equal(await rating.inputValue(), "8");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await watch.waitFor();
  assert.equal(await review.count(), 0);
  await edit.click();
  assert.equal(await rating.inputValue(), "6");
  assert.equal(writes, 1);
  assert.equal(new URL(page.url()).pathname, "/library");
  await page.getByRole("button", { name: "Close modal" }).click();
  await page.locator("#cinetaste-chat-toggle-btn").click();
  const chatPrompt = "Run the fixture task and produce a report";
  await page.getByPlaceholder("Ask about movies, watchlist, or this screen...").fill(chatPrompt);
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByText(confirmation.preview, { exact: true }).waitFor();
  assert.equal(chatWindows, 2);
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await page.getByText("Fixture task finished.").waitFor();
  await page.getByText("Verified operation report", { exact: true }).click();
  await page.getByText("Rating changed to 8.", { exact: true }).waitFor();
  assert.equal(await page.getByText("Rating changed to 8.", { exact: true }).count(), 1);
  assert.equal(await page.getByText("Rating changed to 9.", { exact: true }).count(), 1);
  assert.equal(await page.getByText(chatPrompt, { exact: true }).count(), 1);
  assert.equal(chatWindows, 4);
  console.log("Movie Details and chat continuation browser acceptance passed with mocked API data.");
} finally {
  await browser.close();
}
