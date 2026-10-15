/**
 * The Messenger tab route: page code run in the one background tab. Only a read or send in an
 * end-to-end encrypted chat, or a list asked to include the encrypted chats, comes here; nothing in
 * the background and nothing on the API route does. It also holds what only the tab can see: the
 * PIN prompt (`probe`, `reprobe`) and the left rail (`rail`).
 */

import type { ExtensionApi } from "@prifly/extension-api";
import type { Clock } from "./clock";
import type { Calls, Helper, RunOptions } from "./helper";
import type { Read } from "./list";
import { PAGE_VERSION, probeCode, reprobeCode, threadsCode } from "./page";
import { type Probe, parseProbe, parseThreads, type ThreadRow } from "./results";
import { SELECTORS } from "./selectors";

/** A tab that shows the PIN prompt is reloaded once to see it again, and not oftener than this. */
export const RELOAD_MS = 10 * 60_000;

export class TabRoute {
  /** The path of the tab when it was last probed. */
  path = "";
  private lastReload = -RELOAD_MS;
  private readonly helper: Helper;
  private readonly api: ExtensionApi;
  private readonly clock: Clock;

  constructor(helper: Helper, api: ExtensionApi, clock: Clock) {
    this.helper = helper;
    this.api = api;
    this.clock = clock;
  }

  /** Runs page code and reads its answer; `via` is the calls of a sequence that holds the lock. */
  async call<T>(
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
   * The page state as the tab shows it. A PIN prompt may be a tab opened before the unlock, which
   * a reload shows as unlocked (`reprobe`).
   */
  async probe(): Promise<Read<Probe>> {
    let probe = await this.call(probeCode(), parseProbe, { retry: "safe" });
    if (probe.ok && probe.value.state === "pin-needed") probe = await this.reprobe(probe.value);
    if (probe.ok) this.path = probe.value.evidence.url;
    return probe;
  }

  /**
   * A PIN prompt may be a tab opened before the unlock, which only a reload shows as unlocked: the
   * tab is reloaded once (the Helper runs the code again on the page that arrives) and looked at
   * again. Part of the same probe; not before ten minutes have passed since the last reload.
   */
  private async reprobe(seen: Probe): Promise<Read<Probe>> {
    const first: Read<Probe> = { ok: true, value: seen };
    if (this.clock.now() - this.lastReload < RELOAD_MS) return first;
    this.lastReload = this.clock.now();
    const again = await this.call(reprobeCode(), parseProbe, {
      retry: "safe",
      reloadWaitFor: SELECTORS.main,
    });
    if (again.ok) return again;
    // A reload that did not come back leaves the first sight standing.
    this.api.log("reprobe_failed", { kind: again.kind, message: again.message.slice(0, 200) });
    return first;
  }

  /** The conversations in the page's left rail, encrypted ones included. */
  rail(limit: number): Promise<Read<ThreadRow[]>> {
    return this.call(threadsCode(limit), (v) => parseThreads(v, "inbox"), {
      waitFor: SELECTORS.threadLink,
      retry: "safe",
    });
  }
}
