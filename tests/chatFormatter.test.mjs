import test from "node:test";
import assert from "node:assert/strict";
import { parseAssistantMessage } from "../src/features/chat/chatFormatter.ts";

test("Extracts FollowUp tag from exact user snippet", () => {
  const raw = `Ah, a reverse stack—so Ruff and Tuff Kanya (2026) at the very end of your completed list really is the last movie you watched!

That tracks cleanly with your recent-release streak and your taste for solid family-friendly comedy when it hits its stride—even if the first half tested your patience before the interval turned it into a 7/10.

<FollowUp label="Want a fresh Gujarati or family-friendly comedy outside your library?" query="Recommend a fresh Gujarati or family-friendly comedy movie outside my library that matches my taste."/>`;

  const result = parseAssistantMessage(raw);

  assert.equal(
    result.text,
    `Ah, a reverse stack—so Ruff and Tuff Kanya (2026) at the very end of your completed list really is the last movie you watched!\n\nThat tracks cleanly with your recent-release streak and your taste for solid family-friendly comedy when it hits its stride—even if the first half tested your patience before the interval turned it into a 7/10.`
  );
  assert.equal(result.followUps.length, 1);
  assert.equal(result.followUps[0].label, "Want a fresh Gujarati or family-friendly comedy outside your library?");
  assert.equal(result.followUps[0].query, "Recommend a fresh Gujarati or family-friendly comedy movie outside my library that matches my taste.");
});

test("Handles multiple follow up tags and single quotes", () => {
  const raw = `Here are some recommendations.
<FollowUp label='Explore 90s action' query='Recommend 90s action classics'/>
<FollowUp label='See anime sci-fi' query='Recommend anime sci-fi series'/>`;

  const result = parseAssistantMessage(raw);
  assert.equal(result.text, "Here are some recommendations.");
  assert.equal(result.followUps.length, 2);
  assert.equal(result.followUps[0].label, "Explore 90s action");
  assert.equal(result.followUps[0].query, "Recommend 90s action classics");
  assert.equal(result.followUps[1].label, "See anime sci-fi");
  assert.equal(result.followUps[1].query, "Recommend anime sci-fi series");
});

test("Handles non-self-closing FollowUp tag with inner text", () => {
  const raw = `Check this out.
<FollowUp query="Show 10/10 anime">See top anime</FollowUp>`;

  const result = parseAssistantMessage(raw);
  assert.equal(result.text, "Check this out.");
  assert.equal(result.followUps.length, 1);
  assert.equal(result.followUps[0].label, "See top anime");
  assert.equal(result.followUps[0].query, "Show 10/10 anime");
});

test("Strips leaked thought / think tags", () => {
  const raw = `<thought>The user wants comedy.</thought>Here is a great comedy pick!`;
  const result = parseAssistantMessage(raw);
  assert.equal(result.text, "Here is a great comedy pick!");
  assert.equal(result.followUps.length, 0);
});

test("Returns plain message unchanged when no tags exist", () => {
  const raw = `Just a normal chat message without tags.`;
  const result = parseAssistantMessage(raw);
  assert.equal(result.text, "Just a normal chat message without tags.");
  assert.equal(result.followUps.length, 0);
});
