/**
 * Google Chrome layout, visuals, branding, and toolbar fixes for Zen Browser.
 *
 * Controlled by about:config:
 *   zenmods.chrome.enabled        bool  enable Chrome top tabs, visuals, branding, and Tab Search (default true)
 *   zenmods.chrome.rename-title   bool  replace "Zen Browser" window title suffix with "Google Chrome" (default true)
 */

import { toggleHub } from "resource://zenmods/ExtensionsHub.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  CustomizableUI: "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
});

const XHTML = "http://www.w3.org/1999/xhtml";
const PREF_ENABLED = "zenmods.chrome.enabled";
const PREF_TITLE = "zenmods.chrome.rename-title";
const PREF_SETUP = "zenmods.chrome.setup-version";
const SETUP_VERSION = 1;

const CHROME_SHEET = "resource://zenmods/chrome-mode.css";
const CONTENT_SHEET = "resource://zenmods/chrome-content.css";
const FALLBACK_FAVICON = "resource://zenmods/assets/chrome-logo-70.png";
const ROOT_ATTR = "zenmods-chrome";

const TAB_SEARCH_BTN_ID = "zenmods-tab-search-btn";
const TAB_SEARCH_PANEL_ID = "zenmods-tab-search-panel";
const DRAG_SPACER_ID = "zenmods-chrome-drag-spacer";

/** Window -> cleanup callbacks & state. */
const installed = new WeakMap();
let contentSheetRegistered = false;

function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElementNS(XHTML, tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) {
      continue;
    }
    if (name === "text") {
      node.textContent = value;
    } else {
      node.setAttribute(name, value === true ? "" : value);
    }
  }
  node.append(...children.filter(Boolean));
  return node;
}

function registerContentSheet(enable) {
  const sss = Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);
  const uri = Services.io.newURI(CONTENT_SHEET);
  const loaded = sss.sheetRegistered(uri, sss.USER_SHEET);
  if (enable && !loaded) {
    sss.loadAndRegisterSheet(uri, sss.USER_SHEET);
    contentSheetRegistered = true;
  } else if (!enable && loaded) {
    sss.unregisterSheet(uri, sss.USER_SHEET);
    contentSheetRegistered = false;
  }
}

function applyOneTimeDefaults() {
  if (Services.prefs.getIntPref(PREF_SETUP, 0) >= SETUP_VERSION) {
    return;
  }
  // Chrome-like omnibox & tab previews; user can still override in about:config later.
  Services.prefs.setStringPref("zen.urlbar.behavior", "normal");
  Services.prefs.setBoolPref("browser.tabs.hoverPreview.enabled", true);
  Services.prefs.setBoolPref("browser.tabs.hoverPreview.showThumbnails", false);
  Services.prefs.setBoolPref("browser.urlbar.trimURLs", true);
  Services.prefs.setBoolPref("browser.download.autohideButton", false);
  Services.prefs.setBoolPref("zen.view.use-single-toolbar", false);
  Services.prefs.setBoolPref("zen.view.show-newtab-button-top", false);

  // Arrange Chrome toolbar buttons: pinned extensions -> Extensions puzzle -> Downloads -> Profile -> 3-dot Menu.
  const { AREA_NAVBAR } = lazy.CustomizableUI;
  try {
    const navIds = lazy.CustomizableUI.getWidgetIdsInArea(AREA_NAVBAR);
    for (const spring of ["customizableui-special-spring1", "customizableui-special-spring2"]) {
      if (navIds.includes(spring)) {
        lazy.CustomizableUI.removeWidgetFromArea(spring);
      }
    }
    // Move any pinned extension buttons placed after zenmods-extensions-button to right before it.
    const updatedNav = lazy.CustomizableUI.getWidgetIdsInArea(AREA_NAVBAR);
    let hubPos = updatedNav.indexOf("zenmods-extensions-button");
    if (hubPos >= 0) {
      const trailingExts = updatedNav.slice(hubPos + 1).filter(id => id.endsWith("-browser-action"));
      for (const id of trailingExts) {
        lazy.CustomizableUI.moveWidgetWithinArea(id, hubPos);
        hubPos++;
      }
    }
    const afterHub = lazy.CustomizableUI.getWidgetIdsInArea(AREA_NAVBAR);
    let insertAt = afterHub.indexOf("zenmods-extensions-button");
    insertAt = insertAt >= 0 ? insertAt + 1 : afterHub.length;
    for (const id of ["downloads-button", "fxa-toolbar-menu-button"]) {
      if (!lazy.CustomizableUI.getPlacementOfWidget(id)) {
        lazy.CustomizableUI.addWidgetToArea(id, AREA_NAVBAR, insertAt++);
      }
    }
  } catch (error) {
    console.error("[zen-mods] chrome toolbar setup failed", error);
  }
  Services.prefs.setIntPref(PREF_SETUP, SETUP_VERSION);
}

