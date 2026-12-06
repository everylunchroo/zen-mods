/**
 * Page commands: screenshots are taken here in the parent process; everything that touches the
 * document is forwarded to PageChild.sys.mjs, which runs inside the tab's content process.
 */

import { targetTab, topWindow } from "resource://zenmods/Tabs.sys.mjs";

const ACTOR = "ZenModsPage";
const XHTML = "http://www.w3.org/1999/xhtml";
const DEFAULT_MAX_WIDTH = 1280;
const MAX_FULL_PAGE_HEIGHT = 12000;
const JPEG_QUALITY = 0.8;
const BACKGROUND = "rgb(255, 255, 255)";

let registered = false;

function ensureActor() {
  if (registered) {
    return;
  }
  ChromeUtils.registerWindowActor(ACTOR, {
    child: { esModuleURI: "resource://zenmods/PageChild.sys.mjs" },
    allFrames: false,
    messageManagerGroups: ["browsers"],
    // Without this flag Firefox refuses to create the actor in ordinary web content processes.
    safeForUntrustedWebProcess: true,
  });
  registered = true;
}

function browserFor(params) {
  const win = topWindow();
  const tab = targetTab(win, params.tab);
  if (tab.hasAttribute("pending")) {
    throw new Error("that tab is unloaded; activate it first");
  }
  return { win, browser: tab.linkedBrowser };
}

/** Sends one query to the page actor of the chosen tab. */
function ask(name, params) {
  ensureActor();
  const { browser } = browserFor(params);
  const global = browser.browsingContext?.currentWindowGlobal;
  if (!global) {
    throw new Error("the tab has no loaded document");
  }
  return global.getActor(ACTOR).sendQuery(name, params);
}

function encode(win, bitmap, format) {
  const canvas = win.document.createElementNS(XHTML, "canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  bitmap.close();
  const mimeType = format === "png" ? "image/png" : "image/jpeg";
  const dataUrl = canvas.toDataURL(mimeType, JPEG_QUALITY);
  return { image: dataUrl.slice(dataUrl.indexOf(",") + 1), mimeType, width: canvas.width, height: canvas.height };
}

function scaleFor(width, maxWidth) {
  const limit = Number(maxWidth) > 0 ? Number(maxWidth) : DEFAULT_MAX_WIDTH;
  return Math.min(1, limit / Math.max(1, width));
}

async function screenshotPage(params) {
  const { win, browser } = browserFor(params);
  const global = browser.browsingContext.currentWindowGlobal;
  let rect = null;
  let width = browser.clientWidth;
  if (params.fullPage) {
    const size = await ask("size", params);
    width = size.width;
    rect = new win.DOMRect(0, 0, size.width, Math.min(size.height, MAX_FULL_PAGE_HEIGHT));
  }
  const bitmap = await global.drawSnapshot(rect, scaleFor(width, params.maxWidth), BACKGROUND);
  return encode(win, bitmap, params.format);
}

/** Screenshot of the whole browser window, interface included. */
export async function screenshotWindow(win, maxWidth) {
  const global = win.browsingContext.currentWindowGlobal;
  const bitmap = await global.drawSnapshot(null, scaleFor(win.innerWidth, maxWidth), BACKGROUND);
  return encode(win, bitmap, "jpeg");
}

/** Opens the files here, where the disk is readable, and hands them to the page actor. */
async function upload(params) {
  // Windows callers often write C:/dir/file; the file APIs here only take backslashes.
  const native = path => (Services.appinfo.OS === "WINNT" ? path.replaceAll("/", "\\") : path);
  const paths = [params.paths ?? []].flat().map(path => native(String(path)));
  if (!paths.length) {
    throw new Error("paths is required: one or more absolute file paths");
  }
  for (const path of paths) {
    if (!PathUtils.isAbsolute(path)) {
      throw new Error(`not an absolute path: ${path}`);
    }
    const info = await IOUtils.stat(path).catch(() => null);
    if (info?.type !== "regular") {
      throw new Error(`no such file: ${path}`);
    }
  }
  const { win } = browserFor(params);
  const files = await Promise.all(paths.map(path => win.File.createFromFileName(path)));
  return ask("upload", { tab: params.tab, ref: params.ref, selector: params.selector, files });
}

export const PAGE_COMMANDS = {
  "page.screenshot": screenshotPage,
  "page.snapshot": params => ask("snapshot", params),
  "page.text": params => ask("text", params),
  "page.click": params => ask("click", params),
  "page.type": params => ask("type", params),
  "page.press": params => ask("press", params),
  "page.scroll": params => ask("scroll", params),
  "page.upload": upload,
  "page.eval": params => ask("eval", params),
};
