/**
 * The plugin's core: what it knows of the reader's Messenger, how it reads it through the Helper,
 * and when. The state is kept in `state.json`; reads go to the one background tab, paced by the
 * Helper; the poll loop wakes only while the Helper is connected with user scripts on, and reads
 * the list of conversations, never a thread, in the background.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import type { Calls, FailKind, Helper, RunOptions } from "./helper";
import {
  draftCode,
  openCode,
  PAGE_VERSION,
  probeCode,
  reprobeCode,
  threadCode,
  threadsCode,
} from "./page";
import { type Problem, problemOf, whyNot } from "./problem";
import {
  type DraftResult,
  type Folder,
  type Probe,
  type ProbeState,
  parseDraft,
  parseProbe,
  parseThread,
  parseThreads,
  type ThreadRead,
  type ThreadRow,
} from "./results";
import { SELECTORS } from "./selectors";
import { type State, saveState } from "./state";

export type Clock = { now(): number; timer(fn: () => void, ms: number): () => void };

export const realClock: Clock = {
  now: () => Date.now(),
  timer: (fn, ms) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
};

/** A read this young answers a tool without going to the browser. */
export const CACHE_MS = 120_000;
export const BACKOFF_MS = 30 * 60_000;
/** A page state (PIN, checkpoint, signed out) is looked at again at most this often. */
export const RECHECK_MS = 60_000;
/** A tab that shows the PIN prompt is reloaded once to see it again, and not oftener than this. */
export const RELOAD_MS = 10 * 60_000;
const LIST_LIMIT = 40;

export type Access = ProbeState | "unknown";
type Read<T> = { ok: true; value: T } | { ok: false; kind: FailKind; message: string };

export type Hooks = { changed(): void };

export class Messenger {
  access: Access = "unknown";
  lastError = "";
  showIgnored = false;
  private failures = 0;
  private backedOff = false;
  private lastTry = 0;
  private lastReload = -RELOAD_MS;
  private tabPath = "";
  private polls = 0;
  private running: Promise<void> | null = null;
  private ticking: Promise<void> | null = null;
  private cancel: (() => void) | null = null;
  private stopped = true;
  private wasReady = false;

  readonly api: ExtensionApi;
  readonly helper: Helper;
  readonly state: State;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly hooks: Hooks;

  constructor(
    api: ExtensionApi,
    helper: Helper,
    state: State,
    clock: Clock,
    random: () => number,
    hooks: Hooks,
  ) {
    this.api = api;
    this.helper = helper;
    this.state = state;
    this.clock = clock;
    this.random = random;
    this.hooks = hooks;
  }

  now(): number {
    return this.clock.now();
  }

  pollMinutes(): number {
    const value = this.api.settings?.["pollMinutes"];
    return typeof value === "number" && value >= 0 ? Math.min(value, 1440) : 5;
  }

  readRequests(): boolean {
    return this.api.settings?.["readRequests"] === true;
  }

  ready(): boolean {
    return this.helper.readiness() === "ready";
  }

  /** The one thing in the way, or null when the conversations can be read. */
  problem(): Problem | null {
    return problemOf(this.helper.readiness(), this.access);
  }

