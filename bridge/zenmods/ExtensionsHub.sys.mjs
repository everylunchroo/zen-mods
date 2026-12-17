/**
 * The Extensions panel: one toolbar button (or Alt+Shift+E) that lists every extension with a
 * filter, an on/off switch, pin to toolbar, settings, details and removal, and adds local
 * extensions from a folder or file. All the work is done by Extensions.sys.mjs; this file is the
 * interface only. The panel is built the first time a window opens it.
 */

import {
  addLocalExtension,
  listExtensions,
  openOptions,
  reloadExtension,
  removeExtension,
  setExtension,
  triggerAction,
  updateExtensions,
} from "resource://zenmods/Extensions.sys.mjs";
import { topWindow } from "resource://zenmods/Tabs.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  CustomizableUI: "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
});

const XHTML = "http://www.w3.org/1999/xhtml";
const BUTTON_ID = "zenmods-extensions-button";
const PANEL_ID = "zenmods-extensions-panel";
const KEYSET_ID = "zenmods-keyset";
const SHORTCUT = { key: "E", modifiers: "alt,shift", label: "Alt+Shift+E" };
const SHEET = "resource://zenmods/hub.css";
const FALLBACK_ICON = "chrome://mozapps/skin/extensions/extensionGeneric.svg";
const STORE_URL = "https://addons.mozilla.org/firefox/extensions/";
const MANAGER_VIEW = "addons://list/extension";
const CONFIRM_MS = 3000;
const MAX_LISTED_PERMISSIONS = 14;
const FALLBACK_OFFSET = { right: 440, top: 72 };
const SECTIONS = [
  { title: "Pinned to toolbar", match: item => item.enabled && item.pinned },
  { title: "On", match: item => item.enabled && !item.pinned },
  { title: "Off", match: item => !item.enabled },
];

/** Window -> { panel, list, count, filter, status, items, expanded }. */
const hubs = new WeakMap();
let widgetReady = false;

