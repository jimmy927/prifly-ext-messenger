/**
 * The plugin's core: what it knows of the reader's Messenger, how it reads and sends, and when.
 *
 * Two roads, both through the prifly Helper in the reader's own browser:
 *  - Facebook's internal API (`web.ts`, `site.ts`): the sign-in probe and the tokens (one GET of
 *    facebook.com/messages/ with the browser's cookies), the list of conversations, unencrypted
 *    conversations, and sending to them. Plain fetches; no tab is ever opened for them.
 *  - The page itself (`page.ts`): end-to-end encrypted chats, whose text exists only in the page.
 *    One read or one send per call, in the one background tab, paced. Also the page's PIN check
 *    (`pin-needed`, `reprobe`) and the left rail, which lists the encrypted chats: the API's list
 *    has none. The tab is opened only when a tool call needs it: a read or send in an encrypted
 *    chat, or `messenger_threads` with `include_encrypted`.
 *
 * In the background it only refreshes the status line: the fetched probe and the API's list, every
 * 15 minutes at the most (30 after a page state such as a checkpoint), and only while the Helper is
 * connected. It never touches a tab.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import type { Clock } from "./clock";
import { errorOf, type Sent } from "./graph";
import type { Fetched, Helper } from "./helper";
import { type Listed, type Read, readList } from "./list";
import { sendCode, threadCode } from "./page";
import { NOT_KNOWN, PROBLEM_FALLBACK, type Problem, problemOf, whyNot } from "./problem";
import {
  type Probe,
  type ProbeState,
  parseSend,
  parseThread,
  type SendResult,
  type ThreadRead,
  type ThreadRow,
} from "./results";
import { SELECTORS } from "./selectors";
import { parseSite, type SiteRead, siteRequest, USER_COOKIE } from "./site";
import { type State, saveState } from "./state";
import { statusLine } from "./status";
import { TabRoute } from "./tab";
import {
  type Classification,
  type Creds,
  classify,
  offlineId,
  type Recipe,
  sendText,
  threadHistory,
  threadList,
} from "./web";

/** A list read this young answers a tool without asking again. */
export const CACHE_MS = 120_000;
/** The status line is refreshed in the background at most this often. */
export const STATUS_MS = 15 * 60_000;
export const BACKOFF_MS = 30 * 60_000;
/** A page state (PIN, checkpoint, signed out) is looked at again at most this often. */
export const RECHECK_MS = 60_000;
export const LIST_LIMIT = 40;

function notListed(id: string): string {
  return `Not sent: ${id} is not a conversation from messenger_threads. List the conversations first (include_encrypted: true for end-to-end encrypted chats) and use an id from there.`;
}

export type Access = ProbeState | "unknown";

/** One request's reply, with the tokens it was sent with and what `classify` makes of it. */
export type Answered = { reply: Fetched; creds: Creds; kind: Classification };
/** A conversation read, by which road, and (for the page) why the API did not serve it. */
export type ThreadAnswer = { read: ThreadRead; via: "api" | "page"; note: string };
/** The road a send takes, and (for the page) why. */
export type SendRoute = { route: "api" | "page"; why: string };

export class Messenger {
  access: Access = "unknown";
  lastError = "";
  private creds: Creds | null = null;
  /** Conversations the API answered with a thread: not encrypted, sent through the API. */
  private readonly plain = new Set<string>();
  /** Names by id from the API's list: a thread's API answer has only ids. */
  private readonly people: Record<string, string> = {};
  private failures = 0;
  private backedOff = false;
  private lastTry = 0;
  private shown = "";
  private running: Promise<void> | null = null;
  private runningRail = false;
  private ticking: Promise<void> | null = null;
  private cancel: (() => void) | null = null;
  private stopped = true;

  readonly api: ExtensionApi;
  readonly helper: Helper;
  readonly state: State;
  private readonly clock: Clock;
  private readonly tab: TabRoute;
  private readonly random: () => number;

  constructor(api: ExtensionApi, helper: Helper, state: State, clock: Clock, random: () => number) {
    this.api = api;
    this.helper = helper;
    this.state = state;
    this.clock = clock;
    this.tab = new TabRoute(helper, api, clock);
    this.random = random;
  }

  now(): number {
    return this.clock.now();
  }

  ready(): boolean {
    return this.helper.readiness() === "ready";
  }

  /** The one thing in the way, or null when Messenger can be read. */
  problem(): Problem | null {
    return problemOf(this.helper.readiness(), this.access);
  }

