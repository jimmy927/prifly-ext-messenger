/**
 * The code strings sent into the reader's Facebook tab (`api.helper.run`, MAIN world). They are data:
 * a Messenger change is a new release of this plugin, never a change to the Helper.
 *
 * The page is used only for what Facebook's API (`web.ts`) cannot do: the probe (signed in,
 * checkpoint, PIN), the tokens the API needs, end-to-end encrypted chats (read and send), and the
 * list from the left rail when the API fails.
 *
 * Each string is a self-contained `(async () => { ... })()`. The functions of `page-fns.ts` are put
 * in with `fn.toString()`, the inputs are embedded as JSON, and the value it ends in is plain JSON
 * stamped with `version`. The first line is a comment naming the kind, which the tests' fake Helper
 * answers by.
 *
 * The one tab is only ever pointed at /messages/ by the Helper. The code strings that need another
 * page go there themselves (`pageGoTo`): nothing if already there, else a click on the rail's link
 * (a single-page navigation, as a person would), else a full load, answered at once as
 * `{navigated: "reload"}` so that `helper.ts` runs the same code again on the new page.
 */

import { threadUrl } from "./format";
import {
  type Nav,
  pageAt,
  pageCaretAtEnd,
  pageComposer,
  pageDraft,
  pageEmbed,
  pageFetchImage,
  pageGather,
  pageGoTo,
  pageHas,
  pageImages,
  pageKey,
  pageMessage,
  pageMessages,
  pageNavigate,
  pagePin,
  pageProbe,
  pageReprobe,
  pageSend,
  pageSleep,
  pageState,
  pageSubmit,
  pageTexts,
  pageThread,
  pageThreadOf,
  pageThreads,
  pageUnread,
  pageUser,
  pageVisible,
  type ThreadArgs,
} from "./page-fns";
import { pageTokens } from "./page-tokens";
import { BASE_URL, LIMITS, REQUESTS_URL, SELECTORS, TABLE } from "./selectors";
import { DOC_NAMES } from "./web";

export const PAGE_VERSION = "2026-10-b";

export type CodeKind = "probe" | "reprobe" | "threads" | "thread" | "send" | "tokens";

type PageFn = (...args: never[]) => unknown;

const NAV_HELPERS = [pageAt, pageGoTo, pageNavigate];

/** The string for one kind: the helper functions it needs, then the main one called with the inputs. */
function build(kind: CodeKind, main: PageFn, helpers: PageFn[], args: unknown): string {
  const source = [...helpers, main].map((fn) => fn.toString()).join("\n");
  const call = `${main.name}(document, ${JSON.stringify(TABLE)}, ${JSON.stringify(args)})`;
  return `/* messenger:${kind} ${PAGE_VERSION} */\n(async () => {\n${source}\nreturn await ${call};\n})()`;
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Where a conversation's page is, how to click to it from the rail, and its element to wait for. */
export function threadNav(id: string, e2ee: boolean, selector: string): Nav {
  const safe = encodeURIComponent(id);
  return {
    here: [`^/messages/(e2ee/)?t/${escaped(safe)}/?$`],
    links: [`/messages/t/${safe}`, `/messages/e2ee/t/${safe}`],
    url: threadUrl(id, e2ee),
    selector,
    tries: LIMITS.navTries,
  };
}

/** The inbox list: any messages page shows it, so only a requests page needs a move. */
export function inboxNav(): Nav {
  return {
    here: ["^/messages/?$", "^/messages/(e2ee/)?t/"],
    links: ["/messages"],
    url: BASE_URL,
    selector: SELECTORS.threadLink,
    tries: LIMITS.navTries,
  };
}

export function requestsNav(): Nav {
  return {
    here: ["^/messages/requests"],
    links: ["/messages/requests"],
    url: REQUESTS_URL,
    selector: SELECTORS.threadLink,
    tries: LIMITS.navTries,
  };
}

/** `{state: "signed-in" | "signed-out" | "checkpoint" | "pin-needed", user, lang}`; no navigation. */
export function probeCode(): string {
  const helpers = [pageHas, pageVisible, pagePin, pageState, pageUser];
  return build("probe", pageProbe, helpers, { version: PAGE_VERSION });
}

/** The probe after one full reload of the tab; the Helper runs it again on the page that arrives. */
export function reprobeCode(): string {
  const helpers = [pageHas, pageVisible, pagePin, pageState, pageUser, pageProbe];
  return build("reprobe", pageReprobe, helpers, { version: PAGE_VERSION });
}

/** `{threads: [{id, e2ee, name, snippet, at, unread, isGroup, folder}]}` from the left rail. */
export function threadsCode(limit: number, folder: "inbox" | "requests" = "inbox"): string {
  const helpers = [...NAV_HELPERS, pageTexts, pageHas, pageUnread, pageThreadOf];
  const nav = folder === "inbox" ? inboxNav() : requestsNav();
  return build("threads", pageThreads, helpers, { version: PAGE_VERSION, limit, folder, nav });
}

/**
 * `{messages: [{from, mine, at, text, images: [{src, dataUrl?}]}]}` of the conversation `id`: the code
 * goes to its page first. The pause between scrolls back is random between `pause.min` and
 * `pause.max` ms, a person's by default.
 */
export function threadCode(
  max: number,
  id: string,
  e2ee: boolean,
  pause = { min: LIMITS.pauseMin, max: LIMITS.pauseMax },
): string {
  const helpers = [
    ...NAV_HELPERS,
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
    nav: threadNav(id, e2ee, SELECTORS.messageArea),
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

/**
 * `{filled, sent, reason}`: goes to the conversation, puts the text in its composer and submits it.
 * Only for end-to-end encrypted chats, whose messages exist only in the page; only after the reader
 * confirmed the exact text.
 */
export function sendCode(
  text: string,
  id: string,
  e2ee: boolean,
  tries = LIMITS.navTries,
  submitTries = LIMITS.submitTries,
): string {
  const helpers = [...NAV_HELPERS, pageCaretAtEnd, pageComposer, pageDraft, pageSubmit];
  const nav = { ...threadNav(id, e2ee, SELECTORS.composer), tries };
  return build("send", pageSend, helpers, { version: PAGE_VERSION, text, nav, submitTries });
}

/** `{fb_dtsg, lsd, userId, docIds: {name: id}}`, read from the page; no navigation. */
export function tokensCode(): string {
  return build("tokens", pageTokens, [], { version: PAGE_VERSION, docNames: DOC_NAMES });
}
