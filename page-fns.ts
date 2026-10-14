/**
 * The code that runs inside the reader's Facebook tab. Each function here is real TypeScript, so it
 * is typechecked and tested under happy-dom, and `page.ts` sends its source text into the tab with
 * `fn.toString()`.
 *
 * That is why every function is self-contained: it may call only the other `page*` functions listed
 * with it in `page.ts` and the globals of a page (`document` comes in as `doc`), never an import or a
 * constant of this module. Every pattern and label arrives in the table `t`, from `selectors.ts`.
 */

import type { Table } from "./selectors";

export type PageImage = { src: string; dataUrl?: string };
export type PageMessage = {
  from: string;
  mine: boolean;
  at: string;
  text: string;
  images: PageImage[];
};
export type PageThread = {
  id: string;
  e2ee: boolean;
  name: string;
  snippet: string;
  at: string;
  unread: boolean;
  isGroup: boolean;
  folder: string;
};
/** Where a page function must be, how to get there by clicking, and what proves it arrived. */
export type Nav = {
  /** Regular expression sources; one matching `location.pathname` means already there. */
  here: string[];
  /** Pathnames (no trailing slash) of rail links whose click gets there as a person would. */
  links: string[];
  /** Last resort: a full page load. */
  url: string;
  /** What must be on the page before the work starts. */
  selector: string;
  /** Polls of 200 ms before giving up. */
  tries: number;
};

export type ThreadArgs = {
  nav: Nav;
  version: string;
  max: number;
  pauseMin: number;
  pauseMax: number;
  maxScrolls: number;
  maxImages: number;
  maxImageBytes: number;
};

/** The visible text of an element, one entry per run of text, in reading order. */
export function pageTexts(el: Element): string[] {
  const out: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (text !== "") out.push(text);
      return;
    }
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  walk(el);
  return out;
}

/** Whether the text contains one of the labels, in any case. */
export function pageHas(text: string, labels: string[]): boolean {
  const low = text.toLowerCase();
  return labels.some((label) => low.includes(label.toLowerCase()));
}

/** Whether an element is on screen: no hidden ancestor, not display:none, and a box of its own. */
export function pageVisible(el: Element): boolean {
  const win = el.ownerDocument.defaultView;
  for (let node: Element | null = el; node !== null; node = node.parentElement) {
    if (node.getAttribute("aria-hidden") === "true" || node.hasAttribute("hidden")) return false;
    const style = win?.getComputedStyle(node);
    if (style !== undefined && (style.display === "none" || style.visibility === "hidden")) {
      return false;
    }
  }
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
}

/**
 * What the page shows of a PIN prompt: a PIN prompt is a visible PIN field inside a dialog whose
 * own text has a PIN label. Leftover or hidden fields, and a label elsewhere on the page, do not
 * count. The counts and the label are the evidence; no message content leaves the page.
 */
export function pagePin(doc: Document, t: Table) {
  const inputs = Array.from(doc.querySelectorAll(t.pinInput));
  const labelIn = (text: string): string =>
    t.labels.pin.find((label) => text.toLowerCase().includes(label.toLowerCase())) ?? "";
  for (const input of inputs) {
    if (!pageVisible(input)) continue;
    const label = labelIn(input.closest('[role="dialog"]')?.textContent ?? "");
    if (label === "") continue;
    return {
      asked: true,
      evidence: {
        url: doc.location?.pathname ?? "",
        pinInputs: inputs.length,
        visiblePinInDialog: true,
        labelMatched: label,
        dialogs: doc.querySelectorAll('[role="dialog"]').length,
      },
    };
  }
  return {
    asked: false,
    evidence: {
      url: doc.location?.pathname ?? "",
      pinInputs: inputs.length,
      visiblePinInDialog: false,
      labelMatched: labelIn(doc.body.textContent ?? ""),
      dialogs: doc.querySelectorAll('[role="dialog"]').length,
    },
  };
}

/** The signed-in state of the page, from its address and what it shows. */
export function pageState(doc: Document, t: Table): string {
  const path = doc.location?.pathname ?? "";
  if (t.checkpointPaths.some((part) => path.includes(part))) return "checkpoint";
  if (pagePin(doc, t).asked) return "pin-needed";
  if (doc.querySelector(t.loginForm) !== null || path.includes("/login")) return "signed-out";
  if (doc.querySelector(t.threadLink) !== null || doc.querySelector(t.composer) !== null) {
    return "signed-in";
  }
  return "unknown";
}

/** Who the page says is signed in; "" when it does not say. */
export function pageUser(doc: Document, t: Table): string {
  for (const el of Array.from(doc.querySelectorAll(t.userLabel))) {
    const label = (el.getAttribute("aria-label") ?? "").trim();
    if (label !== "") return label;
  }
  return "";
}

