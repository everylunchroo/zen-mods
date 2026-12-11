/**
 * Runs inside the content process of a tab. Reads the page and performs input on it.
 *
 * snapshot gives every interactive element a short ref ("e7"). click and type accept that ref,
 * a CSS selector, or viewport coordinates. upload fills a file input.
 *
 * Input is trusted and does not need Zen to be the foreground window: keys go through a text
 * input processor bound to this page, and mouse events are dispatched from this privileged actor,
 * which makes them trusted. Canvas editors such as Google Docs accept both.
 */

import { buttonsMask, clampRepeat, textToKeys } from "resource://zenmods/Keys.sys.mjs";

const INTERACTIVE = [
  "a[href]", "button", "input:not([type=hidden])", "select", "textarea", "summary", "[contenteditable=true]",
  "[role=button]", "[role=link]", "[role=tab]", "[role=menuitem]", "[role=checkbox]", "[role=radio]",
  "[role=switch]", "[role=option]", "[role=textbox]", "[role=combobox]", "[role=searchbox]", "[onclick]",
].join(",");
const MAX_ELEMENTS = 400;
const MAX_NAME = 100;
const MAX_HREF = 200;
const DEFAULT_TEXT_LIMIT = 20000;
const FILE_INPUT = "input[type=file]";
const KEY_CODES = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, " ": 32, ArrowLeft: 37, ArrowUp: 38,
  ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34,
};
const MODIFIER_KEYS = { ctrl: "Control", shift: "Shift", alt: "Alt", meta: "Meta" };
const FOCUSABLE = "input, textarea, select, button, a[href], iframe, [tabindex], [contenteditable=''], [contenteditable=true]";

function clip(text, limit) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  return clean.length > limit ? clean.slice(0, limit) + "…" : clean;
}

export class ZenModsPageChild extends JSWindowActorChild {
  #refs = new Map();
  #nextRef = 1;

  receiveMessage({ name, data }) {
    const handlers = {
      snapshot: () => this.#snapshot(data),
      text: () => this.#text(data),
      size: () => this.#size(),
      click: () => this.#click(data),
      type: () => this.#type(data),
      press: () => this.#press(data),
      scroll: () => this.#scroll(data),
      upload: () => this.#upload(data),
      eval: () => this.#eval(data),
    };
    if (!handlers[name]) {
      throw new Error(`unknown page command: ${name}`);
    }
    return handlers[name]();
  }