function setHorizontalOrient(doc, horizontal) {
  const value = horizontal ? "horizontal" : "vertical";
  const targets = [
    doc.getElementById("tabbrowser-tabs"),
    doc.getElementById("tabbrowser-arrowscrollbox"),
    ...doc.querySelectorAll(".workspace-arrowscrollbox"),
  ];
  for (const node of targets) {
    if (node && node.getAttribute("orient") !== value) {
      node.setAttribute("orient", value);
    }
  }
}

function hostOf(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.host : url;
  } catch {
    return url || "";
  }
}

function realTabs(win) {
  return [...win.gBrowser.tabs].filter(
    tab => !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab")
  );
}

/** Builds Chrome's Tab Search popup (Open Tabs + Recently Closed, live filter, keyboard nav). */
function buildTabSearch(win, state) {
  const doc = win.document;
  const panel = doc.createXULElement("panel");
  panel.id = TAB_SEARCH_PANEL_ID;
  panel.setAttribute("type", "arrow");
  panel.setAttribute("orient", "vertical");

  const input = el(doc, "input", {
    class: "zmc-ts-input",
    type: "search",
    placeholder: "Search tabs",
    "aria-label": "Search tabs",
  });
  const list = el(doc, "div", { class: "zmc-ts-list" });
  const empty = el(doc, "p", { class: "zmc-ts-empty", text: "No matching tabs.", hidden: true });
  panel.append(
    el(doc, "div", { class: "zmc-ts" }, [
      el(doc, "div", { class: "zmc-ts-head" }, [input]),
      list,
      empty,
    ])
  );

  let hiddenAt = 0;
  let openItems = [];

  function visibleRows() {
    return [...list.querySelectorAll(".zmc-ts-row:not([hidden])")];
  }

  function setSelected(rows, index) {
    rows.forEach((row, i) => row.toggleAttribute("data-selected", i === index));
    rows[index]?.scrollIntoView({ block: "nearest" });
  }

  function applyFilter() {
    const query = input.value.trim().toLowerCase();
    for (const row of list.querySelectorAll(".zmc-ts-row")) {
      const hay = row.dataset.hay || "";
      row.hidden = Boolean(query) && !hay.includes(query);
    }
    let visible = 0;
    for (const section of list.querySelectorAll(".zmc-ts-section")) {
      const shown = section.querySelectorAll(".zmc-ts-row:not([hidden])").length;
      section.hidden = shown === 0;
      visible += shown;
    }
    empty.hidden = visible > 0;
    setSelected(visibleRows(), 0);
  }

  function makeRow({ icon, title, subtitle, active, kind, idx, tab }) {
    const img = el(doc, "img", {
      class: "zmc-ts-icon",
      src: icon || FALLBACK_FAVICON,
      alt: "",
      width: "16",
      height: "16",
    });
    const text = el(doc, "div", { class: "zmc-ts-text" }, [
      el(doc, "span", { class: "zmc-ts-title", text: title || "New Tab" }),
      subtitle && el(doc, "span", { class: "zmc-ts-sub", text: subtitle }),
    ]);
    const main = el(doc, "button", { class: "zmc-ts-main", type: "button", "data-act": kind, "data-idx": String(idx) }, [
      img,
      text,
    ]);
    const closeBtn =
      kind === "tab"
        ? el(doc, "button", {
            class: "zmc-ts-close",
            type: "button",
            "data-act": "close",
            "data-idx": String(idx),
            title: "Close tab",
            "aria-label": "Close tab",
            text: "×",
          })
        : null;
    const row = el(
      doc,
      "div",
      {
        class: "zmc-ts-row",
        "data-active": active,
        "data-hay": `${title || ""} ${subtitle || ""}`.toLowerCase(),
      },
      [main, closeBtn]
    );
    if (tab) {
      openItems[idx] = tab;
    }
    return row;
  }

  function render() {
    openItems = [];
    const tabs = realTabs(win);
    const activeTab = win.gBrowser.selectedTab;
    const openRows = tabs.map((tab, idx) =>
      makeRow({
        icon: tab.getAttribute("image") || FALLBACK_FAVICON,
        title: tab.label,
        subtitle: hostOf(tab.linkedBrowser?.currentURI?.spec || ""),
        active: tab === activeTab,
        kind: "tab",
        idx,
        tab,
      })
    );

    const sections = [];
    if (openRows.length) {
      sections.push(
        el(doc, "section", { class: "zmc-ts-section" }, [
          el(doc, "h2", { class: "zmc-ts-heading", text: `Open tabs (${openRows.length})` }),
          ...openRows,
        ])
      );
    }

    const closed = win.SessionStore?.getClosedTabDataForWindow?.(win) ?? [];
    if (closed.length) {
      const closedRows = closed.slice(0, 12).map((entry, idx) => {
        const url = entry.state?.entries?.at(-1)?.url || "";
        return makeRow({
          icon: entry.image || FALLBACK_FAVICON,
          title: entry.title || url,
          subtitle: hostOf(url),
          active: false,
          kind: "closed",
          idx,
        });
      });
      sections.push(
        el(doc, "section", { class: "zmc-ts-section" }, [
          el(doc, "h2", { class: "zmc-ts-heading", text: "Recently closed" }),
          ...closedRows,
        ])
      );
    }
    list.replaceChildren(...sections);
    applyFilter();
  }

  function activateButton(target) {
    const act = target.dataset.act;
    const idx = Number(target.dataset.idx);
    if (act === "tab") {
      const tab = openItems[idx];
      if (tab && tab.isConnected) {
        const ws = tab.getAttribute("zen-workspace-id");
        if (ws && !tab.hasAttribute("zen-essential") && ws !== win.gZenWorkspaces?.activeWorkspace) {
          win.gZenWorkspaces.changeWorkspaceWithID(ws);
        }
        win.gBrowser.selectedTab = tab;
      }
      panel.hidePopup();
    } else if (act === "close") {
      const tab = openItems[idx];
      if (tab && tab.isConnected) {
        win.gBrowser.removeTab(tab, { animate: true });
        render();
      }
    } else if (act === "closed") {
      win.SessionStore?.undoCloseTab?.(win, idx);
      panel.hidePopup();
    }
  }

  panel.addEventListener("click", event => {
    const btn = event.target.closest?.("[data-act]");
    if (btn) {
      activateButton(btn);
    }
  });

  list.addEventListener(
    "error",
    event => {
      if (event.target.classList?.contains("zmc-ts-icon") && event.target.src !== FALLBACK_FAVICON) {
        event.target.src = FALLBACK_FAVICON;
      }
    },
    true
  );

  input.addEventListener("input", applyFilter);
  input.addEventListener("keydown", event => {
    const rows = visibleRows();
    if (!rows.length) {
      return;
    }
    const current = Math.max(0, rows.findIndex(r => r.hasAttribute("data-selected")));
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelected(rows, (current + 1) % rows.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelected(rows, (current - 1 + rows.length) % rows.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const btn = rows[current]?.querySelector(".zmc-ts-main");
      if (btn) {
        activateButton(btn);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      panel.hidePopup();
    }
  });

  panel.addEventListener("popupshown", () => {
    input.value = "";
    applyFilter();
    input.focus();
  });
  panel.addEventListener("popuphidden", () => {
    hiddenAt = Date.now();
    doc.getElementById(TAB_SEARCH_BTN_ID)?.removeAttribute("open");
  });

  doc.getElementById("mainPopupSet")?.append(panel);

  const btn = doc.createXULElement("toolbarbutton");
  btn.id = TAB_SEARCH_BTN_ID;
  btn.className = "toolbarbutton-1 chromeclass-toolbar-additional";
  btn.setAttribute("label", "Search tabs");
  btn.setAttribute("tooltiptext", "Search tabs (Ctrl+Shift+A)");

  function toggleTabSearch() {
    if (panel.state === "open" || panel.state === "showing") {
      panel.hidePopup();
      return;
    }
    if (Date.now() - hiddenAt < 220) {
      return;
    }
    render();
    btn.setAttribute("open", "true");
    panel.openPopup(btn, "after_start", 0, 4, false, false);
  }

  btn.addEventListener("command", toggleTabSearch);
  const toolbox = doc.getElementById("navigator-toolbox");
  toolbox?.prepend(btn);

  // Intercept Ctrl+Shift+A (Browser:SearchTabs) to open Chrome Tab Search.
  const searchKey = doc.getElementById("key_searchTabs");
  const keyListener = event => {
    event.preventDefault();
    event.stopPropagation();
    toggleTabSearch();
  };
  searchKey?.addEventListener("command", keyListener, true);

  state.cleanups.push(() => {
    searchKey?.removeEventListener("command", keyListener, true);
    btn.remove();
    panel.remove();
  });
}

/** Wires the Bookmark Star inside the omnibox (Zen hides it and strips its click listener). */
function wireBookmarkStar(win, state) {
  const doc = win.document;
  const starBox = doc.getElementById("star-button-box");
  if (!starBox) {
    return;
  }
  const onClick = event => {
    if (event.button === 0) {
      event.stopPropagation();
      win.BookmarkingUI?.onStarCommand(event);
    }
  };
  const onKey = event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      win.BookmarkingUI?.onStarCommand(event);
    }
  };
  starBox.addEventListener("click", onClick);
  starBox.addEventListener("keydown", onKey);

  const syncStar = () => {
    try {
      win.BookmarkingUI?.updateStarState();
    } catch {
      // Tab may be closing or internal about: page.
    }
  };
  const tabContainer = win.gBrowser?.tabContainer;
  tabContainer?.addEventListener("TabSelect", syncStar);
  const progressListener = {
    onLocationChange() {
      syncStar();
    },
  };
  win.gBrowser?.addProgressListener(progressListener);
  syncStar();

  state.cleanups.push(() => {
    starBox.removeEventListener("click", onClick);
    starBox.removeEventListener("keydown", onKey);
    tabContainer?.removeEventListener("TabSelect", syncStar);
    try {
      win.gBrowser?.removeProgressListener(progressListener);
    } catch {
      // Window unloading.
    }
  });
}

