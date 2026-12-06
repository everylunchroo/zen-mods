/**
 * Runs inside the content process of a tab. Reads the page and performs input on it.
 *
 * snapshot gives every interactive element a short ref ("e7"). click and type accept that ref,
 * a CSS selector, or viewport coordinates. upload fills a file input.
 */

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

  #mouse(type, x, y, button, clickCount) {
    const utils = this.#win.windowUtils;
    if (typeof utils.synthesizeMouseEvent === "function") {
      utils.synthesizeMouseEvent(type, x, y, { button, clickCount });
    } else {
      utils.sendMouseEvent(type, x, y, button, clickCount, 0);
    }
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
    const clicks = double ? 2 : 1;
    let method = "mouse";
    try {
      // Real mouse events need a painted page; a hidden or minimized tab gets a DOM click instead.
      if (element && this.document.visibilityState !== "visible") {
        throw new Error("page is not visible");
      }
      this.#mouse("mousedown", point[0], point[1], button, clicks);
      this.#mouse("mouseup", point[0], point[1], button, clicks);
    } catch (error) {
      if (!element) {
        throw error;
      }
      element.click();
      method = "element.click";
    }
    return { clicked: element ? clip(element.innerText || element.localName, MAX_NAME) : point, method };
  }

  #type({ ref, selector, text, clear = false, submit = false }) {
    const element = this.#resolve({ ref, selector }) ?? this.document.activeElement;
    if (!element) {
      throw new Error("nothing to type into; give ref or selector");
    }
    element.focus();
    if (clear && typeof element.select === "function") {
      element.select();
    } else if (clear) {
      this.document.execCommand("selectAll", false, null);
    }
    if (!this.document.execCommand("insertText", false, String(text ?? ""))) {
      element.value = (clear ? "" : element.value ?? "") + String(text ?? "");
      element.dispatchEvent(new this.#win.InputEvent("input", { bubbles: true }));
    }
    if (submit) {
      this.#press({ key: "Enter" });
    }
    return { typed: String(text ?? "").length, into: element.localName };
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

  /** Trusted key events through the input system. Only works while the page has keyboard focus. */
  #pressNative(key, held) {
    const processor = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    if (!processor.beginInputTransactionForTests(this.#win)) {
      throw new Error("the page is busy with another input transaction");
    }
    const event = name => new this.#win.KeyboardEvent("", this.#keyInit(name, []));
    held.forEach(name => processor.keydown(event(name)));
    processor.keydown(event(key));
    processor.keyup(event(key));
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

  #press({ key, modifiers = [] }) {
    if (!key) {
      throw new Error("key is required, for example Enter, Escape, ArrowDown or a");
    }
    const held = modifiers.map(name => MODIFIER_KEYS[String(name).toLowerCase()]).filter(Boolean);
    const pressed = [...held, key].join("+");
    if (this.document.hasFocus()) {
      try {
        this.#pressNative(key, held);
        return { pressed, method: "native" };
      } catch {
        // Fall through to script-level events.
      }
    }
    this.#pressSynthetic(key, held);
    return { pressed, method: "dom-event" };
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
