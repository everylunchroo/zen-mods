/**
 * Shared background script of the assistant extensions. config.js, loaded first, defines ASSISTANT:
 *   { name, home, ask }  where ask + encodeURIComponent(prompt) opens a chat with that prompt.
 *
 * Adds a toolbar button, right-click entries for a selection, a link and the page, and an address
 * bar keyword. Nothing is read from a page unless the user picks one of those entries.
 */

const MENU_SELECTION = "ask-selection";
const MENU_PAGE = "ask-page";
const MENU_LINK = "ask-link";
// Browsers and servers cut very long addresses, so the prompt is kept well under that.
const MAX_PROMPT_CHARS = 6000;

function clip(text) {
  const clean = String(text ?? "").trim();
  return clean.length > MAX_PROMPT_CHARS ? clean.slice(0, MAX_PROMPT_CHARS) + "…" : clean;
}

function openChat(prompt, tab) {
  const url = prompt ? ASSISTANT.ask + encodeURIComponent(clip(prompt)) : ASSISTANT.home;
  const position = tab ? { index: tab.index + 1, windowId: tab.windowId } : {};
  return browser.tabs.create({ url, ...position });
}

function promptFor(info, tab) {
  if (info.menuItemId === MENU_SELECTION) {
    return `${info.selectionText}\n\n(From ${tab?.url ?? "a web page"})`;
  }
  if (info.menuItemId === MENU_LINK) {
    return `What is this link, and is it worth opening?\n${info.linkUrl}`;
  }
  return `Summarise this page: ${tab?.title ?? ""}\n${info.pageUrl}`;
}

async function createMenus() {
  await browser.contextMenus.removeAll();
  browser.contextMenus.create({ id: MENU_SELECTION, title: `Ask ${ASSISTANT.name} about “%s”`, contexts: ["selection"] });
  browser.contextMenus.create({ id: MENU_LINK, title: `Ask ${ASSISTANT.name} about this link`, contexts: ["link"] });
  browser.contextMenus.create({ id: MENU_PAGE, title: `Summarise this page with ${ASSISTANT.name}`, contexts: ["page"] });
}

browser.runtime.onInstalled.addListener(createMenus);
browser.runtime.onStartup.addListener(createMenus);
browser.contextMenus.onClicked.addListener((info, tab) => openChat(promptFor(info, tab), tab));
browser.action.onClicked.addListener(tab => openChat("", tab));

browser.omnibox.setDefaultSuggestion({ description: `Ask ${ASSISTANT.name}` });
browser.omnibox.onInputEntered.addListener(async text => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  const url = text.trim() ? ASSISTANT.ask + encodeURIComponent(clip(text)) : ASSISTANT.home;
  return tab ? browser.tabs.update(tab.id, { url }) : browser.tabs.create({ url });
});
