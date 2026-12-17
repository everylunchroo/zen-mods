/**
 * Extension management for zen-mods.
 *
 * Works on every extension Zen has (list, turn on and off, pin to the toolbar, private windows,
 * update, remove) and adds what Zen lacks: unsigned local extensions that stay installed.
 *
 * Local extensions are installed the way about:debugging does it, as temporary add-ons that Zen
 * drops at shutdown, and installed again at every start. Zen's signature check stays on for
 * everything else. They come from two places: the zenmods/extensions folder next to this file
 * (shipped with zen-mods) and the folders and files the user added, which are listed in
 * zenmods-extensions.json in the profile.
 */

import { localSlug, needsPatch, patchManifest } from "resource://zenmods/LocalManifest.sys.mjs";
import { nativePath, topWindow } from "resource://zenmods/Tabs.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  CustomizableUI: "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
  ExtensionParent: "resource://gre/modules/ExtensionParent.sys.mjs",
  ExtensionPermissions: "resource://gre/modules/ExtensionPermissions.sys.mjs",
});

const BUNDLED_FOLDER = ["zenmods", "extensions"];
const STORE_FILE = "zenmods-extensions.json";
const PATCHED_FOLDER = "zenmods-extensions";
const MANIFEST = "manifest.json";
const PACKAGE_TYPES = [".xpi", ".zip"];
const ACTION_SUFFIX = "-browser-action";
const PRIVATE_ACCESS = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
const ICON_SIZE = 32;

/** Add-on id -> { source, bundled } for every local extension loaded in this session. */
const sources = new Map();
/** Source path -> message for local extensions that could not be loaded. */
const failures = new Map();
let loaded = false;

function storePath() {
  return PathUtils.join(PathUtils.profileDir, STORE_FILE);
}

function patchedPath(source) {
  return PathUtils.join(PathUtils.profileDir, PATCHED_FOLDER, localSlug(source));
}

async function readStore() {
  const raw = await IOUtils.readJSON(storePath()).catch(error => {
    if (!(DOMException.isInstance(error) && error.name === "NotFoundError")) {
      console.error(`[zen-mods] ${STORE_FILE} is unreadable, starting with an empty list`, error);
    }
    return null;
  });
  return {
    local: Array.isArray(raw?.local) ? raw.local.filter(item => typeof item === "string") : [],
    state: raw?.state && typeof raw.state === "object" ? raw.state : {},
  };
}

function writeStore(store) {
  return IOUtils.writeJSON(storePath(), store, { tmpPath: `${storePath()}.tmp` });
}

function bundledSources() {
  const dir = Services.dirsvc.get("GreD", Ci.nsIFile);
  BUNDLED_FOLDER.forEach(part => dir.append(part));
  if (!dir.exists() || !dir.isDirectory()) {
    return [];
  }
  return [...dir.directoryEntries]
    .filter(entry => {
      const manifest = entry.clone();
      manifest.append(MANIFEST);
      return entry.isDirectory() && manifest.exists();
    })
    .map(entry => entry.path);
}

/** The path Zen should install: the source itself, or a patched copy for Chrome-only manifests. */
async function prepare(source) {
  const info = await IOUtils.stat(source).catch(() => null);
  if (!info) {
    throw new Error(`no such file or folder: ${source}`);
  }
  if (info.type !== "directory") {
    if (!PACKAGE_TYPES.some(type => source.toLowerCase().endsWith(type))) {
      throw new Error(`not an extension: pick a folder with a ${MANIFEST}, or an .xpi or .zip file`);
    }
    return source;
  }
  const manifest = await IOUtils.readJSON(PathUtils.join(source, MANIFEST)).catch(error => {
    throw new Error(`${source} has no readable ${MANIFEST}: ${error.message}`);
  });
  if (!needsPatch(manifest)) {
    return source;
  }
  const copy = patchedPath(source);
  await IOUtils.remove(copy, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(PathUtils.parent(copy), { ignoreExisting: true });
  await IOUtils.copy(source, copy, { recursive: true });
  await IOUtils.writeJSON(PathUtils.join(copy, MANIFEST), patchManifest(manifest, source));
  return copy;
}

async function installSource(source, bundled = false) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(await prepare(source));
  const addon = await lazy.AddonManager.installTemporaryAddon(file);
  sources.set(addon.id, { source, bundled });
  failures.delete(source);
  return addon;
}

