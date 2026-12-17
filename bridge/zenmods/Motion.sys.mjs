/**
 * Layout animations that CSS alone cannot do, because Zen changes the layout in one step:
 *
 *   - closing or opening a tab: the tabs below glide into their new place
 *   - expanding or collapsing the sidebar: the page slides, the sidebar wipes in
 *
 * Uses the FLIP technique: the layout has already changed, each element starts offset to where it
 * used to be and animates back with a transform. Only transform and clip-path are animated.
 */

const PREF_ENABLED = "zenmods.animations.enabled";
const ATTR_SIDEBAR_EXPANDED = "zen-sidebar-expanded";
const TAB_ITEMS = ".tabbrowser-tab:not([zen-essential]), tab-group > .tab-group-label-container, #tabs-newtab-button";
const DURATION_MS = 200;
const SIDEBAR_DURATION_MS = 240;
const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const MIN_SHIFT_PX = 1;
const MAX_ANIMATED_ITEMS = 80;

function enabled(win) {
  return (
    Services.prefs.getBoolPref(PREF_ENABLED, true) &&
    !win.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function isHorizontal(win) {
  return !win.gBrowser?.tabContainer?.verticalMode;
}

/** Tab-strip items that are on screen, with their current leading edge. */
function measure(win) {
  const horizontal = isHorizontal(win);
  const edges = new Map();
  const limit = horizontal ? win.innerWidth : win.innerHeight;
  for (const item of win.document.querySelectorAll(TAB_ITEMS)) {
    if (edges.size >= MAX_ANIMATED_ITEMS) {
      break;
    }
    const rect = item.getBoundingClientRect();
    const size = horizontal ? rect.width : rect.height;
    const start = horizontal ? rect.left : rect.top;
    const end = horizontal ? rect.right : rect.bottom;
    if (size > 0 && end > 0 && start < limit) {
      edges.set(item, start);
    }
  }
  return { horizontal, edges };
}

function glide(item, delta, horizontal) {
  const transform = horizontal ? `translateX(${delta}px)` : `translateY(${delta}px)`;
  item.animate([{ transform }, { transform: "none" }], {
    duration: DURATION_MS,
    easing: EASING,
  });
}

/** Plays every item from its old position to its new one. */
function playShift(win, snapshot) {
  const { horizontal, edges } = snapshot;
  for (const [item, oldStart] of edges) {
    if (!item.isConnected) {
      continue;
    }
    const rect = item.getBoundingClientRect();
    const shift = oldStart - (horizontal ? rect.left : rect.top);
    if (Math.abs(shift) >= MIN_SHIFT_PX) {
      glide(item, shift, horizontal);
    }
  }
}

function onTabClose(win, tab) {
  if (!enabled(win)) {
    return;
  }
  const before = measure(win);
  before.edges.delete(tab);
  win.requestAnimationFrame(() => playShift(win, before));
}

/** TabOpen fires after insertion, so the old positions are inferred from the new tab's size. */
function onTabOpen(win, tab) {
  if (!enabled(win) || tab.hasAttribute("zen-essential")) {
    return;
  }
  const horizontal = isHorizontal(win);
  win.requestAnimationFrame(() => {
    const rect = tab.getBoundingClientRect();
    const size = horizontal ? rect.width : rect.height;
    if (size < MIN_SHIFT_PX) {
      return;
    }
    let sibling = tab.nextElementSibling;
    for (let count = 0; sibling && count < MAX_ANIMATED_ITEMS; count++, sibling = sibling.nextElementSibling) {
      const sRect = sibling.getBoundingClientRect();
      if ((horizontal ? sRect.width : sRect.height) > 0) {
        glide(sibling, -size, horizontal);
      }
    }
  });
}

function rectOf(win, id) {
  return win.document.getElementById(id)?.getBoundingClientRect() ?? null;
}

/** Left edge of the page area and width of the sidebar, or null while either is missing. */
function measureSidebar(win) {
  const content = rectOf(win, "zen-appcontent-wrapper");
  const sidebar = rectOf(win, "navigator-toolbox");
  return content && sidebar ? { content, sidebar } : null;
}

function playSidebar(win, previous, current) {
  const options = { duration: SIDEBAR_DURATION_MS, easing: EASING };
  const slide = previous.content.left - current.content.left;
  if (Math.abs(slide) >= MIN_SHIFT_PX) {
    win.document
      .getElementById("zen-appcontent-wrapper")
      .animate([{ transform: `translateX(${slide}px)` }, { transform: "none" }], options);
  }
  const grown = current.sidebar.width - previous.sidebar.width;
  if (grown >= MIN_SHIFT_PX) {
    const onLeft = current.sidebar.left <= current.content.left;
    const hidden = onLeft ? `inset(0 ${grown}px 0 0)` : `inset(0 0 0 ${grown}px)`;
    win.document
      .getElementById("navigator-toolbox")
      .animate([{ clipPath: hidden }, { clipPath: "inset(0)" }], options);
  }
}

/**
 * Slides the page area and wipes the sidebar when the sidebar expands or collapses.
 *
 * Zen changes the width in one step, sometimes in the same task as the preference change and
 * sometimes later. A ResizeObserver reports the change after layout and before paint in both
 * cases, so the last measured layout is always the one the user saw.
 */
function watchSidebar(win) {
  const root = win.document.documentElement;
  const toolbox = win.document.getElementById("navigator-toolbox");
  if (!toolbox) {
    return;
  }
  let previous = measureSidebar(win);
  let wasExpanded = root.hasAttribute(ATTR_SIDEBAR_EXPANDED);

  const observer = new win.ResizeObserver(() => {
    const expanded = root.hasAttribute(ATTR_SIDEBAR_EXPANDED);
    const current = measureSidebar(win);
    if (previous && current && expanded !== wasExpanded && enabled(win) && !root.hasAttribute("zenmods-chrome")) {
      playSidebar(win, previous, current);
    }
    previous = current;
    wasExpanded = expanded;
  });
  observer.observe(toolbox);
  win.addEventListener("unload", () => observer.disconnect(), { once: true });
}

/** Installs the motion handlers in one browser window. Safe to call once per window. */
export function installMotion(win) {
  if (win.__zenModsMotion) {
    return;
  }
  win.__zenModsMotion = true;
  const container = win.gBrowser.tabContainer;
  container.addEventListener("TabClose", event => onTabClose(win, event.target));
  container.addEventListener("TabOpen", event => onTabOpen(win, event.target));
  watchSidebar(win);
}
