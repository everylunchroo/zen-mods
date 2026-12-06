/**
 * Pure helpers for local extension manifests. No browser globals, so Node can test this file.
 *
 * Extensions written for Chrome often cannot load in Zen as they are: they have no fixed id, so
 * their storage would be lost at every restart, and they name a background service worker, which
 * Zen does not run. Both are fixed in a patched copy of the manifest.
 */

const LOCAL_ID_SUFFIX = "@local.zen-mods";
const HASH_SEED = 5381;
const HASH_FACTOR = 33;

function hash(text) {
  let value = HASH_SEED;
  for (const char of text) {
    value = ((value * HASH_FACTOR) ^ char.codePointAt(0)) >>> 0;
  }
  return value.toString(16);
}

/** A stable name for a source path: readable, and different for two folders with the same name. */
export function localSlug(source) {
  const name = String(source).split(/[\\/]/).filter(Boolean).pop() ?? "extension";
  const readable = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "extension";
  return `${readable}-${hash(String(source))}`;
}

function geckoSettings(manifest) {
  return manifest.browser_specific_settings?.gecko ?? manifest.applications?.gecko ?? {};
}

function workerOnly(manifest) {
  const background = manifest.background ?? {};
  return Boolean(background.service_worker) && !background.scripts && !background.page;
}

export function needsPatch(manifest) {
  return !geckoSettings(manifest).id || workerOnly(manifest);
}

/** The manifest with a fixed id and, where only a service worker is named, a script list. */
export function patchManifest(manifest, source) {
  const gecko = geckoSettings(manifest);
  const patched = {
    ...manifest,
    browser_specific_settings: {
      ...manifest.browser_specific_settings,
      gecko: { ...gecko, id: gecko.id ?? `${localSlug(source)}${LOCAL_ID_SUFFIX}` },
    },
  };
  if (!workerOnly(manifest)) {
    return patched;
  }
  return { ...patched, background: { ...manifest.background, scripts: [manifest.background.service_worker] } };
}
