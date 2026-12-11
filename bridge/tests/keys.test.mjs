// Run with: node --test bridge/tests/keys.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_REPEAT, buttonsMask, clampRepeat, textToKeys } from "../zenmods/Keys.sys.mjs";

test("text becomes one key per character", () => {
  assert.deepEqual(textToKeys("a °C"), ["a", " ", "°", "C"]);
});

test("newlines and tabs become Enter and Tab, carriage returns are dropped", () => {
  assert.deepEqual(textToKeys("a\r\nb\tc"), ["a", "Enter", "b", "Tab", "c"]);
});

test("characters outside the BMP stay whole", () => {
  assert.deepEqual(textToKeys("x😀"), ["x", "😀"]);
});

test("empty or missing text gives no keys", () => {
  assert.deepEqual(textToKeys(""), []);
  assert.deepEqual(textToKeys(undefined), []);
});

test("repeat is clamped to a sane range", () => {
  assert.equal(clampRepeat(undefined), 1);
  assert.equal(clampRepeat(0), 1);
  assert.equal(clampRepeat(3.7), 3);
  assert.equal(clampRepeat(10_000), MAX_REPEAT);
  assert.equal(clampRepeat("abc"), 1);
});

test("buttons mask follows the DOM numbering", () => {
  assert.equal(buttonsMask(0), 1);
  assert.equal(buttonsMask(1), 4);
  assert.equal(buttonsMask(2), 2);
  assert.equal(buttonsMask(7), 0);
});
