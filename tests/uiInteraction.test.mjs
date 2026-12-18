import { test } from "node:test";
import assert from "node:assert/strict";
import {
  menuPosition,
  nearLatest,
  swipeDirection,
} from "../src/components/ui/interaction.ts";

test("queue swipe ignores taps, vertical travel and browser edges", () => {
  assert.equal(swipeDirection(220, 70, 205, 70, 390), null);
  assert.equal(swipeDirection(220, 70, 145, 180, 390), null);
  assert.equal(swipeDirection(10, 70, 115, 70, 390), null);
  assert.equal(swipeDirection(380, 70, 115, 70, 390), null);
  assert.equal(swipeDirection(220, 70, 100, 90, 390), "left");
  assert.equal(swipeDirection(100, 90, 220, 70, 390), "right");
});

test("popover flips above a bottom trigger and clamps to viewport edges", () => {
  const panel = { width: 320, height: 220 };
  const above = menuPosition(
    { top: 540, bottom: 584, right: 805 },
    panel,
    800,
    600,
  );
  assert.equal(above.origin, "right bottom");
  assert.ok(above.top + panel.height < 540);
  assert.ok(above.left + panel.width <= 792);
  const below = menuPosition(
    { top: 10, bottom: 54, right: 60 },
    panel,
    800,
    600,
  );
  assert.deepEqual(below, { top: 60, left: 8, origin: "right top" });
});

test("chat follows new messages only when near the end", () => {
  assert.equal(nearLatest(900, 510, 400), true);
  assert.equal(nearLatest(900, 460, 400), true);
  assert.equal(nearLatest(900, 300, 400), false);
  assert.equal(nearLatest(120, 0, 400), true);
});
