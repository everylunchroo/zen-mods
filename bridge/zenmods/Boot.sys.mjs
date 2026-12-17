/**
 * Entry point for zen-mods. Runs once per Zen process, before any window exists.
 *
 * Preferences (about:config):
 *   zenmods.bridge.enabled   bool    start the local control bridge used by zen-mcp (default true)
 *   zenmods.newtab.url       string  page opened by "new tab"; empty keeps Zen's own behaviour
 *   zenmods.animations.enabled bool  load the animations stylesheet (default true)
 *   zenmods.extensions.enabled bool  load local extensions at startup (default true)
 *   zenmods.extensions.hub.enabled bool  add the Extensions toolbar button and panel (default true)
 *   zenmods.chrome.enabled   bool    enable Google Chrome top tabs, visuals, branding, and Tab Search (default true)
 *   zenmods.chrome.rename-title bool replace "Zen Browser" title suffix with "Google Chrome" (default true)
 *   zenmods.memory.enabled   bool    cap Gecko RAM usage and auto-unload idle background tabs (default true)
 *   zenmods.memory.unload-after-min int minutes before unloading an idle background tab (default 5)
 */

const PREF_BRIDGE = "zenmods.bridge.enabled";
const PREF_NEWTAB = "zenmods.newtab.url";
const PREF_ANIMATIONS = "zenmods.animations.enabled";
const PREF_EXTENSIONS = "zenmods.extensions.enabled";
const PREF_HUB = "zenmods.extensions.hub.enabled";
const PREF_CHROME = "zenmods.chrome.enabled";
const PREF_CHROME_TITLE = "zenmods.chrome.rename-title";
const PREF_MEMORY = "zenmods.memory.enabled";
const PREF_MEMORY_UNLOAD = "zenmods.memory.unload-after-min";
const PREF_ZEN_REPLACE_NEWTAB = "zen.urlbar.replace-newtab";
const DEFAULT_NEWTAB = "https://www.google.com/";
const ANIMATIONS_SHEET = "resource://zenmods/animations/chrome.css";
const BROWSER_WINDOW_TYPE = "navigator:browser";

let booted = false;

function setDefaults() {
  const defaults = Services.prefs.getDefaultBranch("");
  defaults.setBoolPref(PREF_BRIDGE, true);
  defaults.setBoolPref(PREF_ANIMATIONS, true);
  defaults.setBoolPref(PREF_EXTENSIONS, true);
  defaults.setBoolPref(PREF_HUB, true);
  defaults.setBoolPref(PREF_CHROME, true);
  defaults.setBoolPref(PREF_CHROME_TITLE, true);
  defaults.setBoolPref(PREF_MEMORY, true);
  defaults.setIntPref(PREF_MEMORY_UNLOAD, 5);
  defaults.setStringPref(PREF_NEWTAB, DEFAULT_NEWTAB);
}

function applyNewTab() {
  const url = Services.prefs.getStringPref(PREF_NEWTAB, "").trim();
  const { AboutNewTab } = ChromeUtils.importESModule("resource:///modules/AboutNewTab.sys.mjs");
  if (!url) {
    AboutNewTab.resetNewTabURL();
    return;
  }
  // Zen opens a floating address bar instead of a tab unless this is off.
  Services.prefs.getDefaultBranch("").setBoolPref(PREF_ZEN_REPLACE_NEWTAB, false);
  AboutNewTab.newTabURL = url;
}

function sheetUri() {
  return Services.io.newURI(ANIMATIONS_SHEET);
}

export function applyAnimations(win) {
  const utils = win.windowUtils;
  const uri = sheetUri();
  try {
    utils.removeSheet(uri, utils.AUTHOR_SHEET);
  } catch {
    // Not loaded yet.
  }
  if (Services.prefs.getBoolPref(PREF_ANIMATIONS, true)) {
    utils.loadSheet(uri, utils.AUTHOR_SHEET);
  }
}

function forEachBrowserWindow(callback) {
  for (const win of Services.wm.getEnumerator(BROWSER_WINDOW_TYPE)) {
    callback(win);
  }
}

function onWindowReady(win) {
  try {
    applyAnimations(win);
    ChromeUtils.importESModule("resource://zenmods/Motion.sys.mjs").installMotion(win);
  } catch (error) {
    console.error("[zen-mods] animations failed to load", error);
  }
  if (Services.prefs.getBoolPref(PREF_BRIDGE, true)) {
    ChromeUtils.importESModule("resource://zenmods/Bridge.sys.mjs").startBridge();
  }
  if (Services.prefs.getBoolPref(PREF_HUB, true)) {
    try {
      ChromeUtils.importESModule("resource://zenmods/ExtensionsHub.sys.mjs").installHub(win);
    } catch (error) {
      console.error("[zen-mods] extensions panel failed to load", error);
    }
  }
  try {
    ChromeUtils.importESModule("resource://zenmods/ChromeMode.sys.mjs").applyChromeMode(win);
  } catch (error) {
    console.error("[zen-mods] chrome mode failed to load", error);
  }
  try {
    ChromeUtils.importESModule("resource://zenmods/MemorySaver.sys.mjs").installMemorySaver(win);
  } catch (error) {
    console.error("[zen-mods] memory saver failed to load", error);
  }
  if (Services.prefs.getBoolPref(PREF_EXTENSIONS, true)) {
    // Reports its own failures; a broken extension must not stop the rest of zen-mods.
    ChromeUtils.importESModule("resource://zenmods/Extensions.sys.mjs").loadExtensions();
  }
}

export function boot() {
  if (booted) {
    return;
  }
  booted = true;
  setDefaults();
  Services.obs.addObserver(() => {
    try {
      applyNewTab();
    } catch (error) {
      console.error("[zen-mods] new tab override failed", error);
    }
  }, "final-ui-startup");
  Services.obs.addObserver(onWindowReady, "browser-delayed-startup-finished");
  Services.prefs.addObserver(PREF_NEWTAB, applyNewTab);
  Services.prefs.addObserver(PREF_ANIMATIONS, () => forEachBrowserWindow(applyAnimations));
  Services.prefs.addObserver(PREF_CHROME, () => {
    const { applyChromeMode } = ChromeUtils.importESModule("resource://zenmods/ChromeMode.sys.mjs");
    forEachBrowserWindow(applyChromeMode);
  });
}
