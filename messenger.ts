/**
 * The plugin's core: what it knows of the reader's Messenger, how it reads and sends, and when.
 *
 * Two roads, both through the prifly Helper in the reader's own browser:
 *  - Facebook's internal API (`web.ts`): the list of conversations, unencrypted conversations, and
 *    sending to them. Requests go with the browser's cookies; the page's tokens and doc ids are read
 *    from the tab once and kept until Facebook stops taking them.
 *  - The page itself (`page.ts`): end-to-end encrypted chats, whose text exists only in the page.
 *    One read or one send per call, in the one background tab, paced. Also the probe (signed in,
 *    checkpoint, PIN) and the page's left rail: the API's list has no encrypted chats, so they are
 *    taken from the rail (`list.ts`), and when the API fails the whole list is.
 *
 * In the background it only refreshes the status line: a probe and the list, every 15 minutes at the
 * most (30 after a page state such as a PIN prompt), and only while the Helper is connected.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import type { Clock } from "./clock";
import { errorOf, type Sent } from "./graph";
import type { Calls, Helper, RunOptions } from "./helper";
import { type Listed, type Read, readList } from "./list";
import {
  PAGE_VERSION,
  probeCode,
  reprobeCode,
  sendCode,
  threadCode,
  threadsCode,
  tokensCode,
} from "./page";
import { NOT_KNOWN, PROBLEM_FALLBACK, type Problem, problemOf, whyNot } from "./problem";
import {
  type Probe,
  type ProbeState,
  parseProbe,
  parseSend,
  parseThread,
  parseThreads,
  parseTokens,
  type SendResult,
  type ThreadRead,
  type ThreadRow,
} from "./results";
import { SELECTORS } from "./selectors";
import { type State, saveState } from "./state";
import { statusLine } from "./status";
import {
  type Creds,
  classify,
  docIdsInUse,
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
/** A tab that shows the PIN prompt is reloaded once to see it again, and not oftener than this. */
export const RELOAD_MS = 10 * 60_000;
export const LIST_LIMIT = 40;