/** probe: is the reader signed in, and as whom. */
export function pageProbe(doc: Document, t: Table, a: { version: string }) {
  return {
    version: a.version,
    state: pageState(doc, t),
    user: pageUser(doc, t),
    lang: doc.documentElement.lang,
    evidence: pagePin(doc, t).evidence,
  };
}

/**
 * probe, after a full reload of the tab: the reload is started once (a flag in sessionStorage tells
 * the second run, on the page that arrives, to probe instead), answered as `navigated: "reload"`.
 */
export function pageReprobe(doc: Document, t: Table, a: { version: string }) {
  const win = doc.defaultView;
  const key = "prifly-messenger-reprobe";
  if (win !== null && win.sessionStorage.getItem(key) !== "1") {
    win.sessionStorage.setItem(key, "1");
    win.location.reload();
    return { version: a.version, navigated: "reload" };
  }
  win?.sessionStorage.removeItem(key);
  return pageProbe(doc, t, a);
}

/** Whether a rail entry says it has unread messages ("Mark as unread" says the opposite). */
export function pageUnread(row: Element, t: Table): boolean {
  const labels = Array.from(row.querySelectorAll("[aria-label]")).map(
    (el) => el.getAttribute("aria-label") ?? "",
  );
  return [...labels, ...pageTexts(row)].some(
    (x) => pageHas(x, t.labels.unread) && !pageHas(x, t.labels.notUnread),
  );
}

/** One rail entry as a thread; null for a link that holds no thread id. */
export function pageThreadOf(link: Element, t: Table, folder: string): PageThread | null {
  const found = new RegExp(t.threadPath).exec(link.getAttribute("href") ?? "");
  const id = found?.[2];
  if (id === undefined) return null;
  const row = link.closest(t.railRow) ?? link;
  const parts = pageTexts(link).filter((x) => x !== "·" && !pageHas(x, t.labels.unread));
  const at = parts.length > 2 ? (parts.at(-1) ?? "") : "";
  const snippet = parts.slice(1, at === "" ? undefined : -1).join(" ");
  const unread = pageUnread(row, t);
  return {
    id,
    e2ee: found?.[1] !== undefined,
    name: parts[0] ?? "",
    snippet,
    at,
    unread,
    isGroup: row.querySelectorAll(t.avatar).length >= 2,
    folder,
  };
}

/** Whether the page is at one of the paths. */
export function pageAt(doc: Document, here: string[]): boolean {
  const path = doc.location?.pathname ?? "";
  return here.some((source) => new RegExp(source).test(path));
}

/** Gets to the page: nothing if there, else a click on the rail's link, else a full load. */
export function pageGoTo(doc: Document, nav: Nav): string {
  if (pageAt(doc, nav.here)) return "here";
  const link = Array.from(doc.querySelectorAll("a[href]")).find((a) => {
    const path = new URL(a.getAttribute("href") ?? "", doc.location.href).pathname.replace(
      /\/$/,
      "",
    );
    return nav.links.includes(path);
  });
  if (link !== undefined) {
    (link as HTMLElement).click();
    return "clicked";
  }
  doc.defaultView?.location.assign(nav.url);
  return "reload";
}

/** "ok" once at the page with its element in, "reload" when a full load was started, else "timeout". */
export async function pageNavigate(doc: Document, win: Window, nav: Nav): Promise<string> {
  if (pageGoTo(doc, nav) === "reload") return "reload";
  for (let i = 0; i < nav.tries; i++) {
    if (pageAt(doc, nav.here) && doc.querySelector(nav.selector) !== null) return "ok";
    await new Promise((done) => win.setTimeout(done, 200));
  }
  return "timeout";
}

/** threads: the conversations of the left rail, no more than `limit`, no scrolling. */
export async function pageThreads(
  doc: Document,
  t: Table,
  a: { version: string; limit: number; folder: string; nav: Nav },
) {
  const win = doc.defaultView;
  if (win === null) return { version: a.version, error: "no window" };
  const arrived = await pageNavigate(doc, win, a.nav);
  if (arrived === "reload") return { version: a.version, navigated: "reload" };
  if (arrived !== "ok") return { version: a.version, error: arrived };
  const threads: PageThread[] = [];
  const seen = new Set<string>();
  for (const link of Array.from(doc.querySelectorAll(t.threadLink))) {
    if (threads.length >= a.limit) break;
    const thread = pageThreadOf(link, t, a.folder);
    if (thread === null || seen.has(thread.id)) continue;
    seen.add(thread.id);
    threads.push(thread);
  }
  return { version: a.version, threads };
}

