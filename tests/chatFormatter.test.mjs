import test from "node:test";
import assert from "node:assert/strict";
import { parseAssistantMessage, tokenizeInlineMarkdown } from "../src/features/chat/chatFormatter.ts";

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

test("Strips leaked fake Image agent tags", () => {
  const raw = `Here is a great recommendation:
<Image alt="Poster for Last Film Show (Chhello Show) showing a young boy looking out from a train window" caption="Last Film Show (Chhello Show) poster" src="image_agent_tag_3149908189934708215"/>
It is Pan Nalin's semi-autobiographical drama.`;

  const result = parseAssistantMessage(raw);
  assert.equal(
    result.text,
    "Here is a great recommendation:\n\nIt is Pan Nalin's semi-autobiographical drama."
  );
  assert.equal(result.followUps.length, 0);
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

test("Tokenizes bold title with parentheses cleanly without leaking asterisks", () => {
  const line = "**Chhello Show (Last Film Show)** (2021) — Gujarati";
  const tokens = tokenizeInlineMarkdown(line);

  assert.equal(tokens.length, 2);
  assert.equal(tokens[0].type, "bold");
  assert.equal(tokens[0].content, "Chhello Show (Last Film Show)");
  assert.equal(tokens[1].type, "text");
  assert.equal(tokens[1].content, " (2021) — Gujarati");
});

test("Cleans dangling unclosed asterisks so literal ** is never printed", () => {
  const line = "**Unclosed title without trailing stars";
  const tokens = tokenizeInlineMarkdown(line);

  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].type, "text");
  assert.equal(tokens[0].content, "Unclosed title without trailing stars");
});

test("Tokenizes mixed inline markdown: bold, italic, code, link", () => {
  const line = "Watch **Inception** by *Christopher Nolan* on `Netflix` via [Official Site](https://example.com)";
  const tokens = tokenizeInlineMarkdown(line);

  assert.equal(tokens.length, 8);
  assert.equal(tokens[0].type, "text");
  assert.equal(tokens[1].type, "bold");
  assert.equal(tokens[1].content, "Inception");
  assert.equal(tokens[3].type, "italic");
  assert.equal(tokens[3].content, "Christopher Nolan");
  assert.equal(tokens[5].type, "code");
  assert.equal(tokens[5].content, "Netflix");
  assert.equal(tokens[7].type, "link");
  assert.equal(tokens[7].content, "Official Site");
  assert.equal(tokens[7].url, "https://example.com");
});