  /** Starts watching the Helper and polling; the function it returns stops both. */
  start(): () => void {
    this.stopped = false;
    this.wasReady = this.ready();
    this.helper.onStatus(() => this.statusChanged());
    if (this.wasReady && this.pollMinutes() > 0)
      this.ticking = this.refresh(false).catch(() => undefined);
    else this.schedule();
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

  settingsChanged(): void {
    this.schedule();
    this.hooks.changed();
  }

  private statusChanged(): void {
    const ready = this.ready();
    if (ready && !this.wasReady && this.pollMinutes() > 0)
      this.ticking = this.refresh(false).catch(() => undefined);
    this.wasReady = ready;
    this.hooks.changed();
  }

  /** The next poll: `pollMinutes` give or take 30 %, or 30 minutes while backed off. */
  private schedule(): void {
    this.cancel?.();
    this.cancel = null;
    const minutes = this.pollMinutes();
    if (this.stopped || minutes <= 0) return;
    const delay = this.backedOff
      ? BACKOFF_MS
      : Math.round(minutes * 60_000 * (0.7 + this.random() * 0.6));
    this.cancel = this.clock.timer(() => {
      this.ticking = this.tick();
    }, delay);
  }

  private async tick(): Promise<void> {
    if (!this.ready()) return this.schedule();
    await this.refresh(false).catch(() => undefined);
  }

  /** Reads the conversation list again (probe, then threads); concurrent callers share one read. */
  refresh(manual: boolean): Promise<void> {
    if (this.running === null) {
      this.running = this.readAll(manual).finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  /** For the chooser: reads when nothing was tried for two minutes. */
  async ensureFresh(): Promise<void> {
    await this.recheck();
    if (this.ready() && this.now() - this.lastTry > CACHE_MS) await this.refresh(false);
  }

  private async readAll(manual: boolean): Promise<void> {
    this.lastTry = this.now();
    this.polls++;
    try {
      await this.readInbox(manual || this.polls % 3 === 1);
    } catch (caught) {
      this.fail("other", caught instanceof Error ? caught.message : String(caught));
    }
    this.schedule();
    this.hooks.changed();
  }

  private fail(kind: FailKind, message: string): void {
    this.failures++;
    this.lastError = `${kind}: ${message}`;
    this.backedOff = this.failures >= 2;
    this.api.log("read_failed", { kind, message: message.slice(0, 200) });
  }

  private async readInbox(withRequests: boolean): Promise<void> {
    let probe = await this.call(probeCode(), parseProbe, { retry: "safe" });
    if (probe.ok && probe.value.state === "pin-needed") probe = await this.reprobe(probe.value);
    if (!probe.ok) return this.fail(probe.kind, probe.message);
    this.access = probe.value.state;
    this.tabPath = probe.value.evidence.url;
    this.api.log("probe", { state: probe.value.state, ...probe.value.evidence });
    if (probe.value.state !== "signed-in") {
      // Checkpoint, signed out, PIN: asking again soon would only look like what Facebook doubts.
      this.failures = 0;
      this.backedOff = true;
      return;
    }
    const inbox = await this.threadsOf("inbox");
    if (!inbox.ok) return this.fail(inbox.kind, inbox.message);
    let requests = this.state.threads.filter((row) => row.folder === "requests");
    if (this.readRequests() && withRequests) {
      const asked = await this.threadsOf("requests");
      if (asked.ok) requests = asked.value;
    }
    this.state.threads = [...inbox.value, ...requests];
    this.state.readAt = this.now();
    this.failures = 0;
    this.backedOff = false;
    this.lastError = "";
    await saveState(this.api.folder, this.state);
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

  private threadsOf(folder: Folder): Promise<Read<ThreadRow[]>> {
    return this.call(threadsCode(LIST_LIMIT, folder), (v) => parseThreads(v, folder), {
      waitFor: SELECTORS.threadLink,
      retry: "safe",
    });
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

  /**
   * When the problem is a page state the reader may have cleared in the browser, probes the page
   * again (sharing a read already running), at most once a minute. A Helper problem does nothing:
   * there is no browser to ask. A probe that sees the inbox clears the back-off and reads the list.
   */
  async recheck(): Promise<void> {
    const state = this.access;
    if (!this.ready() || state === "signed-in" || state === "unknown") return;
    if (this.running === null && this.now() - this.lastTry < RECHECK_MS) return;
    await this.refresh(false).catch(() => undefined);
  }

  /** `recheck`, then `mustBeReady`: the start of every tool that needs Messenger. */
  async ensureReady(): Promise<void> {
    if (this.ready()) await this.recheck();
    this.mustBeReady();
  }

  /** Why Messenger cannot be read now, as an Error; returns when it can. */
  mustBeReady(): void {
    const problem = this.problem();
    if (problem === null) return;
    const tab = problem.key === "setup:pin" && this.tabPath !== "" ? ` (tab: ${this.tabPath})` : "";
    throw new Error(`${whyNot(problem)}${tab}`);
  }

  /** The conversations for a tool: the cache when under two minutes old, else a read. */
  async list(): Promise<ThreadRow[]> {
    await this.ensureReady();
    const fresh = this.state.readAt > 0 && this.now() - this.state.readAt < CACHE_MS;
    if (!fresh) await this.refresh(false);
    this.mustBeReady();
    if (this.state.readAt === 0)
      throw new Error(`Messenger could not be read: ${this.lastError || "no answer"}.`);
    return this.state.threads.filter((row) => row.folder === "inbox" || this.readRequests());
  }

  row(id: string): ThreadRow | undefined {
    return this.state.threads.find((row) => row.id === id);
  }

  /** The thread's page, read in the one tab: the last `max` messages, pictures inside. */
  async readThread(id: string, max: number): Promise<ThreadRead> {
    await this.ensureReady();
    const read = await this.call(threadCode(max, id, this.e2ee(id)), parseThread, {
      reloadWaitFor: SELECTORS.messageArea,
      retry: "safe",
      timeoutMs: 120_000,
    });
    if (!read.ok) throw new Error(`The conversation could not be read: ${read.message}`);
    return read.value;
  }

  /** Puts the text in the composer of the thread's tab, which is brought to the front. */
  async fillComposer(id: string, text: string): Promise<DraftResult> {
    await this.ensureReady();
    // The tab call and the code that follows it are one turn: nothing else moves the tab between.
    return await this.helper.sequence(async (calls) => {
      const tab = await calls.ensureTab({ active: true });
      if (!tab.ok) return { filled: false, reason: tab.message };
      const done = await this.call(
        draftCode(text, id, this.e2ee(id)),
        parseDraft,
        { reloadWaitFor: SELECTORS.composer, retry: "never" },
        calls,
      );
      return done.ok ? done.value : { filled: false, reason: done.message };
    });
  }

  /** Whether the conversation is end-to-end encrypted, as far as the last read knows. */
  private e2ee(id: string): boolean {
    return this.row(id)?.e2ee ?? false;
  }

  /** Brings the Messenger tab to the front, and to the thread when one is named. */
  async openTab(id?: string): Promise<string> {
    const said = await this.helper.sequence(async (calls) => {
      const tab = await calls.ensureTab({ active: true });
      if (!tab.ok || id === undefined) return tab;
      return await calls.run(openCode(id, this.e2ee(id)), {
        reloadWaitFor: SELECTORS.messageArea,
        retry: "safe",
      });
    });
    return said.ok
      ? "Messenger is open in your browser."
      : `Could not open the tab: ${said.message}`;
  }

  knows(sessionId: string): boolean {
    return (
      (this.api.session?.(sessionId) ?? null) !== null ||
      this.api.sessions().some((s) => s.id === sessionId)
    );
  }

  /** The linked sessions of a conversation that still exist. */
  sessionsOf(id: string): string[] {
    return (this.state.links[id] ?? []).filter((sessionId) => this.knows(sessionId));
  }

  async save(): Promise<void> {
    await saveState(this.api.folder, this.state);
  }

  changed(): void {
    this.hooks.changed();
  }
}