/** Installs every local extension once per Zen process. Returns what happened to each. */
export async function loadExtensions() {
  if (loaded) {
    return [];
  }
  loaded = true;
  const store = await readStore();
  const entries = [
    ...bundledSources().map(source => ({ source, bundled: true })),
    ...store.local.map(source => ({ source, bundled: false })),
  ];
  const results = [];
  for (const { source, bundled } of entries) {
    try {
      const addon = await installSource(source, bundled);
      if (store.state[addon.id]?.enabled === false) {
        await addon.disable();
      }
      results.push({ source, id: addon.id, version: addon.version });
    } catch (error) {
      console.error(`[zen-mods] extension ${source} failed to load`, error);
      failures.set(source, error.message ?? String(error));
      results.push({ source, error: String(error) });
    }
  }
  return results;
}

function isManaged(addon) {
  return addon?.type === "extension" && !addon.isSystem && !addon.isBuiltin && !addon.hidden;
}

async function addonById(id) {
  const addon = await lazy.AddonManager.getAddonByID(String(id));
  if (!isManaged(addon)) {
    throw new Error(`no extension with id ${id}; call list_extensions for ids`);
  }
  return addon;
}

function actionWidgetId(id) {
  // Same rule as makeWidgetId in Zen's ExtensionCommon.
  return `${id.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}${ACTION_SUFFIX}`;
}

function canChangePrivateAccess(addon) {
  return Boolean(addon.permissions & lazy.AddonManager.PERM_CAN_CHANGE_PRIVATEBROWSING_ACCESS);
}

async function describe(addon) {
  const placement = lazy.CustomizableUI.getPlacementOfWidget(actionWidgetId(addon.id));
  const granted = await lazy.ExtensionPermissions.get(addon.id);
  const origin = sources.get(addon.id);
  return {
    id: addon.id,
    name: addon.name,
    version: addon.version,
    description: addon.description ?? "",
    enabled: !addon.userDisabled,
    hasButton: Boolean(placement),
    pinned: Boolean(placement) && placement.area !== lazy.CustomizableUI.AREA_ADDONS,
    hasOptions: Boolean(addon.optionsURL),
    privateBrowsing: granted.permissions.includes(PRIVATE_ACCESS.permissions[0]),
    canChangePrivateBrowsing: canChangePrivateAccess(addon),
    local: Boolean(origin),
    bundled: Boolean(origin?.bundled),
    source: origin?.source ?? null,
    icon: lazy.AddonManager.getPreferredIconURL(addon, ICON_SIZE) ?? null,
    permissions: addon.userPermissions?.permissions ?? [],
    sites: addon.userPermissions?.origins ?? [],
  };
}

export async function listExtensions() {
  const addons = (await lazy.AddonManager.getAddonsByTypes(["extension"])).filter(isManaged);
  const extensions = await Promise.all(addons.map(describe));
  return {
    extensions: extensions.sort((a, b) => a.name.localeCompare(b.name)),
    failed: [...failures].map(([source, error]) => ({ source, error })),
  };
}

async function rememberEnabled(id, enabled) {
  const store = await readStore();
  const { [id]: _previous, ...others } = store.state;
  await writeStore({ ...store, state: enabled ? others : { ...others, [id]: { enabled: false } } });
}

function setPinned(addon, pinned) {
  const widgetId = actionWidgetId(addon.id);
  const placement = lazy.CustomizableUI.getPlacementOfWidget(widgetId);
  if (!placement) {
    throw new Error(`${addon.name} has no toolbar button to pin${addon.userDisabled ? " while it is off" : ""}`);
  }
  const { AREA_ADDONS, AREA_NAVBAR } = lazy.CustomizableUI;
  if (pinned !== (placement.area !== AREA_ADDONS)) {
    if (pinned) {
      // Keep pinned extensions immediately before the Extensions puzzle button, like Chrome.
      const navIds = lazy.CustomizableUI.getWidgetIdsInArea(AREA_NAVBAR);
      const hubPos = navIds.indexOf("zenmods-extensions-button");
      lazy.CustomizableUI.addWidgetToArea(widgetId, AREA_NAVBAR, hubPos >= 0 ? hubPos : undefined);
    } else {
      lazy.CustomizableUI.addWidgetToArea(widgetId, AREA_ADDONS);
    }
  }
}

async function setPrivateBrowsing(addon, allowed) {
  if (!canChangePrivateAccess(addon)) {
    throw new Error(`${addon.name} does not let its private-window access be changed`);
  }
  const extension = WebExtensionPolicy.getByID(addon.id)?.extension;
  await lazy.ExtensionPermissions[allowed ? "add" : "remove"](addon.id, PRIVATE_ACCESS, extension);
  // The same step about:addons takes: a running extension only sees the change after a reload.
  if (addon.isActive) {
    await addon.reload();
  }
}

