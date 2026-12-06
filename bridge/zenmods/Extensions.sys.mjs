/**
 * Loads the WebExtensions shipped with zen-mods (the zenmods/extensions folder next to this file).
 *
 * They are unsigned, so they are installed the way about:debugging does it: as temporary add-ons
 * that Zen drops at shutdown. Installing them again at every start keeps them present without
 * turning off Zen's signature check for other add-ons. Each has a fixed id, so its settings stay.
 */

const EXTENSIONS_FOLDER = ["zenmods", "extensions"];
const MANIFEST = "manifest.json";

let loaded = false;

function extensionsDir() {
  const dir = Services.dirsvc.get("GreD", Ci.nsIFile);
  EXTENSIONS_FOLDER.forEach(part => dir.append(part));
  return dir;
}

function extensionFolders() {
  const dir = extensionsDir();
  if (!dir.exists() || !dir.isDirectory()) {
    return [];
  }
  return [...dir.directoryEntries].filter(entry => {
    const manifest = entry.clone();
    manifest.append(MANIFEST);
    return entry.isDirectory() && manifest.exists();
  });
}

/** Installs every bundled extension once per Zen process. Returns what happened to each. */
export async function loadExtensions() {
  if (loaded) {
    return [];
  }
  loaded = true;
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const results = [];
  for (const folder of extensionFolders()) {
    try {
      const addon = await AddonManager.installTemporaryAddon(folder);
      results.push({ folder: folder.leafName, id: addon.id, version: addon.version });
    } catch (error) {
      console.error(`[zen-mods] extension ${folder.leafName} failed to load`, error);
      results.push({ folder: folder.leafName, error: String(error) });
    }
  }
  return results;
}
