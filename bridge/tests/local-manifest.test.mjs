// Run with: node --test bridge/tests/local-manifest.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { localSlug, needsPatch, patchManifest } from "../zenmods/LocalManifest.sys.mjs";

const SOURCE = "C:\\dev\\My Extension";

test("a Firefox manifest with an id and scripts is left alone", () => {
  const manifest = {
    background: { scripts: ["bg.js"] },
    browser_specific_settings: { gecko: { id: "mine@example.com" } },
  };
  assert.equal(needsPatch(manifest), false);
});

test("a legacy applications id counts as an id", () => {
  assert.equal(needsPatch({ applications: { gecko: { id: "old@example.com" } } }), false);
});

test("a Chrome manifest gets a stable id and a script list", () => {
  const manifest = { manifest_version: 3, background: { service_worker: "sw.js", type: "module" } };
  assert.equal(needsPatch(manifest), true);
  const patched = patchManifest(manifest, SOURCE);
  assert.equal(patched.browser_specific_settings.gecko.id, `${localSlug(SOURCE)}@local.zen-mods`);
  assert.deepEqual(patched.background, { service_worker: "sw.js", type: "module", scripts: ["sw.js"] });
  assert.deepEqual(patchManifest(manifest, SOURCE), patched, "same source, same result");
  assert.equal(manifest.browser_specific_settings, undefined, "the input is not changed");
});

test("an existing id and other gecko settings are kept", () => {
  const manifest = {
    background: { service_worker: "sw.js" },
    browser_specific_settings: { gecko: { id: "keep@example.com", strict_min_version: "120.0" } },
  };
  const { gecko } = patchManifest(manifest, SOURCE).browser_specific_settings;
  assert.deepEqual(gecko, { id: "keep@example.com", strict_min_version: "120.0" });
});

test("slugs are valid in an add-on id and differ between same-named folders", () => {
  assert.match(localSlug(SOURCE), /^my-extension-[0-9a-f]+$/);
  assert.notEqual(localSlug("C:\\a\\ext"), localSlug("C:\\b\\ext"));
  assert.match(localSlug("C:\\"), /^[a-z0-9-]+$/);
});
