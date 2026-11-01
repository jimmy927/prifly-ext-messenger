/**
 * Answers of Facebook's internal API, in the shapes seen live on 2026-10-14 (docs/page-notes.md),
 * cut down to the fields `graph.ts` reads plus a few it ignores, with invented people and text. The
 * fake Helper answers a fetch by its friendly name from these.
 *
 * As live: the list has no end-to-end encrypted chat (Ada, 1001, is only in the page's rail), and a
 * thread's participants carry ids only, so its senders are named from the list.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURES } from "./page-env";

export const ME = "9000";

function actor(id: string, name: string) {
  return { admin_type: null, node: { messaging_actor: { id, name, __typename: "User" } } };
}

function last(snippet: string, sender: string) {
  return { nodes: [{ snippet, message_sender: { messaging_actor: { id: sender } } }] };
}

export const LIST = {
  data: {
    viewer: {
      message_threads: {
        nodes: [
          {
            id: "bWVzc2FnZV90aHJlYWQ6MTAwMg",
            thread_key: { thread_fbid: "1002", other_user_id: null },
            thread_type: "GROUP",
            name: "Weekend crew",
            unread_count: 0,
            messages_count: 120,
            updated_time_precise: "1760100000000",
            folder: "INBOX",
            last_message: last("see you at 5", "1004"),
            all_participants: {
              edges: [actor("1004", "Grace Hopper"), actor(ME, "Test Reader")],
            },
          },
          {
            thread_key: { thread_fbid: null, other_user_id: "1003" },
            thread_type: "ONE_TO_ONE",
            name: null,
            unread_count: 0,
            updated_time_precise: "1760000000000",
            folder: "INBOX",
            last_message: last("Thanks!", "1003"),
            all_participants: {
              edges: [actor("1003", "Charles Babbage"), actor(ME, "Test Reader")],
            },
          },
          {
            // A group with no name of its own: named after the others in it.
            thread_key: { thread_fbid: "1005", other_user_id: null },
            thread_type: "GROUP",
            name: null,
            unread_count: 2,
            updated_time_precise: "1750000000000",
            folder: "INBOX",
            last_message: last("old news", "1006"),
            all_participants: {
              edges: [actor("1006", "Alan Turing"), actor("1007", "Joan Clarke"), actor(ME, "Me")],
            },
          },
          { thread_key: null },
        ],
      },
    },
  },
  extensions: { is_final: true },
};

export const GROUP_THREAD = {
  data: {
    message_thread: {
      name: "Weekend crew",
      thread_key: { thread_fbid: "1002", other_user_id: null },
      thread_type: "GROUP",
      all_participants: {
        nodes: [
          { messaging_actor: { id: "1004", __typename: "User" } },
          { messaging_actor: { id: ME, __typename: "User" } },
        ],
      },
      messages: {
        page_info: { has_previous_page: true },
        nodes: [
          {
            __typename: "UserMessage",
            message_sender: { id: "1004", email: "1004@facebook.com" },
            timestamp_precise: "1760100000000",
            message: { text: "see you at 5" },
          },
          {
            __typename: "UserMessage",
            message_sender: { id: ME, email: `${ME}@facebook.com` },
            timestamp_precise: "1760100060000",
            message: { text: "On my way" },
            blob_attachments: [
              {
                __typename: "MessageImage",
                large_preview: { uri: "https://scontent.example/x.jpg" },
              },
            ],
          },
        ],
      },
    },
  },
};

/** The blobs seen live on 2026-11-01 (test/fixtures/blobs): a `MessageImage` and a `MessageVideo`. */
export const IMAGE_BLOB = JSON.parse(
  readFileSync(join(FIXTURES, "blobs", "message-image.json"), "utf8"),
) as Record<string, unknown>;
export const VIDEO_BLOB = JSON.parse(
  readFileSync(join(FIXTURES, "blobs", "message-video.json"), "utf8"),
) as Record<string, unknown>;

/** `GROUP_THREAD` with one message holding two pictures (ids 111, 222) and a video. */
export const PHOTO_THREAD = {
  data: {
    message_thread: {
      ...GROUP_THREAD.data.message_thread,
      messages: {
        nodes: [
          {
            __typename: "UserMessage",
            message_sender: { id: "1004", email: "1004@facebook.com" },
            timestamp_precise: "1760100000000",
            message: { text: "look" },
            blob_attachments: [
              { ...IMAGE_BLOB, legacy_attachment_id: "111" },
              { ...IMAGE_BLOB, legacy_attachment_id: "222" },
              VIDEO_BLOB,
            ] as Record<string, unknown>[],
          },
        ],
      },
    },
  },
};

/** What `/mercury/attachments/photo/` answered in fbchat's day, for a photo. */
export function photoRedirect(url: string): string {
  const escaped = url.replaceAll("/", "\\/");
  return `for (;;);{"__ar":1,"jsmods":{"require":[["Bootloader","enableBootload",[],[{}]],["ServerRedirect","redirectPageTo",[],["${escaped}",true,false]]]},"payload":null}`;
}

/** An end-to-end encrypted chat is not in Facebook's store: the answer has no thread. */
export const NO_THREAD = { data: { message_thread: null } };

export const SENT =
  'for (;;);{"__ar":1,"payload":{"actions":[{"message_id":"mid.$abc","thread_fbid":"1002"}]}}';

export type Answer = {
  status?: number;
  url?: string;
  body: string;
  /** Cookies the browser holds; the fake hands back those the request asked for. */
  cookies?: Record<string, string>;
};

/**
 * The saved facebook.com/messages/ answers (test/fixtures/html/facebook-*.html) for each page state,
 * with the final URL the browser would report and the cookies it holds in that state.
 */
export const SITE_PAGES: Record<
  string,
  { file: string; url: string; cookies: Record<string, string> }
> = {
  "signed-in": {
    file: "facebook-signed-in",
    url: "https://www.facebook.com/messages/",
    cookies: { c_user: ME },
  },
  "signed-out": {
    file: "facebook-signed-out",
    url: "https://www.facebook.com/login/?next=https%3A%2F%2Fwww.facebook.com%2Fmessages%2F",
    cookies: {},
  },
  checkpoint: {
    file: "facebook-checkpoint",
    url: "https://www.facebook.com/checkpoint/1501092823525282/",
    cookies: { c_user: ME },
  },
};

/** The saved page of a state as the fake browser answers a GET of /messages/. */
export function sitePage(state: string): Answer {
  const page = SITE_PAGES[state];
  if (page === undefined) throw new Error(`No saved facebook.com page for ${state}`);
  return {
    url: page.url,
    cookies: page.cookies,
    body: readFileSync(join(FIXTURES, "html", `${page.file}.html`), "utf8"),
  };
}

/** The default answer to each request, by friendly name and, for a thread, by the id asked for. */
export function defaultAnswer(name: string, form: URLSearchParams): Answer | null {
  if (name === "MessengerGraphQLThreadlistFetcher") return { body: JSON.stringify(LIST) };
  if (name === "MessengerGraphQLThreadFetcher") {
    const variables = JSON.parse(form.get("variables") ?? "{}") as { id?: string };
    // 1001 (Ada) is the end-to-end encrypted chat; every other id has a thread in the store.
    return { body: JSON.stringify(variables.id === "1001" ? NO_THREAD : GROUP_THREAD) };
  }
  if (name === "messaging.send") return { body: SENT };
  return null;
}
