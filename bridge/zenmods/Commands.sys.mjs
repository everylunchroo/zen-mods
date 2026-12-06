/**
 * Command table for the bridge. Every command takes a plain params object and returns plain JSON.
 * Tab, group and workspace commands run in the browser window; page commands live in Page.sys.mjs.
 */

import { EXTENSION_COMMANDS } from "resource://zenmods/Extensions.sys.mjs";
import { PAGE_COMMANDS, screenshotWindow } from "resource://zenmods/Page.sys.mjs";
import { tabById, tabId, topWindow, waitForLoad } from "resource://zenmods/Tabs.sys.mjs";

const MAX_QUERY_RESULTS = 200;
const MAX_TEXT = 200;

function describeTab(tab, win) {
  const browser = tab.linkedBrowser;
  return {
    id: tabId(tab),
    index: tab._tPos,
    title: tab.label,
    url: browser?.currentURI?.spec ?? "",
    active: tab === win.gBrowser.selectedTab,
    pinned: tab.pinned,
    essential: tab.hasAttribute("zen-essential"),
    unloaded: tab.hasAttribute("pending"),
    muted: tab.hasAttribute("muted"),
    audible: tab.hasAttribute("soundplaying"),
    renamed: Boolean(tab.zenStaticLabel),
    workspace: tab.getAttribute("zen-workspace-id") || null,
    group: tab.group?.id ?? null,
  };
}

function realTabs(win) {
  return win.gBrowser.tabs.filter(
    tab => !tab.hasAttribute("zen-empty-tab") && !tab.hasAttribute("zen-glance-tab")
  );
}

function tabsByIds(win, ids) {
  if (!Array.isArray(ids) || !ids.length) {
    throw new Error("ids must be a non-empty array of tab ids");
  }
  return ids.map(id => tabById(win, id));
}

function describeGroup(group) {
  return {
    id: group.id,
    label: group.label,
    color: group.color ?? null,
    collapsed: Boolean(group.collapsed),
    folder: Boolean(group.isZenFolder),
    tabs: group.tabs.map(tabId),
  };
}

function groupById(win, id) {
  const group = win.gBrowser.getTabGroupById(id);
  if (!group) {
    throw new Error(`no tab group with id ${id}`);
  }
  return group;
}

function workspaceById(win, id) {
  const workspace = win.gZenWorkspaces.getWorkspaces().find(item => item.uuid === id || item.name === id);
  if (!workspace) {
    throw new Error(`no workspace with id or name ${id}`);
  }
  return workspace;
}

function describeElement(element) {
  const rect = element.getBoundingClientRect();
  return {
    tag: element.localName,
    id: element.id || null,
    classes: element.className?.toString?.() || null,
    text: (element.label || element.getAttribute?.("label") || element.textContent || "").trim().slice(0, MAX_TEXT),
    hidden: rect.width === 0 || rect.height === 0,
    rect: [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)],
  };
}

