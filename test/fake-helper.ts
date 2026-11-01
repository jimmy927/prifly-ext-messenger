/**
 * A fake of `api.helper`. Its status is set by the test; `run` answers by the kind of code it is
 * given (the comment on the first line of every string `page.ts` makes) from recorded page results
 * in `fixtures/pages/*.json`; `fetch` answers by the request's friendly name from `fake-graph.ts`.
 * Every call, `pace` included, is recorded.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ExtensionHelperApi,
  ExtensionHelperStatus,
  HelperFetchRequest,
  HelperLookup,
  HelperTarget,
} from "@prifly/extension-api";
import { SITE_URL } from "../site";
import { type Answer, defaultAnswer, SITE_PAGES, sitePage } from "./fake-graph";
import { FIXTURES } from "./page-env";

/** What the Helper rejects with; `kind` is what the plugin branches on. */
export class HelperError extends Error {
  readonly kind: string;
  constructor(kind: string, message = kind) {
    super(message);
    this.kind = kind;
  }
}

export type FetchCall = {
  method: "fetch";
  name: string;
  request: HelperFetchRequest;
  form: URLSearchParams;
  options: Record<string, unknown>;
};

export type Call =
  | { method: "tab"; url: string; active: boolean; options: Record<string, unknown> }
  | {
      method: "run";
      target: HelperTarget;
      kind: string;
      code: string;
      options: Record<string, unknown>;
    }
  | FetchCall
  | { method: "pace"; site: string; pace: { gapMs: number; jitter?: number; maxPerHour?: number } };

export type FakeHelper = {
  helper: ExtensionHelperApi;
  status: ExtensionHelperStatus;
  setStatus(next: Partial<ExtensionHelperStatus>): void;
  /** Replaces the answer for one kind of code: `probe`, `threads`, `thread`, `send`, `tokens`. */
  answer(kind: string, value: unknown): void;
  /** The next `run` of this kind answers this, then the recorded answer again. */
  answerOnce(kind: string, value: unknown): void;
  /** Which saved facebook.com/messages/ page the fetch of it gets: signed-in, signed-out, checkpoint. */
  siteIs(state: string): void;
  /** Replaces the answer to a fetch by friendly name; a function sees the form. */
  answerFetch(name: string, answer: Answer | ((form: URLSearchParams) => Answer)): void;
  /** The next fetch rejects with a HelperError of this kind, or (with "lost") answers unknown. */
  failNextFetch(kind: string): void;
  /** Awaited inside every `tab` call, after it is recorded: lets a test act between the tab and the run. */
  onTab(hook: () => Promise<void>): void;
  /** The next `run` (of this kind of code, when `only` is given) rejects with a HelperError of this kind. */
  failNext(kind: string, only?: string): void;
  /** The next `run` resolves `{state: "unknown"}`: the browser's answer was lost. */
  loseNext(): void;
  calls: Call[];
  runs(kind?: string): Extract<Call, { method: "run" }>[];
  fetches(name?: string): FetchCall[];
  tabs(): Extract<Call, { method: "tab" }>[];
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

function nameOf(request: HelperFetchRequest): string {
  if (request.url.includes("/messaging/send/")) return "messaging.send";
  if (request.url.includes("/mercury/attachments/photo/")) return "photo.full";
  return request.headers?.["x-fb-friendly-name"] ?? request.url;
}

/** The cookies the request asked for are the ones handed back, as the Helper does. */
function reply(request: HelperFetchRequest, answer: Answer, asked: string[]) {
  const held = Object.entries(answer.cookies ?? {}).filter(([cookie]) => asked.includes(cookie));
  return {
    status: answer.status ?? 200,
    statusText: "",
    url: answer.url ?? request.url,
    headers: {},
    body: answer.body,
    cookies: Object.fromEntries(held),
  };
}

export function fakeHelper(
  pages: string[] = ["signed-in"],
  status: Partial<ExtensionHelperStatus> = {},
): FakeHelper {
  const answers = loadPages(...pages);
  // The saved facebook.com page the fetch of /messages/ gets: the state the tab fixtures name.
  let siteState = pages.find((page) => page in SITE_PAGES) ?? "signed-in";
  const fetchAnswers = new Map<string, Answer | ((form: URLSearchParams) => Answer)>();
  const calls: Call[] = [];
  let handler: ((status: ExtensionHelperStatus) => void) | undefined;
  let failure: string | null = null;
  let failureOnly: string | undefined;
  let fetchFailure: string | null = null;
  let lose = false;
  let tabHook: (() => Promise<void>) | undefined;
  const once: Record<string, unknown[]> = {};
  const fake: FakeHelper = {
    status: { ...CONNECTED, ...status },
    setStatus(next) {
      fake.status = { ...fake.status, ...next };
      handler?.(fake.status);
    },
    answer: (kind, value) => {
      answers[kind] = value;
    },
    answerOnce: (kind, value) => {
      once[kind] = [...(once[kind] ?? []), value];
    },
    siteIs: (state) => {
      siteState = state;
    },
    answerFetch: (name, answer) => {
      fetchAnswers.set(name, answer);
    },
    failNextFetch: (kind) => {
      fetchFailure = kind;
    },
    failNext: (kind, only) => {
      failure = kind;
      failureOnly = only;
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
    fetches: (name) =>
      calls.filter(
        (c): c is FetchCall => c.method === "fetch" && (name === undefined || c.name === name),
      ),
    tabs: () => calls.filter((c): c is Extract<Call, { method: "tab" }> => c.method === "tab"),
    helper: {
      status: () => fake.status,
      onStatus: (given) => {
        handler = given;
      },
      fetch: async (request, options = {}) => {
        const name = nameOf(request);
        const form = new URLSearchParams(request.body ?? "");
        calls.push({ method: "fetch", name, request, form, options: { ...options } });
        if (fetchFailure !== null) {
          const kind = fetchFailure;
          fetchFailure = null;
          if (kind === "lost") return { state: "unknown", commandId: "f1" };
          throw new HelperError(kind);
        }
        const given = fetchAnswers.get(name);
        const fallback = (req: HelperFetchRequest, n: string, f: URLSearchParams) =>
          req.url === SITE_URL ? sitePage(siteState) : defaultAnswer(n, f);
        const answer =
          typeof given === "function" ? given(form) : (given ?? fallback(request, name, form));
        if (answer === null) throw new HelperError("refused", `No fake answer for ${name}`);
        return reply(request, answer, options.cookies ?? []);
      },
      tab: async (target, options = {}) => {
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
        if (failure !== null && (failureOnly === undefined || failureOnly === kind)) {
          const kindOfFailure = failure;
          failure = null;
          throw new HelperError(kindOfFailure);
        }
        if (lose) {
          lose = false;
          return { state: "unknown", commandId: "c1" };
        }
        // The probe after a reload answers as the probe unless it was given its own.
        const key =
          kind === "reprobe" && !("reprobe" in answers) && (once["reprobe"]?.length ?? 0) === 0
            ? "probe"
            : kind;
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