/** The pictures of a message row, without avatars and emoji. */
export function pageImages(row: Element, t: Table): PageImage[] {
  const out: PageImage[] = [];
  for (const img of Array.from(row.querySelectorAll(t.image))) {
    const src = img.getAttribute("src") ?? "";
    const side = Number(img.getAttribute("width")) || (img as HTMLImageElement).naturalWidth || 0;
    if (src === "" || (side > 0 && side < t.imageMin)) continue;
    out.push({ src });
  }
  return out;
}

/** One message row as a message; null for a date separator or a row with nothing in it. */
export function pageMessage(
  row: Element,
  t: Table,
  day: string,
  title: string,
): PageMessage | null {
  const parts = pageTexts(row);
  const body = Array.from(row.querySelectorAll(t.messageText))
    .map((el) => (el.textContent ?? "").trim())
    .filter((x) => x !== "");
  const images = pageImages(row, t);
  if (body.length === 0 && images.length === 0) return null;
  const mine = parts.some((part) => pageHas(part, t.labels.mine) && !body.includes(part));
  const heading = row.querySelector(t.rowHeading)?.textContent?.trim() ?? "";
  const time = row.querySelector(t.time);
  const at = time?.getAttribute("datetime") ?? time?.textContent?.trim() ?? day;
  return {
    from: mine ? "You" : heading !== "" ? heading : title || "Them",
    mine,
    at,
    text: body.join("\n"),
    images,
  };
}

/** The messages that are on the page now, oldest first. */
export function pageMessages(doc: Document, t: Table): PageMessage[] {
  const title = doc.querySelector(t.threadTitle)?.textContent?.trim() ?? "";
  const out: PageMessage[] = [];
  let day = "";
  for (const row of Array.from(doc.querySelectorAll(`${t.messageRow}, ${t.dateBreak}`))) {
    if (row.matches(t.dateBreak)) {
      day = (row.textContent ?? "").trim();
      continue;
    }
    const message = pageMessage(row, t, day, title);
    if (message !== null) out.push(message);
  }
  return out;
}

export function pageKey(message: PageMessage): string {
  return [message.from, message.at, message.text, message.images.map((i) => i.src).join(",")].join(
    "|",
  );
}

/** A pause a person would make, in ms between `min` and `max`. */
export function pageSleep(win: Window, min: number, max: number): Promise<void> {
  const ms = min + Math.random() * Math.max(0, max - min);
  return new Promise((done) => win.setTimeout(done, ms));
}

/** Scrolls the thread back, with a pause between scrolls, until `a.max` messages are in hand. */
export async function pageGather(
  doc: Document,
  win: Window,
  t: Table,
  a: ThreadArgs,
): Promise<PageMessage[]> {
  let all = pageMessages(doc, t);
  const seen = new Set(all.map(pageKey));
  let idle = 0;
  for (let i = 0; i < a.maxScrolls && all.length < a.max && idle < 2; i++) {
    const box = doc.querySelector(t.scroller);
    if (box === null) break;
    box.scrollTop = 0;
    await pageSleep(win, a.pauseMin, a.pauseMax);
    const fresh = pageMessages(doc, t).filter((m) => !seen.has(pageKey(m)));
    idle = fresh.length === 0 ? idle + 1 : 0;
    for (const m of fresh) seen.add(pageKey(m));
    all = [...fresh, ...all];
  }
  return all.slice(-a.max);
}