/** Moves Windows caption buttons (-, [], X) from #nav-bar to top-right of the tab strip. */
function moveCaptionButtons(win, state) {
  const doc = win.document;
  const toolbox = doc.getElementById("navigator-toolbox");
  const navBar = doc.getElementById("nav-bar");
  const captionBox = doc.querySelector("#nav-bar .titlebar-buttonbox-container") ?? doc.querySelector(".titlebar-buttonbox-container");
  if (!toolbox || !captionBox) {
    return;
  }
  const originalParent = captionBox.parentElement;
  const spacer = doc.createXULElement("spacer");
  spacer.id = DRAG_SPACER_ID;
  toolbox.append(spacer, captionBox);

  state.cleanups.push(() => {
    spacer.remove();
    if (originalParent && originalParent.isConnected) {
      originalParent.append(captionBox);
    } else if (navBar) {
      navBar.append(captionBox);
    }
  });
}

/** Ensures the native unified-extensions button opens our Extensions panel if ever clicked. */
function wireUnifiedExtensionsFallback(win, state) {
  const ueBtn = win.document.getElementById("unified-extensions-button");
  if (!ueBtn) {
    return;
  }
  const handler = event => {
    event.preventDefault();
    event.stopPropagation();
    toggleHub(win);
  };
  ueBtn.addEventListener("command", handler, true);
  state.cleanups.push(() => ueBtn.removeEventListener("command", handler, true));
}