function el(doc, tag, attributes = {}, children = []) {
  const node = doc.createElementNS(XHTML, tag);
  for (const [name, value] of Object.entries(attributes)) {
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

function tool(doc, act, label, extra = {}) {
  return el(doc, "button", { class: "zm-tool", type: "button", "data-act": act, title: label, "aria-label": label, ...extra });
}

function details(doc, item) {
  const grants = [...item.permissions, ...item.sites];
  const listed = grants.slice(0, MAX_LISTED_PERMISSIONS).join(", ");
  const more = grants.length > MAX_LISTED_PERMISSIONS ? ` and ${grants.length - MAX_LISTED_PERMISSIONS} more` : "";
  const privateBox = el(doc, "input", { type: "checkbox", "data-act": "private" });
  privateBox.checked = item.privateBrowsing;
  return el(doc, "div", { class: "zm-details" }, [
    item.description && el(doc, "p", { class: "zm-description", text: item.description }),
    el(doc, "p", { class: "zm-fact", text: grants.length ? `Can use: ${listed}${more}` : "Asks for no permissions" }),
    item.source && el(doc, "p", { class: "zm-fact zm-path", text: item.source, title: item.source }),
    item.canChangePrivateBrowsing && el(doc, "label", { class: "zm-check" }, [privateBox, "Run in private windows"]),
    item.bundled
      ? el(doc, "p", { class: "zm-fact", text: "Ships with zen-mods. Turn it off to hide it." })
      : el(doc, "button", { class: "zm-danger", type: "button", "data-act": "remove", text: "Remove" }),
  ]);
}

function row(doc, item, expanded) {
  const opens = item.enabled && item.hasButton;
  const main = el(doc, "button", { class: "zm-main", type: "button", "data-act": "open", title: opens ? `Open ${item.name}` : `${item.name} settings` }, [
    el(doc, "img", { class: "zm-icon", src: item.icon ?? FALLBACK_ICON, alt: "", width: "20", height: "20" }),
    el(doc, "span", { class: "zm-name", text: item.name }),
    el(doc, "span", { class: "zm-meta", text: [item.version, item.local && "local"].filter(Boolean).join(" · ") }),
  ]);
  const tools = el(doc, "div", { class: "zm-tools" }, [
    item.hasButton && tool(doc, "pin", item.pinned ? "Unpin from toolbar" : "Pin to toolbar", { "aria-pressed": String(item.pinned) }),
    item.local && tool(doc, "reload", "Reload from its folder"),
    tool(doc, "options", "Settings"),
    tool(doc, "more", "Details", { "aria-expanded": String(expanded) }),
  ]);
  const input = el(doc, "input", { type: "checkbox", role: "switch", "data-act": "toggle", "aria-label": `${item.name} on` });
  input.checked = item.enabled;
  const toggle = el(doc, "label", { class: "zm-switch", title: item.enabled ? "Turn off" : "Turn on" }, [input, el(doc, "span", { class: "zm-knob" })]);
  return el(doc, "li", { class: "zm-row", "data-id": item.id, "data-name": item.name.toLowerCase(), "data-off": !item.enabled }, [
    main,
    tools,
    toggle,
    expanded && details(doc, item),
  ]);
}

function failedRow(doc, { source, error }) {
  return el(doc, "li", { class: "zm-row zm-failed", "data-name": source.toLowerCase(), "data-source": source }, [
    el(doc, "div", { class: "zm-main" }, [
      el(doc, "span", { class: "zm-name zm-path", text: source, title: source }),
      el(doc, "span", { class: "zm-meta", text: error }),
    ]),
    el(doc, "button", { class: "zm-danger", type: "button", "data-act": "forget", text: "Forget" }),
  ]);
}

function section(doc, title, rows) {
  return el(doc, "section", { class: "zm-section" }, [
    el(doc, "h2", { class: "zm-section-title", text: `${title} · ${rows.length}` }),
    el(doc, "ul", { class: "zm-rows" }, rows),
  ]);
}

function applyFilter(hub) {
  const query = hub.filter.value.trim().toLowerCase();
  for (const item of hub.list.querySelectorAll(".zm-row")) {
    item.hidden = Boolean(query) && !item.dataset.name.includes(query);
  }
  let visible = 0;
  for (const group of hub.list.querySelectorAll(".zm-section")) {
    const shown = group.querySelectorAll(".zm-row:not([hidden])").length;
    group.hidden = shown === 0;
    visible += shown;
  }
  hub.empty.hidden = visible > 0;
}

async function refresh(win) {
  const hub = hubs.get(win);
  const doc = win.document;
  const { extensions, failed } = await listExtensions();
  hub.items = new Map(extensions.map(item => [item.id, item]));
  const groups = SECTIONS.map(({ title, match }) => ({ title, items: extensions.filter(match) }))
    .filter(group => group.items.length)
    .map(group => section(doc, group.title, group.items.map(item => row(doc, item, item.id === hub.expanded))));
  if (failed.length) {
    groups.push(section(doc, "Could not load", failed.map(entry => failedRow(doc, entry))));
  }
  hub.list.replaceChildren(...groups);
  hub.count.textContent = `${extensions.filter(item => item.enabled).length} on · ${extensions.length} installed`;
  applyFilter(hub);
}

function say(hub, message, failed = false) {
  hub.status.textContent = message ?? "";
  hub.status.toggleAttribute("data-error", failed);
}

function pick(win, folder) {
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
  const mode = folder ? Ci.nsIFilePicker.modeGetFolder : Ci.nsIFilePicker.modeOpen;
  picker.init(win.browsingContext, folder ? "Choose an extension folder" : "Choose an extension file", mode);
  if (!folder) {
    picker.appendFilter("Extensions (.xpi, .zip)", "*.xpi; *.zip");
  }
  return new Promise(resolve => {
    picker.open(result => resolve(result === Ci.nsIFilePicker.returnOK ? picker.file.path : null));
  });
}

async function addFromPicker(win, folder) {
  const path = await pick(win, folder);
  if (!path) {
    return null;
  }
  // The file dialog closed the panel; the result is shown when it opens again.
  const outcome = await addLocalExtension({ path }).then(
    item => ({ message: `${item.name} added` }),
    error => ({ message: error.message, failed: true })
  );
  await openHub(win);
  say(hubs.get(win), outcome.message, outcome.failed);
  return null;
}

function openTab(win, url) {
  hubs.get(win).panel.hidePopup();
  win.openTrustedLinkIn(url, "tab");
  return null;
}

/** Confirms on the second click: the first one arms the button for a few seconds. */
function confirmed(win, button, question) {
  if (button.dataset.armed === "true") {
    return true;
  }
  const label = button.textContent;
  button.dataset.armed = "true";
  button.textContent = question;
  win.setTimeout(() => {
    button.dataset.armed = "false";
    button.textContent = label;
  }, CONFIRM_MS);
  return false;
}

/** Each action returns the message to show after the list is drawn again, or null for no redraw. */
const ACTIONS = {
  async open({ win, hub, item }) {
    hub.panel.hidePopup();
    // Let the hub panel finish closing and keep window focus before browserAction.openPopup checks activeWindow.
    await new Promise(resolve => win.setTimeout(resolve, 60));
    win.focus();
    if (!(item.enabled && item.hasButton && (await triggerAction(win, item.id)))) {
      await openOptions({ id: item.id });
    }
    return null;
  },
  async options({ hub, item }) {
    hub.panel.hidePopup();
    await openOptions({ id: item.id });
    return null;
  },
  async pin({ item }) {
    await setExtension({ id: item.id, pinned: !item.pinned });
    return item.pinned ? `${item.name} unpinned` : `${item.name} pinned to the toolbar`;
  },
  async toggle({ item }) {
    await setExtension({ id: item.id, enabled: !item.enabled });
    return `${item.name} turned ${item.enabled ? "off" : "on"}`;
  },
  async private({ item }) {
    await setExtension({ id: item.id, privateBrowsing: !item.privateBrowsing });
    return `${item.name} ${item.privateBrowsing ? "no longer runs" : "now runs"} in private windows`;
  },
  async reload({ item }) {
    await reloadExtension({ id: item.id });
    return `${item.name} reloaded`;
  },
  async more({ hub, item }) {
    hub.expanded = hub.expanded === item.id ? null : item.id;
    return "";
  },
  async remove({ win, item, target }) {
    if (!confirmed(win, target, `Click again to remove ${item.name}`)) {
      return null;
    }
    await removeExtension({ id: item.id });
    return `${item.name} removed`;
  },
  async forget({ target }) {
    await removeExtension({ path: target.closest(".zm-row").dataset.source });
    return "Forgotten";
  },
  "add-folder": ({ win }) => addFromPicker(win, true),
  "add-file": ({ win }) => addFromPicker(win, false),
  async update({ hub }) {
    say(hub, "Checking for updates…");
    const { checked, updated } = await updateExtensions();
    return updated.length ? `Updating ${updated.map(entry => entry.name).join(", ")}` : `${checked} checked, all up to date`;
  },
  store: ({ win }) => openTab(win, STORE_URL),
  async manage({ win, hub }) {
    hub.panel.hidePopup();
    win.BrowserAddonUI.openAddonsMgr(MANAGER_VIEW);
    return null;
  },
};

async function onClick(win, event) {
  const hub = hubs.get(win);
  const target = event.target.closest?.("[data-act]");
  const action = target && ACTIONS[target.dataset.act];
  if (!action) {
    return;
  }
  const item = hub.items.get(target.closest(".zm-row")?.dataset.id);
  try {
    const message = await action({ win, hub, item, target });
    if (message !== null) {
      await refresh(win);
      say(hub, message);
    }
  } catch (error) {
    console.error(`[zen-mods] extensions panel: ${target.dataset.act} failed`, error);
    await refresh(win);
    say(hub, error.message ?? String(error), true);
  }
}

function footer(doc) {
  const button = (act, text, primary = false) => el(doc, "button", { class: primary ? "zm-button zm-primary" : "zm-button", type: "button", "data-act": act, text });
  return el(doc, "footer", { class: "zm-foot" }, [
    el(doc, "div", { class: "zm-foot-row" }, [button("add-folder", "Add folder…", true), button("add-file", "Add file…"), button("update", "Check updates")]),
    el(doc, "div", { class: "zm-foot-row" }, [button("store", "Get extensions"), button("manage", "Manage all")]),
    el(doc, "p", { class: "zm-note", text: "Local extensions are not checked by Mozilla. Add only code you trust." }),
  ]);
}

function buildHub(win) {
  const doc = win.document;
  const panel = doc.createXULElement("panel");
  panel.id = PANEL_ID;
  panel.setAttribute("type", "arrow");
  panel.setAttribute("orient", "vertical");
  const count = el(doc, "span", { class: "zm-count" });
  const filter = el(doc, "input", { class: "zm-filter", type: "search", placeholder: "Filter extensions", "aria-label": "Filter extensions" });
  const list = el(doc, "div", { class: "zm-list" });
  const empty = el(doc, "p", { class: "zm-empty", text: "No extension matches.", hidden: true });
  const status = el(doc, "p", { class: "zm-status", role: "status" });
  panel.append(
    el(doc, "div", { class: "zm-hub" }, [
      el(doc, "header", { class: "zm-head" }, [el(doc, "h1", { class: "zm-title", text: "Extensions" }), count, filter]),
      list,
      empty,
      status,
      footer(doc),
    ])
  );
  const hub = { panel, list, count, filter, empty, status, items: new Map(), expanded: null, hiddenAt: 0 };
  panel.addEventListener("click", event => onClick(win, event));
  filter.addEventListener("input", () => applyFilter(hub));
  // Image errors do not bubble, so this listens in the capture phase.
  list.addEventListener("error", event => event.target.classList?.contains("zm-icon") && event.target.src !== FALLBACK_ICON && (event.target.src = FALLBACK_ICON), true);
  panel.addEventListener("popupshown", () => filter.focus());
  panel.addEventListener("popuphidden", () => {
    hub.hiddenAt = Date.now();
    doc.getElementById(BUTTON_ID)?.removeAttribute("open");
  });
  doc.getElementById("mainPopupSet").append(panel);
  hubs.set(win, hub);
  return hub;
}

async function openHub(win) {
  const hub = hubs.get(win) ?? buildHub(win);
  say(hub, "");
  await refresh(win);
  const button = win.document.getElementById(BUTTON_ID);
  if (button?.getBoundingClientRect().width) {
    button.setAttribute("open", "true");
    hub.panel.openPopup(button, "after_end", 0, 4, false, false);
  } else {
    // The button is hidden or was removed from the toolbar: open below the window's top right corner.
    hub.panel.openPopupAtScreen(win.screenX + win.outerWidth - FALLBACK_OFFSET.right, win.screenY + FALLBACK_OFFSET.top, false);
  }
}

/** Opens the Extensions panel in a window, or closes it when it is open. */
export async function toggleHub(win) {
  const target = win ?? topWindow();
  const hub = hubs.get(target);
  const state = hub?.panel.state;
  if (state === "open" || state === "showing") {
    hub.panel.hidePopup();
    return;
  }
  // Clicking the toolbar button while the panel is open dismisses it on mousedown before command fires.
  if (hub && Date.now() - hub.hiddenAt < 220) {
    return;
  }
  try {
    await openHub(target);
  } catch (error) {
    console.error("[zen-mods] extensions panel failed to open", error);
  }
}

function windowFromEvent(event) {
  return event?.target?.ownerDocument?.defaultView ?? event?.target?.documentGlobal ?? event?.view ?? topWindow();
}

function ensureWidget() {
  if (widgetReady) {
    return;
  }
  widgetReady = true;
  lazy.CustomizableUI.createWidget({
    id: BUTTON_ID,
    type: "button",
    defaultArea: lazy.CustomizableUI.AREA_NAVBAR,
    removable: true,
    label: "Extensions",
    tooltiptext: `Extensions (${SHORTCUT.label})`,
    // Gecko 162 removed Element.prototype.ownerGlobal; resolve window via ownerDocument.defaultView.
    onCommand: event => toggleHub(windowFromEvent(event)),
  });
}

function addShortcut(win) {
  const doc = win.document;
  const key = doc.createXULElement("key");
  key.setAttribute("key", SHORTCUT.key);
  key.setAttribute("modifiers", SHORTCUT.modifiers);
  key.addEventListener("command", () => toggleHub(win));
  const keyset = doc.createXULElement("keyset");
  keyset.id = KEYSET_ID;
  keyset.append(key);
  doc.documentElement.append(keyset);
}

/** Adds the toolbar button, the shortcut and the stylesheet to a browser window. */
export function installHub(win) {
  ensureWidget();
  win.windowUtils.loadSheet(Services.io.newURI(SHEET), win.windowUtils.AUTHOR_SHEET);
  addShortcut(win);
}