  /** Starts watching the Helper and refreshing the status line; the function it returns stops both. */
  start(): () => void {
    this.stopped = false;
    let wasReady = this.ready();
    this.helper.onStatus(() => {
      const ready = this.ready();
      if (ready && !wasReady) this.ticking = this.refresh().catch(() => undefined);
      wasReady = ready;
      this.showStatus();
    });
    if (wasReady) this.ticking = this.refresh().catch(() => undefined);
    else this.schedule();
    this.showStatus();
    return () => {
      this.stopped = true;
      this.cancel?.();
      this.cancel = null;
    };
  }

  /** Resolves when the reads that are running have ended. */
  async settled(): Promise<void> {
    await this.running;
    await this.ticking;
  }

  /** The next background refresh: 15 minutes and up to 30 % more, or 30 minutes while backed off. */
  private schedule(): void {
    this.cancel?.();
    this.cancel = null;
    if (this.stopped) return;
    const delay = this.backedOff ? BACKOFF_MS : Math.round(STATUS_MS * (1 + this.random() * 0.3));
    this.cancel = this.clock.timer(() => {
      this.ticking = this.ready()
        ? this.refresh().catch(() => undefined)
        : Promise.resolve(this.schedule());
    }, delay);
  }

  /** Sets the status line when what it says changed. */
  showStatus(): void {
    const line = statusLine(this.problem(), this.helper.browser(), this.state);
    if (line === this.shown) return;
    this.shown = line;
    this.api.status?.(line);
  }

  /**
   * Fetches the page for the probe and tokens, then reads the list; concurrent callers share one
   * read. With `rail` the encrypted chats are read from the rail in the Messenger tab too: the one
   * way a refresh touches the tab, asked for by a tool call and never by the background.
   */
  refresh(rail = false): Promise<void> {
    if (this.running !== null && (!rail || this.runningRail)) return this.running;
    const before = this.running ?? Promise.resolve();
    this.runningRail = rail;
    const run: Promise<void> = before
      .then(() => this.readAll(rail))
      .finally(() => {
        if (this.running === run) this.running = null;
      });
    this.running = run;
    return run;
  }

  private async readAll(rail: boolean): Promise<void> {
    this.lastTry = this.now();
    try {
      await this.readInbox(rail);
    } catch (caught) {
      this.fail("other", caught instanceof Error ? caught.message : String(caught));
    }
    this.schedule();
    this.showStatus();
  }

  private fail(kind: string, message: string): void {
    this.failures++;
    this.lastError = `${kind}: ${message}`;
    this.backedOff = this.failures >= 2;
    this.api.log("read_failed", { kind, message: message.slice(0, 200) });
  }

  private async readInbox(rail: boolean): Promise<void> {
    const site = await this.readSite();
    if (!site.ok) return this.fail(site.kind, site.message);
    if (site.value.state !== "signed-in") {
      // Asking again soon would only look like what Facebook doubts.
      this.failures = 0;
      this.backedOff = true;
      return;
    }
    const rows = await this.readList(rail);
    if (!rows.ok) return this.fail(rows.kind, rows.message);
    this.state.threads = rows.value.rows.map((row) =>
      this.state.e2ee.includes(row.id) ? { ...row, e2ee: true } : row,
    );
    this.state.e2ee = [
      ...new Set([...this.state.e2ee, ...rows.value.rows.filter((r) => r.e2ee).map((r) => r.id)]),
    ];
    this.state.source = rows.value.source;
    this.state.readAt = this.now();
    this.failures = 0;
    // A PIN prompt leaves the API working; it still slows the background down.
    this.backedOff = this.access === "pin-needed";
    this.lastError = "";
    await saveState(this.api.folder, this.state);
  }

  /**
   * The probe and the tokens: one GET of the Messenger page with the browser's cookies, no tab. A
   * page state (signed out, checkpoint) is an answer, not a failure; a fetch that fails or a page
   * with no tokens is a failure and nothing else is tried in its place.
   */
  private async readSite(): Promise<Read<SiteRead>> {
    const sent = await this.helper.fetch(siteRequest(), { retry: "safe", cookies: [USER_COOKIE] });
    if (!sent.ok) return sent;
    const parsed = parseSite(sent.value);
    if (!parsed.ok) return { ok: false, kind: "other", message: parsed.message };
    const read = parsed.value;
    this.api.log("probe", { state: read.state, via: "fetch", status: sent.value.status });
    if (read.state === "signed-in") {
      this.creds = read.creds;
      // A PIN prompt in the tab is not visible to a fetch: it stays until the tab is looked at.
      if (this.access !== "pin-needed") this.access = "signed-in";
    } else {
      this.creds = null;
      this.access = read.state;
    }
    this.showStatus();
    return { ok: true, value: read };
  }