/** Replaces the "Zen Browser" window title suffix with "Google Chrome". */
function wireTitleBranding(win, state) {
  const doc = win.document;
  const rewrite = () => {
    if (!Services.prefs.getBoolPref(PREF_TITLE, true)) {
      return;
    }
    const title = doc.title;
    if (!title) {
      return;
    }
    if (title === "Zen Browser" || title === "Zen") {
      doc.title = "Google Chrome";
    } else if (title.endsWith(" — Zen Browser")) {
      doc.title = title.slice(0, -" — Zen Browser".length) + " - Google Chrome";
    } else if (title.endsWith(" - Zen Browser")) {
      doc.title = title.slice(0, -" - Zen Browser".length) + " - Google Chrome";
    }
  };

  const titleEl = doc.querySelector("title") ?? doc.documentElement;
  const observer = new win.MutationObserver(rewrite);
  observer.observe(titleEl, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["title"] });
  win.gBrowser?.tabContainer?.addEventListener("TabSelect", rewrite);
  win.gBrowser?.tabContainer?.addEventListener("TabAttrModified", rewrite);
  rewrite();

  state.cleanups.push(() => {
    observer.disconnect();
    win.gBrowser?.tabContainer?.removeEventListener("TabSelect", rewrite);
    win.gBrowser?.tabContainer?.removeEventListener("TabAttrModified", rewrite);
  });
}