  get #win() {
    return this.contentWindow;
  }

  #pageInfo() {
    const win = this.#win;
    return {
      url: this.document.documentURI,
      title: this.document.title,
      viewport: [win.innerWidth, win.innerHeight],
      scroll: [Math.round(win.scrollX), Math.round(win.scrollY)],
    };
  }

  #isVisible(element, viewportOnly) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) {
      return false;
    }
    const style = this.#win.getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none") {
      return false;
    }
    if (!viewportOnly) {
      return true;
    }
    return rect.bottom > 0 && rect.right > 0 && rect.top < this.#win.innerHeight && rect.left < this.#win.innerWidth;
  }

  #describe(element) {
    const ref = `e${this.#nextRef++}`;
    this.#refs.set(ref, Cu.getWeakReference(element));
    const rect = element.getBoundingClientRect();
    const name =
      element.getAttribute("aria-label") || element.innerText || element.value || element.placeholder ||
      element.title || element.alt || "";
    const entry = {
      ref,
      role: element.getAttribute("role") || element.localName,
      name: clip(name, MAX_NAME),
      at: [Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2)],
    };
    if (element.localName === "input") {
      entry.type = element.type;
    }
    if (element.localName === "a") {
      entry.href = clip(element.href, MAX_HREF);
    }
    if (element.disabled) {
      entry.disabled = true;
    }
    if (element.checked) {
      entry.checked = true;
    }
    return entry;
  }

  #snapshot({ viewportOnly = true }) {
    this.#refs.clear();
    this.#nextRef = 1;
    const elements = [];
    for (const element of this.document.querySelectorAll(INTERACTIVE)) {
      if (elements.length >= MAX_ELEMENTS) {
        break;
      }
      if (this.#isVisible(element, viewportOnly)) {
        elements.push(this.#describe(element));
      }
    }
    return { ...this.#pageInfo(), elements, truncated: elements.length >= MAX_ELEMENTS };
  }

  #text({ limit = DEFAULT_TEXT_LIMIT, selector }) {
    const root = selector ? this.document.querySelector(selector) : this.document.body;
    if (!root) {
      throw new Error(`no element matches ${selector}`);
    }
    const text = root.innerText ?? root.textContent ?? "";
    return { ...this.#pageInfo(), text: text.slice(0, limit), truncated: text.length > limit };
  }

  #size() {
    const root = this.document.documentElement;
    return { width: root.scrollWidth, height: root.scrollHeight };
  }

  #resolve({ ref, selector }) {
    if (ref) {
      const element = this.#refs.get(ref)?.get();
      if (!element || !element.isConnected) {
        throw new Error(`ref ${ref} is stale; take a new snapshot`);
      }
      return element;
    }
    if (selector) {
      const element = this.document.querySelector(selector);
      if (!element) {
        throw new Error(`no element matches ${selector}`);
      }
      return element;
    }
    return null;
  }

  /** Deepest element under a viewport point, looking inside same-origin frames. */
  #hitTest(x, y) {
    let point = [x, y];
    let target = this.document.elementFromPoint(x, y);
    while (target?.contentDocument) {
      const rect = target.getBoundingClientRect();
      const inner = [point[0] - rect.x - target.clientLeft, point[1] - rect.y - target.clientTop];
      const next = target.contentDocument.elementFromPoint(inner[0], inner[1]);
      if (!next) {
        break;
      }
      point = inner;
      target = next;
    }
    return { target, point };
  }

  /**
   * The pointer and mouse events of a real click, dispatched at a point. Events made by this
   * privileged actor are trusted, and need neither a foreground window nor a painted page.
   */
  #mouseClick(x, y, button, double) {
    const { target, point } = this.#hitTest(x, y);
    if (!target) {
      throw new Error(`nothing at ${x}, ${y}`);
    }
    const view = target.ownerDocument.defaultView;
    const fire = (kind, type, detail, held) =>
      target.dispatchEvent(new view[kind](type, {
        bubbles: true, cancelable: true, composed: true, view, detail, button,
        buttons: held ? buttonsMask(button) : 0, clientX: point[0], clientY: point[1],
        pointerId: 1, pointerType: "mouse", isPrimary: true,
      }));
    fire("PointerEvent", "pointermove", 0, false);
    fire("MouseEvent", "mousemove", 0, false);
    for (let count = 1; count <= (double ? 2 : 1); count++) {
      fire("PointerEvent", "pointerdown", 0, true);
      if (fire("MouseEvent", "mousedown", count, true)) {
        target.closest(FOCUSABLE)?.focus();
      }
      fire("PointerEvent", "pointerup", 0, false);
      fire("MouseEvent", "mouseup", count, false);
      fire(button === 0 ? "PointerEvent" : "MouseEvent", button === 0 ? "click" : "auxclick", count, false);
    }
    if (double && button === 0) {
      fire("MouseEvent", "dblclick", 2, false);
    }
    if (button === 2) {
      fire("MouseEvent", "contextmenu", 1, false);
    }
    return target;
  }

  #click({ ref, selector, x, y, button = 0, double = false }) {
    const element = this.#resolve({ ref, selector });
    let point = [Number(x), Number(y)];
    if (element) {
      element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const rect = element.getBoundingClientRect();
      point = [rect.x + rect.width / 2, rect.y + rect.height / 2];
    } else if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
      throw new Error("give ref, selector, or x and y");
    }
    let method = "mouse";
    let target = null;
    try {
      target = this.#mouseClick(point[0], point[1], Number(button) || 0, double);
    } catch (error) {
      if (!element) {
        throw error;
      }
      element.click();
      method = "element.click";
    }
    const hit = element ?? target;
    return { clicked: hit ? clip(hit.innerText || hit.localName, MAX_NAME) : point, method };
  }

  /** Selects the content an element holds, so typing replaces it. Never the whole document. */
  #selectContents(element) {
    if (typeof element.select === "function") {
      element.select();
    } else if (element.isContentEditable) {
      element.ownerDocument.defaultView.getSelection().selectAllChildren(element);
    } else {
      throw new Error("clear works on text fields and editable elements only");
    }
  }

  #type({ ref, selector, text, clear = false, submit = false }) {
    const element = this.#resolve({ ref, selector }) ?? this.document.activeElement;
    if (!element) {
      throw new Error("nothing to type into; give ref or selector");
    }
    const value = String(text ?? "");
    element.focus();
    if (clear) {
      this.#selectContents(element);
    }
    const field = element.localName === "input" || element.localName === "textarea";
    const before = field ? element.value : null;
    let method = "native";
    try {
      this.#keys(textToKeys(value), []);
    } catch {
      method = "dom";
    }
    // A field that ignored the keys gets the text the old way.
    if (method === "dom" || (field && value && element.value === before)) {
      method = "dom";
      if (!this.document.execCommand("insertText", false, value)) {
        element.value = (clear ? "" : element.value ?? "") + value;
        element.dispatchEvent(new this.#win.InputEvent("input", { bubbles: true }));
      }
    }
    if (submit) {
      this.#press({ key: "Enter" });
    }
    return { typed: value.length, into: element.localName, method };
  }

  #keyInit(key, held) {
    const keyCode = KEY_CODES[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    return {
      key,
      keyCode,
      bubbles: true,
      cancelable: true,
      ctrlKey: held.includes("Control"),
      shiftKey: held.includes("Shift"),
      altKey: held.includes("Alt"),
      metaKey: held.includes("Meta"),
    };
  }

  /**
   * Trusted key events through the input system, to the element focused in this page. They
   * arrive whether or not Zen is the foreground window, and they type text like real keys.
   */
  #keys(keys, held) {
    const processor = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    if (!processor.beginInputTransactionForTests(this.#win)) {
      throw new Error("the page is busy with another input transaction");
    }
    const event = name => new this.#win.KeyboardEvent("", this.#keyInit(name, []));
    held.forEach(name => processor.keydown(event(name)));
    for (const key of keys) {
      processor.keydown(event(key));
      processor.keyup(event(key));
    }
    [...held].reverse().forEach(name => processor.keyup(event(name)));
  }

  /** Script-level key events for a page without focus. Enter also submits the surrounding form. */
  #pressSynthetic(key, held) {
    const target = this.document.activeElement ?? this.document.body;
    const init = this.#keyInit(key, held);
    const proceed = target.dispatchEvent(new this.#win.KeyboardEvent("keydown", init));
    target.dispatchEvent(new this.#win.KeyboardEvent("keyup", init));
    if (proceed && key === "Enter" && target.form) {
      target.form.requestSubmit();
    }
  }

  #press({ key, modifiers = [], repeat }) {
    if (!key) {
      throw new Error("key is required, for example Enter, Escape, ArrowDown or a");
    }
    const held = modifiers.map(name => MODIFIER_KEYS[String(name).toLowerCase()]).filter(Boolean);
    const count = clampRepeat(repeat);
    const pressed = [...held, key].join("+");
    try {
      this.#keys(Array(count).fill(key), held);
      return { pressed, repeat: count, method: "native" };
    } catch {
      for (let i = 0; i < count; i++) {
        this.#pressSynthetic(key, held);
      }
      return { pressed, repeat: count, method: "dom-event" };
    }
  }

  #scroll({ ref, selector, dx = 0, dy = 0, to }) {
    const element = this.#resolve({ ref, selector });
    if (element) {
      element.scrollIntoView({ block: "center", behavior: "instant" });
    } else if (to === "top" || to === "bottom") {
      this.#win.scrollTo({ top: to === "top" ? 0 : this.document.documentElement.scrollHeight, behavior: "instant" });
    } else {
      this.#win.scrollBy({ left: Number(dx) || 0, top: Number(dy) || 0, behavior: "instant" });
    }
    return this.#pageInfo();
  }

  /** First match in the document or in any shadow tree below it. */
  #findDeep(selector, root = this.document) {
    const direct = root.querySelector(selector);
    if (direct) {
      return direct;
    }
    for (const host of root.querySelectorAll("*")) {
      const shadow = host.openOrClosedShadowRoot;
      const found = shadow ? this.#findDeep(selector, shadow) : null;
      if (found) {
        return found;
      }
    }
    return null;
  }

  /**
   * Puts files into a file input, as if the user had picked them in the file dialog. The File
   * objects are made in the parent process, which can read the disk; this process cannot.
   */
  #upload({ ref, selector, files }) {
    // File inputs are usually hidden, so the page's first one is the default target.
    const input = this.#resolve({ ref, selector }) ?? this.#findDeep(FILE_INPUT);
    if (!input) {
      throw new Error("the page has no file input; give ref or selector");
    }
    if (input.localName !== "input" || input.type !== "file") {
      throw new Error(`that element is a ${input.localName}, not a file input`);
    }
    if (files.length > 1 && !input.multiple) {
      throw new Error("that file input accepts one file only");
    }
    input.mozSetFileArray(files);
    input.dispatchEvent(new this.#win.Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new this.#win.Event("change", { bubbles: true }));
    return { uploaded: files.map(file => ({ name: file.name, size: file.size })), accept: input.accept || null };
  }

  /** Runs code as the page itself (page principal), as the body of an async function. */
  async #eval({ code }) {
    const win = this.#win;
    const sandbox = Cu.Sandbox(win, { sandboxPrototype: win, wantXrays: false });
    try {
      const json = await new Promise((resolve, reject) => {
        Cu.exportFunction(value => resolve(value), sandbox, { defineAs: "__zenModsResolve" });
        Cu.exportFunction(message => reject(new Error(message)), sandbox, { defineAs: "__zenModsReject" });
        Cu.evalInSandbox(
          // Serialising is its own step, so a value that cannot be serialised is reported
          // as an error instead of leaving the request waiting forever.
          `(async () => { ${String(code)}\n })()` +
            `.then(value => JSON.stringify(value === undefined ? null : value) ?? "null")` +
            `.then(__zenModsResolve, error => __zenModsReject(String(error) + (error && error.stack ? " @ " + error.stack : "")))`,
          sandbox
        );
      });
      return { value: JSON.parse(json) };
    } finally {
      Cu.nukeSandbox(sandbox);
    }
  }
}