/** Turns an extension on or off, pins it to or unpins it from the toolbar, or changes private-window access. */
export async function setExtension({ id, enabled, pinned, privateBrowsing }) {
  const addon = await addonById(id);
  if (typeof enabled === "boolean") {
    await (enabled ? addon.enable() : addon.disable());
    if (sources.has(addon.id)) {
      await rememberEnabled(addon.id, enabled);
    }
  }
  if (typeof privateBrowsing === "boolean") {
    await setPrivateBrowsing(addon, privateBrowsing);
  }
  if (typeof pinned === "boolean") {
    setPinned(addon, pinned);
  }
  return describe(addon);
}

/** Installs a folder, .xpi or .zip as a local extension and keeps it across restarts. */
export async function addLocalExtension({ path }) {
  if (!path) {
    throw new Error(`path is required: a folder with a ${MANIFEST}, or an .xpi or .zip file`);
  }
  const source = nativePath(path);
  if (!PathUtils.isAbsolute(source)) {
    throw new Error(`not an absolute path: ${source}`);
  }
  const addon = await installSource(source);
  const store = await readStore();
  if (!store.local.includes(source)) {
    await writeStore({ ...store, local: [...store.local, source] });
  }
  return describe(addon);
}

/** Drops a user-added source from the list, with its saved state and its patched copy. */
async function forgetSource(source, id) {
  failures.delete(source);
  const store = await readStore();
  const { [id]: _previous, ...state } = store.state;
  await writeStore({ local: store.local.filter(item => item !== source), state });
  await IOUtils.remove(patchedPath(source), { recursive: true, ignoreAbsent: true });
}

/** Uninstalls an extension. path instead of id forgets a local extension that failed to load. */
export async function removeExtension({ id, path }) {
  const source = path ? nativePath(path) : null;
  const targetId = id ?? [...sources].find(([, origin]) => origin.source === source)?.[0];
  if (!targetId) {
    if (!source) {
      throw new Error("id or path is required");
    }
    await forgetSource(source);
    return { removed: source };
  }
  const addon = await addonById(targetId);
  const origin = sources.get(addon.id);
  if (origin?.bundled) {
    throw new Error(`${addon.name} ships with zen-mods: turn it off instead`);
  }
  const removed = { removed: addon.id, name: addon.name };
  await addon.uninstall();
  if (origin) {
    sources.delete(addon.id);
    await forgetSource(origin.source, addon.id);
  }
  return removed;
}

/** Restarts an extension. A local one is read again from its folder first. */
export async function reloadExtension({ id }) {
  const addon = await addonById(id);
  const origin = sources.get(addon.id);
  if (!origin) {
    await addon.reload();
    return describe(addon);
  }
  return describe(await installSource(origin.source, origin.bundled));
}

/** Asks each extension's update server for a newer version and installs what it finds. */
export async function updateExtensions() {
  const addons = (await lazy.AddonManager.getAddonsByTypes(["extension"])).filter(
    addon => isManaged(addon) && !addon.temporarilyInstalled && addon.permissions & lazy.AddonManager.PERM_CAN_UPGRADE
  );
  const updated = [];
  const check = addon =>
    new Promise(resolve => {
      addon.findUpdates(
        {
          onUpdateAvailable(_addon, install) {
            updated.push({ id: addon.id, name: addon.name, version: install.version });
            install.install();
          },
          onUpdateFinished: resolve,
        },
        lazy.AddonManager.UPDATE_WHEN_USER_REQUESTED
      );
    });
  await Promise.all(addons.map(check));
  return { checked: addons.length, updated };
}

/** Opens an extension's settings, or its page in the add-ons manager when it has none. */
export async function openOptions({ id }) {
  const addon = await addonById(id);
  const win = topWindow();
  if (addon.optionsURL && addon.optionsType === lazy.AddonManager.OPTIONS_TYPE_TAB) {
    win.switchToTabHavingURI(addon.optionsURL, true, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
  } else {
    const view = `addons://detail/${encodeURIComponent(addon.id)}${addon.optionsURL ? "/preferences" : ""}`;
    win.BrowserAddonUI.openAddonsMgr(view);
  }
  return { opened: addon.id };
}

/** Does what a click on the extension's toolbar button does. False when it has no button. */
export async function triggerAction(win, id) {
  const extension = WebExtensionPolicy.getByID(id)?.extension;
  const action = extension && lazy.ExtensionParent.apiManager.global.browserActionFor?.(extension);
  if (!action) {
    return false;
  }
  await action.triggerAction(win);
  return true;
}

export const EXTENSION_COMMANDS = {
  "extensions.list": listExtensions,
  "extensions.set": setExtension,
  "extensions.add": addLocalExtension,
  "extensions.remove": removeExtension,
  "extensions.reload": reloadExtension,
  "extensions.update": updateExtensions,
  "extensions.options": openOptions,
};
