/**
 * The code strings sent into the reader's Facebook tab (`api.helper.run`, MAIN world). They are data:
 * a Messenger change is a new release of this plugin, never a change to the Helper.
 *
 * Each string is a self-contained `(async () => { ... })()`. The functions of `page-fns.ts` are put
 * in with `fn.toString()`, the inputs are embedded as JSON, and the value it ends in is plain JSON
 * stamped with `version`. The first line is a comment naming the kind, which the tests' fake Helper
 * answers by.
 */

import {
  pageCaretAtEnd,
  pageDraft,
  pageEmbed,
  pageFetchImage,
  pageGather,
  pageHas,
  pageImages,
  pageKey,
  pageMessage,
  pageMessages,
  pageProbe,
  pageSleep,
  pageState,
  pageTexts,
  pageThread,
  pageThreadOf,
  pageThreads,
  pageUnread,
  pageUser,
  type ThreadArgs,
} from "./page-fns";
import { LIMITS, TABLE } from "./selectors";

export const PAGE_VERSION = "2026-10-a";

export type CodeKind = "probe" | "threads" | "thread" | "draft";

type PageFn = (...args: never[]) => unknown;

/** The string for one kind: the helper functions it needs, then the main one called with the inputs. */
function build(kind: CodeKind, main: PageFn, helpers: PageFn[], args: unknown): string {
  const source = [...helpers, main].map((fn) => fn.toString()).join("\n");
  const call = `${main.name}(document, ${JSON.stringify(TABLE)}, ${JSON.stringify(args)})`;
  return `/* messenger:${kind} ${PAGE_VERSION} */\n(async () => {\n${source}\nreturn await ${call};\n})()`;
}

/** `{state: "signed-in" | "signed-out" | "checkpoint" | "pin-needed", user, lang}`. */
export function probeCode(): string {
  const helpers = [pageHas, pageState, pageUser];
  return build("probe", pageProbe, helpers, { version: PAGE_VERSION });
}

/** `{threads: [{id, e2ee, name, snippet, at, unread, isGroup, folder}]}` from the left rail. */
export function threadsCode(limit: number, folder: "inbox" | "requests" = "inbox"): string {
  const helpers = [pageTexts, pageHas, pageUnread, pageThreadOf];
  return build("threads", pageThreads, helpers, { version: PAGE_VERSION, limit, folder });
}

/**
 * `{messages: [{from, mine, at, text, images: [{src, dataUrl?}]}]}`, run on the thread's page. The
 * pause between scrolls back is random between `pause.min` and `pause.max` ms, a person's by default.
 */
export function threadCode(
  max: number,
  pause = { min: LIMITS.pauseMin, max: LIMITS.pauseMax },
): string {
  const helpers = [
    pageTexts,
    pageHas,
    pageImages,
    pageMessage,
    pageMessages,
    pageKey,
    pageSleep,
    pageGather,
    pageFetchImage,
    pageEmbed,
  ];
  const args: ThreadArgs = {
    version: PAGE_VERSION,
    max,
    pauseMin: pause.min,
    pauseMax: pause.max,
    maxScrolls: LIMITS.maxScrolls,
    maxImages: LIMITS.maxImages,
    maxImageBytes: LIMITS.maxImageBytes,
  };
  return build("thread", pageThread, helpers, args);
}

/** `{filled: boolean}`: the text in the composer, Enter never pressed. */
export function draftCode(text: string): string {
  return build("draft", pageDraft, [pageCaretAtEnd], { version: PAGE_VERSION, text });
}
