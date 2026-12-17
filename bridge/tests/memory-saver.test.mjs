// Run with: node --test bridge/tests/memory-saver.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldUnloadTab } from "../zenmods/MemorySaver.sys.mjs";

const NOW = 1_000_000;
const FIVE_MIN = 5 * 60_000;

function baseTab(overrides = {}) {
  return {
    selected: false,
    pending: false,
    empty: false,
    glance: false,
    pinned: false,
    essential: false,
    soundPlaying: false,
    sharing: false,
    pictureInPicture: false,
    url: "https://mail.proton.me/",
    lastActiveMs: NOW - FIVE_MIN - 1000,
    ...overrides,
  };
}

test("unloads idle background web tab past threshold", () => {
  assert.equal(shouldUnloadTab(baseTab(), NOW, FIVE_MIN), true);
});

test("keeps active, recent, audible, pinned, essential, and internal tabs loaded", () => {
  assert.equal(shouldUnloadTab(baseTab({ selected: true }), NOW, FIVE_MIN), false);
  assert.equal(shouldUnloadTab(baseTab({ pending: true }), NOW, FIVE_MIN), false);
  assert.equal(shouldUnloadTab(baseTab({ lastActiveMs: NOW - 60_000 }), NOW, FIVE_MIN), false);
  assert.equal(shouldUnloadTab(baseTab({ soundPlaying: true }), NOW, FIVE_MIN), false);
  assert.equal(shouldUnloadTab(baseTab({ sharing: true }), NOW, FIVE_MIN), false);
  assert.equal(shouldUnloadTab(baseTab({ pictureInPicture: true }), NOW, FIVE_MIN), false);
  assert.equal(shouldUnloadTab(baseTab({ pinned: true }), NOW, FIVE_MIN), false);
  assert.equal(shouldUnloadTab(baseTab({ essential: true }), NOW, FIVE_MIN), false);
  assert.equal(shouldUnloadTab(baseTab({ url: "about:preferences" }), NOW, FIVE_MIN), false);
  assert.equal(shouldUnloadTab(baseTab(), NOW, 0), false);
});
