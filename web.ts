/**
 * The requests facebook.com's own web client sends, as recipes: what to ask for and how to read the
 * answer. Nothing here sends anything: `messenger.ts` does that through `helper.ts`, with the
 * browser's cookies.
 *
 * Reads are `POST /api/graphql/`, form-urlencoded, carrying the page's `fb_dtsg` and `lsd` (read from
 * the page once, `tokensCode`) and a `doc_id`. The two reads were checked live on 2026-10-14 with
 * the doc ids in `DOC_IDS`: the server still takes them, although facebook.com/messages itself no
 * longer loads these queries (it fills its list over Lightspeed), so the page lookup in
 * `pageTokens` finds nothing there and these ids are what is sent. The unencrypted send is
 * `POST /messaging/send/`, with the same tokens; it is still UNVERIFIED (docs/page-notes.md).
 */

import type { HelperFetchRequest } from "@prifly/extension-api";
import {
  parseSent,
  parseThreadHistory,
  parseThreadList,
  type Sent,
  type ThreadList,
} from "./graph";
import type { ThreadRead } from "./results";

export const ORIGIN = "https://www.facebook.com";
export const GRAPHQL_URL = `${ORIGIN}/api/graphql/`;
export const SEND_URL = `${ORIGIN}/messaging/send/`;

export type DocName = "MessengerGraphQLThreadlistFetcher" | "MessengerGraphQLThreadFetcher";

/**
 * The doc ids the server answered on 2026-10-14. A doc id the page itself has under the same query
 * name (`pageTokens`) is sent instead, but live the page has none.
 */
export const DOC_IDS: Record<DocName, string> = {
  MessengerGraphQLThreadlistFetcher: "3426149104143726",
  MessengerGraphQLThreadFetcher: "1498317363570230",
};

export const DOC_NAMES = Object.keys(DOC_IDS) as DocName[];

/** Which doc id each query is sent with, and where it came from: for the log. */
export function docIdsInUse(found: Record<string, string>): string {
  return DOC_NAMES.map((name) =>
    found[name] === undefined
      ? `${name}=${DOC_IDS[name]} (built in)`
      : `${name}=${found[name]} (page)`,
  ).join(", ");
}

/** What a request needs of the page. */
export type Creds = {
  fbDtsg: string;
  lsd: string;
  userId: string;
  docIds: Record<string, string>;
};

export type Recipe<T> = {
  /** For logs and the fake Helper: the friendly name of a GraphQL call, else the route. */
  name: string;
  /** A read can be sent again when the browser's answer is lost; a send never is. */
  retry: "safe" | "never";
  build(creds: Creds): HelperFetchRequest;
  parse(body: unknown, creds: Creds): T | null;
};

/** `"2"` and the sum of the character codes of `fb_dtsg`, as the web client sends it. */
export function jazoest(fbDtsg: string): string {
  let sum = 0;
  for (let i = 0; i < fbDtsg.length; i++) sum += fbDtsg.charCodeAt(i);
  return `2${sum}`;
}

function common(creds: Creds): Record<string, string> {
  return {
    av: creds.userId,
    __user: creds.userId,
    __a: "1",
    fb_dtsg: creds.fbDtsg,
    jazoest: jazoest(creds.fbDtsg),
    lsd: creds.lsd,
  };
}

function post(url: string, form: Record<string, string>, creds: Creds, friendly: string) {
  return {
    url,
    method: "POST",
    headers: {
      accept: "*/*",
      "content-type": "application/x-www-form-urlencoded",
      "x-fb-lsd": creds.lsd,
      ...(friendly === "" ? {} : { "x-fb-friendly-name": friendly }),
    },
    body: new URLSearchParams({ ...common(creds), ...form }).toString(),
    origin: ORIGIN,
    referer: `${ORIGIN}/messages/`,
  };
}

