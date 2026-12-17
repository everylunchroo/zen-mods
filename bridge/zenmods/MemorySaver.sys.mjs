/**
 * Memory Saver for Zen Browser:
 *   - Caps Gecko/WebRender/JS/image/BFCache/prelaunch memory footprints (about:config prefs).
 *   - Automatically unloads idle background tabs (like Chrome Memory Saver) and triggers
 *     Gecko memory minimization so freed RAM returns to Windows promptly.
 *
 * Preferences (about:config):
 *   zenmods.memory.enabled          bool  enable Memory Saver prefs + idle tab unloader (default true)
 *   zenmods.memory.unload-after-min int   minutes of inactivity before unloading a background tab (default 5; 0 disables)
 */

const PREF_ENABLED = "zenmods.memory.enabled";
const PREF_UNLOAD_MIN = "zenmods.memory.unload-after-min";
const PREF_APPLIED = "zenmods.memory.prefs-version";
const PREFS_VERSION = 1;
const CHECK_INTERVAL_MS = 60_000;
const STARTUP_MINIMIZE_DELAY_MS = 20_000;
const MINIMIZE_COOLDOWN_MS = 120_000;

/** Low-RAM Gecko defaults applied once while keeping browsing responsive. */
const LOW_RAM_PREFS = [
  // Stop spawning a 16 MB cld-worker.js translation worker in every content process.
  ["browser.translations.enable", false],
  // Stop keeping 3 idle 20 MB preallocated content processes alive.
  ["dom.ipc.processPrelaunch.enabled", false],
  ["dom.ipc.processPrelaunch.fission.number", 0],
  // Limit per-origin content process fan-out.
  ["dom.ipc.processCount", 4],
  ["dom.ipc.processCount.webIsolated", 1],
  // Cap RAM cache & BFCache (defaults are unbounded -1).
  ["browser.cache.memory.capacity", 32768],
  ["browser.cache.memory.max_entry_size", 2048],
  ["browser.sessionhistory.max_total_viewers", 1],
  // Cap uncompressed image surface cache (default ~2 GB -> 128 MB) & expire sooner.
  ["image.mem.surfacecache.max_size_kb", 131072],
  ["image.mem.surfacecache.min_expiration_ms", 15000],
  ["image.mem.shared.unmap.min_expiration_ms", 15000],
  // Trim WebRender GPU surface pool & triple-buffering memory.
  ["gfx.webrender.compositor.surface-pool-size", 6],
  ["gfx.webrender.triple-buffering.enabled", false],
  // Keep hover preview cards (title+URL) without storing live tab thumbnail bitmaps.
  ["browser.tabs.hoverPreview.showThumbnails", false],
  // More aggressive SpiderMonkey GC & smaller nursery (64 MB -> 16 MB per process).
  ["javascript.options.mem.gc_balanced_heap_limits", true],
  ["javascript.options.mem.nursery.max_kb", 16384],
  ["javascript.options.mem.gc_high_frequency_large_heap_growth", 115],
  ["javascript.options.mem.gc_low_frequency_heap_growth", 115],
  // Disable unused smart tab-grouping ML & relax sessionstore write churn.
  ["browser.tabs.groups.smart.enabled", false],
  ["browser.sessionstore.interval", 60000],
  // Let Firefox's own low-memory unloader react earlier too.
  ["browser.tabs.unloadOnLowMemory", true],
  ["browser.tabs.min_inactive_duration_before_unload", 300000],
];

/** Pure predicate so node --test can verify tab-unload safety rules without Gecko. */
export function shouldUnloadTab(info, nowMs, thresholdMs) {
  if (thresholdMs <= 0) {
    return false;
  }
  if (info.selected || info.pending || info.empty || info.glance || info.pinned || info.essential) {
    return false;
  }
  if (info.soundPlaying || info.sharing || info.pictureInPicture) {
    return false;
  }
  if (info.url && (info.url.startsWith("about:") || info.url.startsWith("chrome:"))) {
    return false;
  }
  return nowMs - info.lastActiveMs >= thresholdMs;
}

const lastActive = new WeakMap();
const timers = new WeakMap();
let lastMinimizeMs = 0;

