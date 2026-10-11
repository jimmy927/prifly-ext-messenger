/**
 * The only module that touches `api.helper`. It turns the three ways a Helper call can end (a value,
 * `{state: "unknown"}`, a rejection with a `HelperError`) into one small result the rest of the
 * plugin switches on, keeps the one background tab, and sets the pace once.
 *
 * The Helper's `tab` only FINDS an open tab matching the URL, else creates one; it never navigates.
 * So the tab is always asked for `/messages/` (any messages page counts) and never for a thread:
 * moving to a conversation is done by the code string itself (`pageGoTo`), and when that had to do a
 * full page load the code answers `{navigated: "reload"}` and is run once more here.
 *
 * Commands that must run on the page they navigated to are run one at a time (`sequence`), so another
 * flow cannot move the tab between a fill's tab call and its code.
 *
 * The Helper's types are not in `@prifly/extension-api` yet: `helper-types.ts` holds them, and
 * `api.helper` is read as a field that may be absent.
 */

import type { ExtensionApi } from "@prifly/extension-api";
import type { ExtensionHelperApi, ExtensionHelperStatus } from "./helper-types";
import { BASE_URL } from "./selectors";

/** All of this plugin's calls share one lane, so they are paced as one person would be. */
export const SITE = "facebook.com";

export type FailKind =
  | "not-paired"
  | "offline"
  | "no-user-scripts"
  | "timeout"
  | "unknown"
  | "other";
export type Outcome = { ok: true; value: unknown } | { ok: false; kind: FailKind; message: string };

/** Why the Helper cannot be used now, or "ready". */
export type Readiness =
  | "ready"
  | "no-helper"
  | "not-installed"
  | "needs-pairing"
  | "offline"
  | "no-user-scripts";

export type RunOptions = {
  /** A selector to wait for before the code runs. */
  waitFor?: string;
  /** The selector to wait for before the code runs again after it asked for a reload. */
  reloadWaitFor?: string;
  retry: "safe" | "never";
  timeoutMs?: number;
};

/** The calls of a sequence, which hold the lock already. */
export type Calls = {
  ensureTab(options?: { active?: boolean }): Promise<Outcome>;
  run(code: string, options: RunOptions): Promise<Outcome>;
};

export type Helper = Calls & {
  readiness(): Readiness;
  /** One handler; a second call replaces it. */
  onStatus(handler: () => void): void;
  /** Runs `body` with nothing else of this plugin touching the tab until it ends. */
  sequence<T>(body: (calls: Calls) => Promise<T>): Promise<T>;
};

type WithHelper = ExtensionApi & { helper?: ExtensionHelperApi };

const KINDS: readonly string[] = ["not-paired", "offline", "no-user-scripts", "timeout"];

function failure(caught: unknown): Outcome {
  const found =
    typeof caught === "object" && caught !== null ? (caught as Record<string, unknown>) : {};
  const kind = typeof found["kind"] === "string" ? found["kind"] : "other";
  const message = caught instanceof Error ? caught.message : String(found["message"] ?? caught);
  return { ok: false, kind: KINDS.includes(kind) ? (kind as FailKind) : "other", message };
}

const LOST: Outcome = { ok: false, kind: "unknown", message: "The browser's answer was lost." };

function isUnknown(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { state?: unknown }).state === "unknown"
  );
}

function wantsReload(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { navigated?: unknown }).navigated === "reload"
  );
}

const NONE: Outcome = { ok: false, kind: "not-paired", message: "No prifly Helper." };

class Link implements Helper {
  private readonly helper: ExtensionHelperApi | undefined;
  private tabId: number | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(helper: ExtensionHelperApi | undefined) {
    this.helper = helper;
  }

  status(): ExtensionHelperStatus | null {
    try {
      return this.helper?.status() ?? null;
    } catch {
      return null;
    }
  }

  readiness(): Readiness {
    const now = this.status();
    if (this.helper === undefined || now === null) return "no-helper";
    if (now.state !== "connected") return now.state;
    return now.userScripts ? "ready" : "no-user-scripts";
  }

  onStatus(handler: () => void): void {
    this.helper?.onStatus(handler);
  }

  /** One at a time, in the order asked; a failure of one does not stop the next. */
  sequence<T>(body: (calls: Calls) => Promise<T>): Promise<T> {
    const turn = this.chain.then(() =>
      body({
        ensureTab: (options) => this.tab(options),
        run: (code, options) => this.runNow(code, options),
      }),
    );
    this.chain = turn.catch(() => undefined);
    return turn;
  }

  ensureTab(options: { active?: boolean } = {}): Promise<Outcome> {
    return this.sequence((calls) => calls.ensureTab(options));
  }

  run(code: string, options: RunOptions): Promise<Outcome> {
    return this.sequence((calls) => calls.run(code, options));
  }

  private async tab(options: { active?: boolean } = {}): Promise<Outcome> {
    if (this.helper === undefined) return NONE;
    try {
      const tab = await this.helper.tab(BASE_URL, {
        site: SITE,
        match: "prefix",
        reuse: true,
        active: options.active === true,
      });
      if (isUnknown(tab)) return LOST;
      if ("tabId" in tab) this.tabId = tab.tabId;
      return { ok: true, value: tab };
    } catch (caught) {
      return failure(caught);
    }
  }

  private async runOnce(code: string, options: RunOptions, waitFor?: string): Promise<Outcome> {
    if (this.helper === undefined) return NONE;
    try {
      const answer = await this.helper.run(this.tabId ?? BASE_URL, code, {
        site: SITE,
        world: "MAIN",
        retry: options.retry,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(waitFor === undefined ? {} : { waitFor: { selector: waitFor, timeoutMs: 15000 } }),
      });
      return isUnknown(answer) || !("value" in answer) ? LOST : { ok: true, value: answer.value };
    } catch (caught) {
      // The tab may be the reader's closed one: find or open it again next time.
      this.tabId = null;
      return failure(caught);
    }
  }

  private async runNow(code: string, options: RunOptions): Promise<Outcome> {
    if (this.tabId === null) {
      const tab = await this.tab();
      if (!tab.ok) return tab;
    }
    const first = await this.runOnce(code, options, options.waitFor);
    if (!first.ok || !wantsReload(first.value)) return first;
    // A full page load was started: the same code, once more, on the page that arrives.
    return await this.runOnce(code, options, options.reloadWaitFor ?? options.waitFor);
  }
}

export function createHelper(api: ExtensionApi): Helper {
  const helper = (api as WithHelper).helper;
  if (helper !== undefined) {
    try {
      helper.pace(SITE, { gapMs: 4000, jitter: 0.5, maxPerHour: 60 });
    } catch (caught) {
      api.log("pace_failed", {
        message: caught instanceof Error ? caught.message : String(caught),
      });
    }
  }
  return new Link(helper);
}