const TAB_COMMANDS = {
  "tabs.list": async () => {
    const win = topWindow();
    return { tabs: realTabs(win).map(tab => describeTab(tab, win)) };
  },

  "tabs.open": async ({ url, background = false, pinned = false, workspace, wait = true }) => {
    const win = topWindow();
    const target = url || "about:blank";
    const tab = win.gBrowser.addTrustedTab(target, { inBackground: Boolean(background) });
    if (pinned) {
      win.gBrowser.pinTab(tab);
    }
    if (workspace) {
      win.gZenWorkspaces.moveTabToWorkspace(tab, workspaceById(win, workspace).uuid);
    }
    if (wait && url) {
      await waitForLoad(tab.linkedBrowser);
    }
    return describeTab(tab, win);
  },

  "tabs.close": async ({ ids }) => {
    const win = topWindow();
    const tabs = tabsByIds(win, ids);
    win.gBrowser.removeTabs(tabs, { animate: true });
    return { closed: tabs.length };
  },

  "tabs.activate": async ({ id }) => {
    const win = topWindow();
    const tab = tabById(win, id);
    const workspace = tab.getAttribute("zen-workspace-id");
    if (workspace && !tab.hasAttribute("zen-essential") && workspace !== win.gZenWorkspaces.activeWorkspace) {
      await win.gZenWorkspaces.changeWorkspaceWithID(workspace);
    }
    win.gBrowser.selectedTab = tab;
    win.focus();
    return describeTab(tab, win);
  },

  "tabs.move": async ({ id, index, workspace }) => {
    const win = topWindow();
    const tab = tabById(win, id);
    if (workspace) {
      win.gZenWorkspaces.moveTabToWorkspace(tab, workspaceById(win, workspace).uuid);
    }
    if (Number.isInteger(index)) {
      win.gBrowser.moveTabTo(tab, { tabIndex: index });
    }
    return describeTab(tab, win);
  },

  "tabs.rename": async ({ id, title }) => {
    const win = topWindow();
    const tab = tabById(win, id);
    if (title) {
      tab.zenStaticLabel = String(title);
      win.gBrowser._setTabLabel(tab, tab.zenStaticLabel, { _zenChangeLabelFlag: true });
    } else {
      delete tab.zenStaticLabel;
      win.gBrowser.setTabTitle(tab);
    }
    return describeTab(tab, win);
  },

  "tabs.pin": async ({ id, pinned = true, essential }) => {
    const win = topWindow();
    const tab = tabById(win, id);
    if (essential === true) {
      win.gZenPinnedTabManager.addToEssentials(tab);
    } else if (essential === false && tab.hasAttribute("zen-essential")) {
      win.gZenPinnedTabManager.removeEssentials(tab, !pinned);
    } else if (pinned) {
      win.gBrowser.pinTab(tab);
    } else {
      win.gBrowser.unpinTab(tab);
    }
    return describeTab(tab, win);
  },

  "tabs.navigate": async ({ id, url, action, wait = true }) => {
    const win = topWindow();
    const tab = id ? tabById(win, id) : win.gBrowser.selectedTab;
    const browser = tab.linkedBrowser;
    const loaded = wait ? waitForLoad(browser) : null;
    if (action === "back") {
      browser.goBack();
    } else if (action === "forward") {
      browser.goForward();
    } else if (action === "reload") {
      browser.reload();
    } else if (url) {
      browser.fixupAndLoadURIString(String(url), {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      });
    } else {
      throw new Error("give url, or action: back | forward | reload");
    }
    await loaded;
    return describeTab(tab, win);
  },

  "tabs.duplicate": async ({ id }) => {
    const win = topWindow();
    return describeTab(win.gBrowser.duplicateTab(tabById(win, id), true), win);
  },

  "tabs.unload": async ({ ids }) => {
    const win = topWindow();
    const tabs = tabsByIds(win, ids);
    tabs.forEach(tab => win.gBrowser.discardBrowser(tab, true));
    return { unloaded: tabs.length };
  },

  "tabs.mute": async ({ id, muted = true }) => {
    const win = topWindow();
    const tab = tabById(win, id);
    if (tab.hasAttribute("muted") !== Boolean(muted)) {
      tab.toggleMuteAudio();
    }
    return describeTab(tab, win);
  },
};

const GROUP_COMMANDS = {
  "groups.list": async () => ({ groups: topWindow().gBrowser.tabGroups.map(describeGroup) }),

  "groups.create": async ({ ids, label = "", color, folder = false }) => {
    const win = topWindow();
    const tabs = tabsByIds(win, ids);
    if (folder) {
      return describeGroup(win.gZenFolders.createFolder(tabs, { label }));
    }
    tabs.filter(tab => tab.pinned).forEach(tab => win.gBrowser.unpinTab(tab));
    const options = { label, insertBefore: tabs[0] };
    if (color) {
      options.color = color;
    }
    return describeGroup(win.gBrowser.addTabGroup(tabs, options));
  },

  "groups.update": async ({ id, label, color, collapsed, addIds, removeIds }) => {
    const win = topWindow();
    const group = groupById(win, id);
    if (typeof label === "string") {
      group.label = label;
    }
    if (color) {
      group.color = color;
    }
    if (typeof collapsed === "boolean") {
      group.collapsed = collapsed;
    }
    if (addIds?.length) {
      group.addTabs(tabsByIds(win, addIds));
    }
    if (removeIds?.length) {
      tabsByIds(win, removeIds).forEach(tab => win.gBrowser.ungroupTab(tab));
    }
    return describeGroup(group);
  },

  "groups.remove": async ({ id, closeTabs = false }) => {
    const win = topWindow();
    const group = groupById(win, id);
    if (closeTabs) {
      await win.gBrowser.removeTabGroup(group);
    } else {
      group.ungroupTabs();
    }
    return { removed: id };
  },
};