function applyPrefs() {
  if (Services.prefs.getIntPref(PREF_APPLIED, 0) >= PREFS_VERSION) {
    return;
  }
  for (const [key, value] of LOW_RAM_PREFS) {
    try {
      if (typeof value === "boolean") {
        Services.prefs.setBoolPref(key, value);
      } else if (Number.isInteger(value)) {
        Services.prefs.setIntPref(key, value);
      } else if (typeof value === "string") {
        Services.prefs.setStringPref(key, value);
      }
    } catch (error) {
      console.error(`[zen-mods] memory pref ${key} failed`, error);
    }
  }
  Services.prefs.setIntPref(PREF_APPLIED, PREFS_VERSION);
}

function minimizeMemory() {
  const now = Date.now();
  if (now - lastMinimizeMs < MINIMIZE_COOLDOWN_MS) {
    return;
  }
  lastMinimizeMs = now;
  try {
    const mgr = Cc["@mozilla.org/memory-reporter-manager;1"].getService(Ci.nsIMemoryReporterManager);
    mgr.minimizeMemoryUsage(() => {});
  } catch (error) {
    console.error("[zen-mods] minimizeMemoryUsage failed", error);
  }
}

function describeForUnload(tab, now) {
  const last = lastActive.get(tab) ?? tab.lastAccessed ?? now;
  return {
    selected: tab.selected,
    pending: tab.hasAttribute("pending"),
    empty: tab.hasAttribute("zen-empty-tab"),
    glance: tab.hasAttribute("zen-glance-tab"),
    pinned: tab.pinned,
    essential: tab.hasAttribute("zen-essential"),
    soundPlaying: tab.hasAttribute("soundplaying"),
    sharing: Boolean(tab.hasAttribute("sharing")),
    pictureInPicture: tab.hasAttribute("pictureinpicture"),
    url: tab.linkedBrowser?.currentURI?.spec ?? "",
    lastActiveMs: last,
  };
}

/** Unloads every eligible idle background tab in one window. Returns count unloaded. */
export function sweepWindow(win, forceAllInactive = false) {
  if (!win?.gBrowser || win.closed) {
    return 0;
  }
  const minutes = Services.prefs.getIntPref(PREF_UNLOAD_MIN, 5);
  const thresholdMs = forceAllInactive ? 1 : minutes * 60_000;
  const now = Date.now();
  let unloaded = 0;

  for (const tab of [...win.gBrowser.tabs]) {
    if (!lastActive.has(tab)) {
      lastActive.set(tab, tab.selected ? now : (tab.lastAccessed || now));
    }
    const info = describeForUnload(tab, now);
    if (forceAllInactive && !info.selected) {
      info.lastActiveMs = 0;
    }
    if (shouldUnloadTab(info, now, thresholdMs)) {
      try {
        win.gBrowser.discardBrowser(tab, true);
        unloaded++;
      } catch (error) {
        console.error("[zen-mods] discardBrowser failed", error);
      }
    }
  }
  if (unloaded > 0) {
    win.setTimeout(minimizeMemory, 1500);
  }
  return unloaded;
}

/** Installs Memory Saver in one browser window. Safe to call once per window. */
export function installMemorySaver(win) {
  if (!Services.prefs.getBoolPref(PREF_ENABLED, true)) {
    return;
  }
  applyPrefs();
  if (timers.has(win)) {
    return;
  }
  const now = Date.now();
  for (const tab of win.gBrowser.tabs) {
    lastActive.set(tab, tab.selected ? now : (tab.lastAccessed || now));
  }

  const onSelect = event => {
    const t = Date.now();
    if (event.detail?.previousTab) {
      lastActive.set(event.detail.previousTab, t);
    }
    if (event.target) {
      lastActive.set(event.target, t);
    }
  };
  win.gBrowser.tabContainer.addEventListener("TabSelect", onSelect);

  const id = win.setInterval(() => {
    if (Services.prefs.getBoolPref(PREF_ENABLED, true)) {
      sweepWindow(win, false);
    }
  }, CHECK_INTERVAL_MS);
  timers.set(win, id);

  // Reclaim temporary startup JS/filter-list compilation garbage once extensions settle.
  const startupTimer = win.setTimeout(() => {
    if (Services.prefs.getBoolPref(PREF_ENABLED, true)) {
      minimizeMemory();
    }
  }, STARTUP_MINIMIZE_DELAY_MS);

  win.addEventListener(
    "unload",
    () => {
      win.clearInterval(id);
      win.clearTimeout(startupTimer);
      timers.delete(win);
      win.gBrowser?.tabContainer?.removeEventListener("TabSelect", onSelect);
    },
    { once: true }
  );
}