/** One picture as a data URL, or null when it cannot be had or is too big. */
export async function pageFetchImage(
  win: Window & typeof globalThis,
  src: string,
  limit: number,
): Promise<string | null> {
  try {
    const blob = await (await win.fetch(src)).blob();
    if (blob.size > limit) return null;
    return await new Promise<string | null>((done) => {
      const reader = new win.FileReader();
      reader.onload = () => done(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => done(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/** Turns the newest pictures into data URLs, at most `a.maxImages`; the rest keep their src. */
export async function pageEmbed(
  win: Window & typeof globalThis,
  messages: PageMessage[],
  a: ThreadArgs,
): Promise<void> {
  let tried = 0;
  for (const message of [...messages].reverse()) {
    for (const image of [...message.images].reverse()) {
      if (tried >= a.maxImages) return;
      tried++;
      const dataUrl = await pageFetchImage(win, image.src, a.maxImageBytes);
      if (dataUrl !== null) image.dataUrl = dataUrl;
    }
  }
}

/** thread: the open conversation's last `max` messages, with the newest pictures inside. */
export async function pageThread(doc: Document, t: Table, a: ThreadArgs) {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (win === null) return { version: a.version, error: "no window" };
  const arrived = await pageNavigate(doc, win, a.nav);
  if (arrived === "reload") return { version: a.version, navigated: "reload" };
  if (arrived !== "ok") return { version: a.version, error: arrived };
  const messages = await pageGather(doc, win, t, a);
  await pageEmbed(win, messages, a);
  const name = doc.querySelector(t.threadTitle)?.textContent?.trim() ?? "";
  const e2ee = (doc.location?.pathname ?? "").includes("/e2ee/");
  return { version: a.version, name, e2ee, messages };
}

/** Puts the caret at the end of the composer, where the text goes. */
export function pageCaretAtEnd(doc: Document, box: HTMLElement): void {
  try {
    const selection = doc.defaultView?.getSelection();
    const range = doc.createRange();
    range.selectNodeContents(box);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
  } catch {
    // The caret stays where focus put it.
  }
}

/** The thread's message box: the one inside the main region, else the last one on the page. */
export function pageComposer(doc: Document, t: Table): HTMLElement | undefined {
  const boxes = Array.from(doc.querySelectorAll<HTMLElement>(t.composer));
  return boxes.find((b) => b.closest(t.main) !== null) ?? boxes.at(-1);
}

/**
 * The text into the composer, line by line; nothing is submitted here. A box that already holds
 * text (the reader's own unsent words) is left alone: sending would send those too.
 */
export async function pageDraft(
  doc: Document,
  t: Table,
  a: { version: string; text: string; nav: Nav },
) {
  const win = doc.defaultView;
  if (win === null) return { version: a.version, filled: false, reason: "no-window" };
  const arrived = await pageNavigate(doc, win, a.nav);
  if (arrived === "reload") return { version: a.version, navigated: "reload" };
  // Never type into a box of another conversation: the page must be at the thread right now.
  if (arrived !== "ok") return { version: a.version, filled: false, reason: "no-composer" };
  if (!pageAt(doc, a.nav.here))
    return { version: a.version, filled: false, reason: "wrong-thread" };
  const box = pageComposer(doc, t);
  if (box === undefined) return { version: a.version, filled: false, reason: "no-composer" };
  if ((box.textContent ?? "").trim() !== "")
    return { version: a.version, filled: false, reason: "box-not-empty" };
  box.focus();
  pageCaretAtEnd(doc, box);
  let ok = true;
  a.text.split("\n").forEach((line, index) => {
    if (index > 0) ok = doc.execCommand("insertLineBreak") && ok;
    if (line !== "") ok = doc.execCommand("insertText", false, line) && ok;
  });
  const head = (a.text.split("\n")[0] ?? "").trim().slice(0, 20);
  const filled = ok && (box.textContent ?? "").includes(head);
  return { version: a.version, filled, reason: filled ? "" : "not-in-box" };
}

/**
 * Submits what is in the composer as a person would: a click on the thread's send button, else Enter
 * on the box. Sent once the box is empty again (polled every 100 ms, `tries` times).
 */
export async function pageSubmit(doc: Document, t: Table, tries: number): Promise<boolean> {
  const win = doc.defaultView;
  const box = pageComposer(doc, t);
  if (win === null || box === undefined) return false;
  const buttons = Array.from(doc.querySelectorAll(`${t.main} ${t.sendButton}`));
  const labelOf = (el: Element): string => (el.getAttribute("aria-label") ?? "").toLowerCase();
  const button =
    buttons.find((el) => t.labels.sendHint.some((label) => labelOf(el).includes(label))) ??
    buttons.find((el) => t.labels.send.includes(labelOf(el)));
  if (button !== undefined) (button as HTMLElement).click();
  else {
    const init = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
    box.dispatchEvent(new win.KeyboardEvent("keydown", init));
    box.dispatchEvent(new win.KeyboardEvent("keyup", init));
  }
  for (let i = 0; i < tries; i++) {
    if ((box.textContent ?? "").trim() === "") return true;
    await new Promise((done) => win.setTimeout(done, 100));
  }
  return (box.textContent ?? "").trim() === "";
}

/** send: goes to the thread, puts the text in its composer, then submits it. */
export async function pageSend(
  doc: Document,
  t: Table,
  a: { version: string; text: string; nav: Nav; submitTries: number },
) {
  const filled = await pageDraft(doc, t, a);
  if ("navigated" in filled) return filled;
  if (!filled.filled) return { ...filled, sent: false };
  const sent = await pageSubmit(doc, t, a.submitTries);
  return { version: a.version, filled: true, sent, reason: sent ? "" : "not-sent" };
}