const WORKSPACE_COMMANDS = {
  "workspaces.list": async () => {
    const win = topWindow();
    const active = win.gZenWorkspaces.activeWorkspace;
    return {
      workspaces: win.gZenWorkspaces.getWorkspaces().map(workspace => ({
        id: workspace.uuid,
        name: workspace.name,
        icon: workspace.icon ?? null,
        active: workspace.uuid === active,
      })),
    };
  },

  "workspaces.switch": async ({ id }) => {
    const win = topWindow();
    const workspace = workspaceById(win, id);
    await win.gZenWorkspaces.changeWorkspaceWithID(workspace.uuid);
    return { active: workspace.uuid, name: workspace.name };
  },
};

const UI_COMMANDS = {
  "ui.state": async () => {
    const win = topWindow();
    return {
      sidebarExpanded: Services.prefs.getBoolPref("zen.view.sidebar-expanded"),
      compactMode: Boolean(win.gZenCompactModeManager.preference),
      fullscreen: win.fullScreen,
      windowState: win.windowState,
      size: [win.outerWidth, win.outerHeight],
      zenVersion: Services.appinfo.version,
    };
  },

  "ui.set": async ({ sidebarExpanded, compactMode }) => {
    const win = topWindow();
    if (typeof sidebarExpanded === "boolean") {
      Services.prefs.setBoolPref("zen.view.sidebar-expanded", sidebarExpanded);
    }
    if (typeof compactMode === "boolean") {
      win.gZenCompactModeManager.preference = compactMode;
    }
    return UI_COMMANDS["ui.state"]();
  },

  "ui.query": async ({ selector }) => {
    const elements = [...topWindow().document.querySelectorAll(String(selector))];
    return { count: elements.length, elements: elements.slice(0, MAX_QUERY_RESULTS).map(describeElement) };
  },

  "ui.click": async ({ selector }) => {
    const element = topWindow().document.querySelector(String(selector));
    if (!element) {
      throw new Error(`no browser UI element matches ${selector}`);
    }
    element.click();
    return describeElement(element);
  },

  "ui.eval": async ({ code }) => {
    // The browser window forbids eval, so the code runs in a privileged sandbox layered over it.
    const win = topWindow();
    const sandbox = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), {
      sandboxPrototype: win,
      wantXrays: false,
      sandboxName: "zen-mods ui.eval",
    });
    const value = await Cu.evalInSandbox(`(async () => { ${String(code)}
 })()`, sandbox);
    return { value: value === undefined ? null : JSON.parse(JSON.stringify(value)) };
  },

  "ui.screenshot": async ({ maxWidth }) => screenshotWindow(topWindow(), maxWidth),

  "prefs.get": async ({ name }) => {
    const type = Services.prefs.getPrefType(name);
    const { PREF_BOOL, PREF_INT, PREF_STRING } = Services.prefs;
    const readers = {
      [PREF_BOOL]: () => Services.prefs.getBoolPref(name),
      [PREF_INT]: () => Services.prefs.getIntPref(name),
      [PREF_STRING]: () => Services.prefs.getStringPref(name),
    };
    return { name, value: readers[type] ? readers[type]() : null };
  },

  "prefs.set": async ({ name, value }) => {
    if (typeof value === "boolean") {
      Services.prefs.setBoolPref(name, value);
    } else if (Number.isInteger(value)) {
      Services.prefs.setIntPref(name, value);
    } else if (typeof value === "string") {
      Services.prefs.setStringPref(name, value);
    } else if (value === null) {
      Services.prefs.clearUserPref(name);
    } else {
      throw new Error("value must be a boolean, an integer, a string, or null to reset");
    }
    return UI_COMMANDS["prefs.get"]({ name });
  },

  "bridge.ping": async () => ({ ok: true, zenVersion: Services.appinfo.version, pid: Services.appinfo.processID }),
};

export const COMMANDS = {
  ...TAB_COMMANDS,
  ...GROUP_COMMANDS,
  ...WORKSPACE_COMMANDS,
  ...UI_COMMANDS,
  ...PAGE_COMMANDS,
  ...EXTENSION_COMMANDS,
};