/** Translates vertical wheel scrolling over the horizontal tab strip into horizontal scroll. */
function wireHorizontalWheel(win, state) {
  const tabsToolbar = win.document.getElementById("TabsToolbar");
  if (!tabsToolbar) {
    return;
  }
  const onWheel = event => {
    if (event.deltaY === 0 || event.ctrlKey || event.shiftKey) {
      return;
    }
    const scrollbox =
      win.document.querySelector("zen-workspace[active='true'] .workspace-arrowscrollbox")?.scrollbox ??
      win.document.getElementById("tabbrowser-arrowscrollbox")?.scrollbox;
    if (!scrollbox || scrollbox.scrollWidth <= scrollbox.clientWidth) {
      return;
    }
    scrollbox.scrollLeft += event.deltaY * 1.5;
    event.preventDefault();
  };
  tabsToolbar.addEventListener("wheel", onWheel, { passive: false });
  state.cleanups.push(() => tabsToolbar.removeEventListener("wheel", onWheel));
}

function sheetUri() {
  return Services.io.newURI(CHROME_SHEET);
}

/** Removes Chrome mode from a window cleanly. */
export function removeChromeMode(win) {
  const state = installed.get(win);
  if (!state) {
    return;
  }
  installed.delete(win);
  for (const cleanup of state.cleanups.reverse()) {
    try {
      cleanup();
    } catch (error) {
      console.error("[zen-mods] chrome mode cleanup error", error);
    }
  }
  win.document.documentElement.removeAttribute(ROOT_ATTR);
  setHorizontalOrient(win.document, false);
  try {
    win.windowUtils.removeSheet(sheetUri(), win.windowUtils.AUTHOR_SHEET);
  } catch {
    // Already removed.
  }
}

/** Installs or removes Chrome mode in one browser window based on zenmods.chrome.enabled. */
export function applyChromeMode(win) {
  const enabled = Services.prefs.getBoolPref(PREF_ENABLED, true);
  registerContentSheet(enabled);

  if (!enabled) {
    removeChromeMode(win);
    return;
  }

  applyOneTimeDefaults();

  const utils = win.windowUtils;
  const uri = sheetUri();
  try {
    utils.removeSheet(uri, utils.AUTHOR_SHEET);
  } catch {
    // Not loaded yet.
  }
  utils.loadSheet(uri, utils.AUTHOR_SHEET);

  if (installed.has(win)) {
    setHorizontalOrient(win.document, true);
    return;
  }

  const state = { cleanups: [] };
  installed.set(win, state);

  const doc = win.document;
  doc.documentElement.setAttribute(ROOT_ATTR, "true");
  setHorizontalOrient(doc, true);

  // Re-apply horizontal orient if Zen dynamically creates/switches workspaces or resets orient.
  const tabsEl = doc.getElementById("tabbrowser-tabs");
  if (tabsEl) {
    const orientObserver = new win.MutationObserver(() => setHorizontalOrient(doc, true));
    orientObserver.observe(tabsEl, {
      attributes: true,
      attributeFilter: ["orient"],
      subtree: true,
      childList: true,
    });
    state.cleanups.push(() => orientObserver.disconnect());
  }

  moveCaptionButtons(win, state);
  buildTabSearch(win, state);
  wireBookmarkStar(win, state);
  wireUnifiedExtensionsFallback(win, state);
  wireTitleBranding(win, state);
  wireHorizontalWheel(win, state);

  win.addEventListener("unload", () => removeChromeMode(win), { once: true });
}