  /** The encrypted chats seen on an earlier read of the rail, as the last list had them. */
  private knownEncrypted(): ThreadRow[] {
    return this.state.threads.filter((row) => row.e2ee || this.state.e2ee.includes(row.id));
  }

  /**
   * The list: through the API, the encrypted chats from the rail when `rail` asks for it (this is
   * where a tab opens), else the ones already known (`readList` in `list.ts`).
   */
  private async readList(rail: boolean): Promise<Read<Listed>> {
    let railBlocked = "";
    if (rail) railBlocked = await this.railBlockedBy();
    return await readList({
      api: async () => {
        const read = await this.web(threadList(LIST_LIMIT));
        if (read.ok) Object.assign(this.people, read.value.people);
        return read.ok ? { ok: true, value: read.value.rows } : read;
      },
      rail: rail && railBlocked === "" ? () => this.tab.rail(LIST_LIMIT) : null,
      railBlocked,
      known: this.knownEncrypted(),
      log: (event, fields) => this.api.log(event, fields),
    });
  }

  /** Why the rail cannot be read now, after looking at the tab; "" when it can. */
  private async railBlockedBy(): Promise<string> {
    const page = await this.probeTab();
    if (!page.ok) return `the Messenger tab could not be checked (${page.message})`;
    if (page.value.state === "pin-needed") {
      return "the Messenger tab shows a PIN prompt, so its rail was not read";
    }
    if (page.value.state !== "signed-in") {
      return `the Messenger tab shows ${page.value.state}, so its rail was not read`;
    }
    return "";
  }

  /**
   * The page state as the Messenger tab shows it: the PIN check, which only the tab can make. A
   * PIN prompt may be a tab opened before the unlock, which a reload shows as unlocked (`reprobe`).
   * Part of the tab route only: nothing in the background or on the API route calls this.
   */
  private async probeTab(): Promise<Read<Probe>> {
    const probe = await this.tab.probe();
    if (!probe.ok) return probe;
    this.access = probe.value.state;
    if (probe.value.state === "signed-out" || probe.value.state === "checkpoint") this.creds = null;
    this.api.log("probe", { state: probe.value.state, via: "tab", ...probe.value.evidence });
    this.showStatus();
    return probe;
  }

  /** Before a read or send in the tab: looks at it, and throws when the page is in the way. */
  async checkPage(): Promise<void> {
    const page = await this.probeTab();
    if (!page.ok) {
      throw new Error(`The Messenger tab could not be checked: ${page.message}`);
    }
    this.mustBeReady(true);
  }

  /** The page's tokens, fetched once and kept until Facebook stops taking them. */
  private async ensureCreds(): Promise<Read<Creds>> {
    if (this.creds !== null) return { ok: true, value: this.creds };
    const site = await this.readSite();
    if (!site.ok) return site;
    if (site.value.state !== "signed-in") {
      return { ok: false, kind: "refused", message: whyNot(this.problem() ?? PROBLEM_FALLBACK) };
    }
    return { ok: true, value: site.value.creds };
  }

  /**
   * One request to Facebook's API. A read whose answer cannot be read is asked once more with fresh
   * tokens (a stale token reads that way); a send is never asked twice.
   */
  private async web<T>(recipe: Recipe<T>): Promise<Read<T>> {
    const first = await this.webOnce(recipe);
    if (first.ok || recipe.retry === "never" || first.kind !== "other") return first;
    this.creds = null;
    return await this.webOnce(recipe);
  }

  /**
   * One request, not yet read: its reply and the tokens it was sent with, and how `classify` takes
   * it. A signed-out or checkpoint reply is remembered, the tokens dropped, and it comes back as a
   * failure.
   */
  async fetchOnce<T>(recipe: Recipe<T>): Promise<Read<Answered>> {
    const creds = await this.ensureCreds();
    if (!creds.ok) return creds;
    const sent = await this.helper.fetch(recipe.build(creds.value), { retry: recipe.retry });
    if (!sent.ok) return sent;
    const kind = classify(sent.value);
    if (kind === "signed-out" || kind === "checkpoint") {
      this.access = kind;
      this.creds = null;
      this.showStatus();
      return { ok: false, kind: "refused", message: whyNot(this.problem() ?? PROBLEM_FALLBACK) };
    }
    return { ok: true, value: { reply: sent.value, creds: creds.value, kind } };
  }

