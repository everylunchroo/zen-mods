/**
 * Pure helpers for page input: no Gecko globals, so node can test them.
 */

export const MAX_REPEAT = 200;

const TEXT_KEYS = { "\n": "Enter", "\t": "Tab" };

/** The keys that type `text`: one per character, newline as Enter, tab as Tab, CR dropped. */
export function textToKeys(text) {
  return [...String(text ?? "")].filter(char => char !== "\r").map(char => TEXT_KEYS[char] ?? char);
}

/** A press count between 1 and MAX_REPEAT. */
export function clampRepeat(repeat) {
  const count = Math.floor(Number(repeat));
  return Number.isFinite(count) ? Math.min(Math.max(count, 1), MAX_REPEAT) : 1;
}

/** MouseEvent.buttons while `button` (0 left, 1 middle, 2 right) is held. */
export function buttonsMask(button) {
  return [1, 4, 2][button] ?? 0;
}
