/**
 * A fake of `api.helper`. Its status is set by the test; `run` answers by the kind of code it is
 * given (the comment on the first line of every string `page.ts` makes) from recorded page results
 * in `fixtures/pages/*.json`; every call, `pace` included, is recorded.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ExtensionHelperApi,
  ExtensionHelperStatus,
  HelperLookup,
  HelperTarget,
} from "../helper-types";
import { FIXTURES } from "./page-env";

/** What the Helper rejects with; `kind` is what the plugin branches on. */
export class HelperError extends Error {
  readonly kind: string;
  constructor(kind: string, message = kind) {
    super(message);
    this.kind = kind;
  }
}

export type Call =
  | { method: "tab"; url: string; active: boolean; options: Record<string, unknown> }
  | {
      method: "run";
      target: HelperTarget;
      kind: string;
      code: string;
      options: Record<string, unknown>;
    }
  | { method: "pace"; site: string; pace: { gapMs: number; jitter?: number; maxPerHour?: number } };

export type FakeHelper = {
  helper: ExtensionHelperApi;
  status: ExtensionHelperStatus;
  setStatus(next: Partial<ExtensionHelperStatus>): void;
  /** Replaces the answer for one kind of code: `probe`, `threads`, `threadsRequests`, `thread`, `draft`. */
  answer(kind: string, value: unknown): void;
  /** The next `run` of this kind answers this, then the recorded answer again. */
  answerOnce(kind: string, value: unknown): void;
  /** Awaited inside every `tab` call, after it is recorded: lets a test act between the tab and the run. */
  onTab(hook: () => Promise<void>): void;
  /** The next `run` rejects with a HelperError of this kind. */
  failNext(kind: string): void;
  /** The next `run` resolves `{state: "unknown"}`: the browser's answer was lost. */
  loseNext(): void;
  calls: Call[];
  runs(kind?: string): Extract<Call, { method: "run" }>[];
  tabs(): Extract<Call, { method: "tab" }>[];
  /** The page the one tab shows now. */
  url(): string;
};

export function loadPages(...names: string[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const name of names) {
    const file = readFileSync(join(FIXTURES, "pages", `${name}.json`), "utf8");
    Object.assign(merged, JSON.parse(file) as Record<string, unknown>);
  }
  return merged;
}

const CONNECTED: ExtensionHelperStatus = {
  state: "connected",
  userScripts: true,
  browser: "Chrome 154",
};

/** Which recorded answer a run gets; the probe after a reload answers as the probe unless given its own. */
function answerKey(
  kind: string,
  code: string,
  answers: Record<string, unknown>,
  once: Record<string, unknown[]>,
): string {
  if (kind === "reprobe" && !("reprobe" in answers) && (once["reprobe"]?.length ?? 0) === 0) {
    return "probe";
  }
  return kind === "threads" && code.includes('"folder":"requests"') ? "threadsRequests" : kind;
}

export function fakeHelper(
  pages: string[] = ["signed-in"],
  status: Partial<ExtensionHelperStatus> = {},
): FakeHelper {
  const answers = loadPages(...pages);
  const calls: Call[] = [];
  let handler: ((status: ExtensionHelperStatus) => void) | undefined;
  let failure: string | null = null;
  let lose = false;
  let tabHook: (() => Promise<void>) | undefined;
  const once: Record<string, unknown[]> = {};
  let url = "";
  const fake: FakeHelper = {
    status: { ...CONNECTED, ...status },
    setStatus(next) {
      fake.status = { ...fake.status, ...next };
      handler?.(fake.status);
    },
    answer: (kind, value) => {
      answers[kind] = value;
    },
    failNext: (kind) => {
      failure = kind;
    },
    answerOnce: (kind, value) => {
      once[kind] = [...(once[kind] ?? []), value];
    },
    onTab: (hook) => {
      tabHook = hook;
    },
    loseNext: () => {
      lose = true;
    },
    calls,
    runs: (kind) =>
      calls.filter(
        (c): c is Extract<Call, { method: "run" }> =>
          c.method === "run" && (kind === undefined || c.kind === kind),
      ),
    tabs: () => calls.filter((c): c is Extract<Call, { method: "tab" }> => c.method === "tab"),
    url: () => url,
    helper: {
      status: () => fake.status,
      onStatus: (given) => {
        handler = given;
      },
      fetch: async () => {
        throw new Error("The plugin must not fetch: reading is in-page code.");
      },
      tab: async (target, options = {}) => {
        url = target;
        calls.push({
          method: "tab",
          url: target,
          active: options.active === true,
          options: { ...options },
        });
        await tabHook?.();
        return {
          tabId: 7,
          url: target,
          created: calls.filter((c) => c.method === "tab").length === 1,
        };
      },
      run: async (target, code, options = {}) => {
        const kind = /\/\* messenger:(\w+) /.exec(code)?.[1] ?? "other";
        calls.push({ method: "run", target, kind, code, options: { ...options } });
        if (failure !== null) {
          const kindOfFailure = failure;
          failure = null;
          throw new HelperError(kindOfFailure);
        }
        if (lose) {
          lose = false;
          return { state: "unknown", commandId: "c1" };
        }
        const key = answerKey(kind, code, answers, once);
        const queued = once[key]?.shift();
        if (queued !== undefined) return { value: queued };
        if (!(key in answers))
          throw new HelperError("script", `No recorded page result for ${key}`);
        return { value: answers[key] };
      },
      screenshot: async () => {
        throw new Error("No screenshots in this plugin.");
      },
      pace: (site, pace) => void calls.push({ method: "pace", site, pace }),
      lookup: (): HelperLookup | null => null,
    },
  };
  return fake;
}