  private async webOnce<T>(recipe: Recipe<T>): Promise<Read<T>> {
    const raw = await this.fetchOnce(recipe);
    if (!raw.ok) return raw;
    const { reply, creds, kind } = raw.value;
    if (kind !== "ok") {
      const said = errorOf(reply.body);
      const message = `Facebook answered ${reply.status} to ${recipe.name}${said === "" ? "" : `: ${said}`}`;
      return { ok: false, kind: kind === "rate-limited" ? "refused" : "other", message };
    }
    const value = recipe.parse(reply.body, creds);
    if (value !== null) return { ok: true, value };
    const said = errorOf(reply.body);
    return {
      ok: false,
      kind: "other",
      message:
        said === ""
          ? `Facebook's answer to ${recipe.name} was not in a shape this plugin can read.`
          : `Facebook refused ${recipe.name}: ${said}`,
    };
  }

  /**
   * When the problem is a page state the reader may have cleared in the browser, fetches the page
   * again (sharing a read already running), at most once a minute. A Helper problem does nothing:
   * there is no browser to ask. Before anything was tried, it reads at once; a state still
   * "unknown" after a try (a fetch that failed) is asked again at most once a minute too. A PIN
   * prompt is not asked about here: only a look at the tab sees it (`checkPage`).
   */
  async recheck(): Promise<void> {
    if (!this.ready() || this.access === "signed-in" || this.access === "pin-needed") return;
    // Nothing tried yet reads at once; after that, at most once a minute.
    if (this.running === null && this.lastTry > 0 && this.now() - this.lastTry < RECHECK_MS) return;
    await this.refresh().catch(() => undefined);
  }

  /** Why Messenger cannot be used now, as an Error. `page`: a PIN prompt is in the way too. */
  mustBeReady(page: boolean): void {
    const problem = this.problem();
    if (problem === null || (problem.key === "pin" && !page)) return;
    const tab = problem.key === "pin" && this.tab.path !== "" ? ` (tab: ${this.tab.path})` : "";
    throw new Error(`${whyNot(problem)}${tab}`);
  }

  /** `recheck`, then `mustBeReady`: the start of every tool. */
  async ensureReady(page: boolean): Promise<void> {
    await this.recheck();
    this.mustBeReady(page);
  }

  /**
   * The conversations for a tool: the last read when under two minutes old, else a read. With
   * `rail` the encrypted chats are read from the rail in the Messenger tab (the tab opens only
   * for this); a last read that already did that is reused.
   */
  async list(options: { rail?: boolean } = {}): Promise<ThreadRow[]> {
    await this.ensureReady(false);
    const rail = options.rail === true;
    const via = this.state.source?.via;
    const railSeen = via === "api+page" || via === "page";
    const young = this.state.readAt > 0 && this.now() - this.state.readAt < CACHE_MS;
    if (!(young && (!rail || railSeen))) await this.refresh(rail);
    this.mustBeReady(false);
    const stale = this.now() - this.state.readAt >= CACHE_MS;
    if (this.state.readAt === 0 || (stale && this.lastError !== ""))
      throw new Error(`Messenger could not be read: ${this.lastError || "no answer"}.`);
    return this.state.threads;
  }

  row(id: string): ThreadRow | undefined {
    return this.state.threads.find((row) => row.id === id);
  }

  /** Whether the conversation is end-to-end encrypted, as far as this plugin has seen. */
  isE2ee(id: string): boolean {
    return this.state.e2ee.includes(id) || (this.row(id)?.e2ee ?? false);
  }

  private async markE2ee(id: string): Promise<void> {
    if (this.state.e2ee.includes(id)) return;
    this.state.e2ee = [...this.state.e2ee, id];
    this.state.threads = this.state.threads.map((row) =>
      row.id === id ? { ...row, e2ee: true } : row,
    );
    await saveState(this.api.folder, this.state);
  }