function graphql<T>(
  name: DocName,
  variables: Record<string, unknown>,
  parse: (body: unknown, creds: Creds) => T | null,
): Recipe<T> {
  return {
    name,
    retry: "safe",
    parse,
    build: (creds) =>
      post(
        GRAPHQL_URL,
        {
          fb_api_caller_class: "RelayModern",
          fb_api_req_friendly_name: name,
          server_timestamps: "true",
          variables: JSON.stringify(variables),
          doc_id: creds.docIds[name] ?? DOC_IDS[name],
        },
        creds,
        name,
      ),
  };
}

/**
 * The inbox's newest conversations, newest first, as Facebook orders them. End-to-end encrypted
 * chats are not in this answer (seen live): `messenger.ts` takes those from the page's rail.
 */
export function threadList(limit: number): Recipe<ThreadList> {
  return graphql(
    "MessengerGraphQLThreadlistFetcher",
    { limit, before: null, tags: ["INBOX"], includeDeliveryReceipts: false, includeSeqID: false },
    (body, creds) => parseThreadList(body, creds.userId),
  );
}

/**
 * One conversation's last `max` messages. An end-to-end encrypted chat is not in Facebook's store,
 * so its answer has no thread: `parseThreadHistory` says so with `missing`. `names` (id to name,
 * from the list) names the senders, since this answer carries only their ids.
 */
export function threadHistory(
  id: string,
  max: number,
  names: Record<string, string> = {},
): Recipe<ThreadRead | "missing"> {
  return graphql(
    "MessengerGraphQLThreadFetcher",
    { id, message_limit: max, load_messages: true, load_read_receipts: false, before: null },
    (body, creds) => parseThreadHistory(body, creds.userId, names),
  );
}

/** A random id the web client stamps a message with, so a resend is seen as the same message. */
export function offlineId(now: number, random: () => number): string {
  const low = BigInt(Math.floor(random() * 0x3fffff));
  return ((BigInt(now) << 22n) | low).toString();
}

/**
 * Sends a text to a person (`other_user_fbid`) or a group (`thread_fbid`). Never sent again.
 * UNVERIFIED: no live send has been made with it (docs/page-notes.md).
 */
export function sendText(
  id: string,
  isGroup: boolean,
  text: string,
  messageId: string,
  now: number,
): Recipe<Sent> {
  return {
    name: "messaging.send",
    retry: "never",
    parse: (body) => parseSent(body),
    build: (creds) => {
      const to: Record<string, string> = isGroup
        ? { thread_fbid: id }
        : {
            other_user_fbid: id,
            "specific_to_list[0]": `fbid:${id}`,
            "specific_to_list[1]": `fbid:${creds.userId}`,
          };
      return post(
        SEND_URL,
        {
          client: "mercury",
          action_type: "ma-type:user-generated-message",
          author: `fbid:${creds.userId}`,
          timestamp: String(now),
          source: "source:chat:web",
          body: text,
          html_body: "false",
          ui_push_phase: "V3",
          status: "0",
          offline_threading_id: messageId,
          message_id: messageId,
          has_attachment: "false",
          ...to,
        },
        creds,
        "",
      );
    },
  };
}

// ---------------------------------------------------------------------------------------------
// What a reply means.

export type Classification = "ok" | "signed-out" | "checkpoint" | "rate-limited" | "failed";

const CHECKPOINT = /\/(checkpoint|challenge|two_step_verification)(\/|$|\?)/;
const LOGIN = /\/login(\/|\.php|$|\?)/;

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** Says what a reply means, from its status, final URL and body. */
export function classify(reply: { status: number; url: string; body: string }): Classification {
  if (reply.status === 429) return "rate-limited";
  const path = pathOf(reply.url);
  if (CHECKPOINT.test(path) || /"checkpoint_required"|"__checkpoint"/.test(reply.body))
    return "checkpoint";
  // 1357001: "not logged in", the error the web client's endpoints answer a signed-out request with.
  if (LOGIN.test(path) || /"error":\s*1357001\b/.test(reply.body)) return "signed-out";
  return reply.status >= 400 ? "failed" : "ok";
}
