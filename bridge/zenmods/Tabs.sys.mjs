/** Shared helpers: the active browser window, stable tab ids, and waiting for a page load. */

const BROWSER_WINDOW_TYPE = "navigator:browser";
const LOAD_TIMEOUT_MS = 30000;

const ids = new WeakMap();
let nextId = 1;

function isMainWindow(win) {
  return Boolean(win?.gBrowser) && !win.closed && !win.document.documentElement.hasAttribute("zen-little-window");
}

/** The most recently used full browser window. Little Zen pop-up windows are used only as a last resort. */
export function topWindow() {
  const recent = Services.wm.getMostRecentWindow(BROWSER_WINDOW_TYPE);
  if (isMainWindow(recent)) {
    return recent;
  }
  const windows = [...Services.wm.getEnumerator(BROWSER_WINDOW_TYPE)];
  const win = windows.find(isMainWindow) ?? windows.find(candidate => candidate.gBrowser);
  if (!win) {
    throw new Error("no Zen browser window is open");
  }
  return win;
}

/** A file path in the form this system's file APIs accept: callers may pass forward slashes. */
export function nativePath(path) {
  const text = String(path);
  return Services.appinfo.OS === "WINNT" ? text.replaceAll("/", "\\") : text;
}

/** A small integer that stays the same for the life of the tab. */
export function tabId(tab) {
  if (!ids.has(tab)) {
    ids.set(tab, nextId++);
  }
  return ids.get(tab);
}

export function tabById(win, id) {
  const tab = win.gBrowser.tabs.find(candidate => ids.get(candidate) === Number(id));
  if (!tab) {
    throw new Error(`no tab with id ${id}; call list_tabs for current ids`);
  }
  return tab;
}

/** The tab named by params.tab, or the selected tab. */
export function targetTab(win, id) {
  return id === undefined || id === null ? win.gBrowser.selectedTab : tabById(win, id);
}

/** Resolves when the top-level document of the browser finishes loading, or after a time limit. */
export function waitForLoad(browser, timeoutMs = LOAD_TIMEOUT_MS) {
  return new Promise(resolve => {
    const { STATE_STOP, STATE_IS_NETWORK } = Ci.nsIWebProgressListener;
    let timer = null;
    const listener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener", "nsISupportsWeakReference"]),
      onStateChange(progress, request, flags) {
        if (progress.isTopLevel && flags & STATE_STOP && flags & STATE_IS_NETWORK) {
          finish(true);
        }
      },
    };
    function finish(loaded) {
      timer.cancel();
      try {
        browser.removeProgressListener(listener);
      } catch {
        // The tab was closed while loading.
      }
      resolve(loaded);
    }
    timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    timer.initWithCallback(() => finish(false), timeoutMs, Ci.nsITimer.TYPE_ONE_SHOT);
    browser.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_STATE_WINDOW);
  });
}