  /** One conversation's last `max` messages: through the API, or in the page when it is encrypted. */
  async readThread(id: string, max: number): Promise<ThreadAnswer> {
    await this.ensureReady(false);
    if (this.isE2ee(id)) {
      const read = await this.readInPage(id, max);
      return { read, via: "page", note: "it is end-to-end encrypted, which the API cannot read" };
    }
    const viaApi = await this.web(threadHistory(id, max, this.people));
    if (viaApi.ok && viaApi.value !== "missing") {
      this.plain.add(id);
      return { read: viaApi.value, via: "api", note: "" };
    }
    if (viaApi.ok) {
      // Not in Facebook's store: an end-to-end encrypted chat, readable only in the page.
      await this.markE2ee(id);
      const read = await this.readInPage(id, max);
      return {
        read,
        via: "page",
        note: "Facebook's internal API has no such thread: it is end-to-end encrypted",
      };
    }
    if (viaApi.kind === "refused") throw new Error(viaApi.message);
    // The tab is for encrypted chats only: a failed API read is reported, never taken to the tab.
    this.api.log("thread_api_failed", { message: viaApi.message.slice(0, 200) });
    throw new Error(
      `The conversation could not be read: Facebook's internal API failed (${viaApi.message}). No Messenger tab was opened, since this chat is not known to be end-to-end encrypted.`,
    );
  }

  /** The thread's page, read in the one tab: the last `max` messages, pictures inside. */
  private async readInPage(id: string, max: number): Promise<ThreadRead> {
    await this.checkPage();
    const read = await this.tab.call(threadCode(max, id, this.isE2ee(id)), parseThread, {
      reloadWaitFor: SELECTORS.messageArea,
      retry: "safe",
      timeoutMs: 120_000,
    });
    if (!read.ok) throw new Error(`The conversation could not be read: ${read.message}`);
    if (read.value.e2ee) await this.markE2ee(id);
    return read.value;
  }

  /**
   * Which road a send to `id` takes. A conversation not known to be encrypted is asked about once
   * (`threadHistory`, one message): no thread there means encrypted. An id this plugin has not
   * listed is looked for in the rail (in the tab) only when the API has no thread for it either.
   * When the API cannot tell, nothing is sent: the tab is for encrypted chats, not a guess.
   */
  async routeOf(id: string): Promise<SendRoute> {
    const encrypted: SendRoute = { route: "page", why: "it is end-to-end encrypted" };
    if (this.isE2ee(id)) return encrypted;
    const known = this.row(id) !== undefined;
    if (known && this.plain.has(id)) return { route: "api", why: "" };
    const asked = await this.web(threadHistory(id, 1, this.people));
    if (!asked.ok) {
      if (asked.kind === "refused") throw new Error(`Not sent: ${asked.message}`);
      throw new Error(
        `Not sent: Facebook's internal API could not say whether the conversation is end-to-end encrypted (${asked.message}). No Messenger tab was opened.`,
      );
    }
    if (asked.value !== "missing") {
      if (!known) throw new Error(notListed(id));
      this.plain.add(id);
      return { route: "api", why: "" };
    }
    if (known) {
      await this.markE2ee(id);
    } else {
      // Not in the API's list or store: an encrypted chat the plugin has not seen. Only the rail knows.
      await this.list({ rail: true });
      if (!this.isE2ee(id)) throw new Error(notListed(id));
    }
    return encrypted;
  }

  /**
   * Sends through the API's send: unencrypted conversations only. Once the request may have left
   * the browser, any answer other than Facebook's own refusal is "not known whether it went out".
   */
  async sendViaApi(id: string, text: string): Promise<Sent> {
    await this.ensureReady(false);
    const creds = await this.ensureCreds();
    if (!creds.ok) throw new Error(`Not sent: ${creds.message}`);
    const messageId = offlineId(this.now(), this.random);
    const recipe = sendText(id, this.row(id)?.isGroup ?? false, text, messageId, this.now());
    const sent = await this.webOnce(recipe);
    if (sent.ok) return sent.value;
    if (sent.kind === "refused") throw new Error(`Not sent: ${sent.message}`);
    throw new Error(`${NOT_KNOWN} (${sent.message})`);
  }

  /** Types the text into the thread's composer in the page and submits it: encrypted chats. */
  async sendInPage(id: string, text: string): Promise<SendResult> {
    await this.ensureReady(true);
    // The tab call and the code that follows it are one turn: nothing else moves the tab between.
    return await this.helper.sequence(async (calls) => {
      const tab = await calls.ensureTab({ active: true });
      if (!tab.ok) return { filled: false, sent: false, reason: tab.message };
      const done = await this.tab.call(
        sendCode(text, id, this.isE2ee(id)),
        parseSend,
        { reloadWaitFor: SELECTORS.composer, retry: "never" },
        calls,
      );
      // The code may have typed and submitted before its answer went missing.
      return done.ok
        ? done.value
        : { filled: false, sent: false, reason: `unknown: ${done.message}` };
    });
  }
}