export type Access = ProbeState | "unknown";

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
  private lastReload = -RELOAD_MS;
  private tabPath = "";
  private shown = "";
  private running: Promise<void> | null = null;
  private ticking: Promise<void> | null = null;
  private cancel: (() => void) | null = null;
  private stopped = true;

  readonly api: ExtensionApi;
  readonly helper: Helper;
  readonly state: State;
  private readonly clock: Clock;
  private readonly random: () => number;

  constructor(api: ExtensionApi, helper: Helper, state: State, clock: Clock, random: () => number) {
    this.api = api;
    this.helper = helper;
    this.state = state;
    this.clock = clock;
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

  /** Probes the page, then reads the list; concurrent callers share one read. */
  refresh(): Promise<void> {
    if (this.running === null) {
      this.running = this.readAll().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async readAll(): Promise<void> {
    this.lastTry = this.now();
    try {
      await this.readInbox();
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

  private async readInbox(): Promise<void> {
    let probe = await this.call(probeCode(), parseProbe, { retry: "safe" });
    if (probe.ok && probe.value.state === "pin-needed") probe = await this.reprobe(probe.value);
    if (!probe.ok) return this.fail(probe.kind, probe.message);
    this.access = probe.value.state;
    this.tabPath = probe.value.evidence.url;
    this.api.log("probe", { state: probe.value.state, ...probe.value.evidence });
    if (probe.value.state === "signed-out" || probe.value.state === "checkpoint") {
      // Asking again soon would only look like what Facebook doubts.
      this.creds = null;
      this.failures = 0;
      this.backedOff = true;
      return;
    }
    const rows = await this.readList();
    if (!rows.ok) return this.fail(rows.kind, rows.message);
    this.state.threads = rows.value.rows.map((row) =>
      this.state.e2ee.includes(row.id) ? { ...row, e2ee: true } : row,
    );
    this.state.source = rows.value.source;
    this.state.readAt = this.now();
    this.failures = 0;
    // A PIN prompt leaves the API working; it still slows the background down.
    this.backedOff = probe.value.state === "pin-needed";
    this.lastError = "";
    await saveState(this.api.folder, this.state);
  }

  /** The list: through the API, the encrypted chats from the rail (`readList` in `list.ts`). */
  private async readList(): Promise<Read<Listed>> {
    return await readList({
      api: async () => {
        const read = await this.web(threadList(LIST_LIMIT));
        if (read.ok) Object.assign(this.people, read.value.people);
        return read.ok ? { ok: true, value: read.value.rows } : read;
      },
      rail: () =>
        this.call(threadsCode(LIST_LIMIT), (v) => parseThreads(v, "inbox"), {
          waitFor: SELECTORS.threadLink,
          retry: "safe",
        }),
      signedIn: this.access === "signed-in",
      log: (event, fields) => this.api.log(event, fields),
    });
  }

  /**
   * A PIN prompt may be a tab opened before the unlock, which only a reload shows as unlocked: the
   * tab is reloaded once (the Helper runs the code again on the page that arrives) and looked at
   * again. Part of the same probe; not before ten minutes have passed since the last reload.
   */
  private async reprobe(seen: Probe): Promise<Read<Probe>> {
    const first: Read<Probe> = { ok: true, value: seen };
    if (this.now() - this.lastReload < RELOAD_MS) return first;
    this.lastReload = this.now();
    const again = await this.call(reprobeCode(), parseProbe, {
      retry: "safe",
      reloadWaitFor: SELECTORS.main,
    });
    if (again.ok) return again;
    // A reload that did not come back leaves the first sight standing.
    this.api.log("reprobe_failed", { kind: again.kind, message: again.message.slice(0, 200) });
    return first;
  }

  private async call<T>(
    code: string,
    parse: (value: unknown) => T | null,
    options: RunOptions,
    via: Calls = this.helper,
  ): Promise<Read<T>> {
    const out = await via.run(code, options);
    if (!out.ok) return out;
    const value = parse(out.value);
    if (value !== null) return { ok: true, value };
    return {
      ok: false,
      kind: "other",
      message: `Messenger's page gave an answer this plugin cannot read (page code ${PAGE_VERSION}).`,
    };
  }

  /** The page's tokens and doc ids, read once and kept until Facebook stops taking them. */
  private async ensureCreds(): Promise<Read<Creds>> {
    if (this.creds !== null) return { ok: true, value: this.creds };
    const read = await this.call(tokensCode(), parseTokens, { retry: "safe" });
    if (!read.ok) return read;
    this.creds = read.value;
    // `docIds`: the query names the page itself had a doc id for (live: none). `using`: what is sent.
    this.api.log("tokens", {
      docIds: Object.keys(read.value.docIds).join(","),
      using: docIdsInUse(read.value.docIds),
    });
    return read;
  }

  /**
   * One request to Facebook's API. A read whose answer cannot be read is asked once more with fresh
   * tokens and doc ids (a stale doc id reads that way); a send is never asked twice.
   */
  private async web<T>(recipe: Recipe<T>): Promise<Read<T>> {
    const first = await this.webOnce(recipe);
    if (first.ok || recipe.retry === "never" || first.kind !== "other") return first;
    this.creds = null;
    return await this.webOnce(recipe);
  }

  private async webOnce<T>(recipe: Recipe<T>): Promise<Read<T>> {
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
    if (kind !== "ok") {
      const said = errorOf(sent.value.body);
      const message = `Facebook answered ${sent.value.status} to ${recipe.name}${said === "" ? "" : `: ${said}`}`;
      return { ok: false, kind: kind === "rate-limited" ? "refused" : "other", message };
    }
    const value = recipe.parse(sent.value.body, creds.value);
    if (value !== null) return { ok: true, value };
    const said = errorOf(sent.value.body);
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
   * When the problem is a page state the reader may have cleared in the browser, probes the page
   * again (sharing a read already running), at most once a minute. A Helper problem does nothing:
   * there is no browser to ask. Before anything was tried, it reads at once; a state still
   * "unknown" after a try (a probe that failed) is asked again at most once a minute too.
   */
  async recheck(): Promise<void> {
    if (!this.ready() || this.access === "signed-in") return;
    // Nothing tried yet reads at once; after that, at most once a minute.
    if (this.running === null && this.lastTry > 0 && this.now() - this.lastTry < RECHECK_MS) return;
    await this.refresh().catch(() => undefined);
  }

  /** Why Messenger cannot be used now, as an Error. `page`: a PIN prompt is in the way too. */
  mustBeReady(page: boolean): void {
    const problem = this.problem();
    if (problem === null || (problem.key === "pin" && !page)) return;
    const tab = problem.key === "pin" && this.tabPath !== "" ? ` (tab: ${this.tabPath})` : "";
    throw new Error(`${whyNot(problem)}${tab}`);
  }

  /** `recheck`, then `mustBeReady`: the start of every tool. */
  async ensureReady(page: boolean): Promise<void> {
    await this.recheck();
    this.mustBeReady(page);
  }

  /** The conversations for a tool: the last read when under two minutes old, else a read. */
  async list(): Promise<ThreadRow[]> {
    await this.ensureReady(false);
    const fresh = this.state.readAt > 0 && this.now() - this.state.readAt < CACHE_MS;
    if (!fresh) await this.refresh();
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
    this.api.log("thread_api_failed", { message: viaApi.message.slice(0, 200) });
    const read = await this.readInPage(id, max);
    return { read, via: "page", note: `Facebook's internal API failed (${viaApi.message})` };
  }

  /** The thread's page, read in the one tab: the last `max` messages, pictures inside. */
  private async readInPage(id: string, max: number): Promise<ThreadRead> {
    this.mustBeReady(true);
    const read = await this.call(threadCode(max, id, this.isE2ee(id)), parseThread, {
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
   * (`threadHistory`, one message): no thread there means encrypted. When the API cannot tell, the
   * page is used, which works for either kind. An id this plugin has never seen is refused.
   */
  async routeOf(id: string): Promise<SendRoute> {
    const encrypted: SendRoute = { route: "page", why: "it is end-to-end encrypted" };
    if (this.isE2ee(id)) return encrypted;
    if (this.row(id) === undefined) {
      throw new Error(
        `Not sent: ${id} is not a conversation from messenger_threads. List the conversations first and use an id from there.`,
      );
    }
    if (this.plain.has(id)) return { route: "api", why: "" };
    const asked = await this.web(threadHistory(id, 1, this.people));
    if (asked.ok && asked.value !== "missing") {
      this.plain.add(id);
      return { route: "api", why: "" };
    }
    if (asked.ok) {
      await this.markE2ee(id);
      return encrypted;
    }
    if (asked.kind === "refused") throw new Error(`Not sent: ${asked.message}`);
    return {
      route: "page",
      why: `Facebook's internal API could not say whether it is end-to-end encrypted (${asked.message})`,
    };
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
      const done = await this.call(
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
