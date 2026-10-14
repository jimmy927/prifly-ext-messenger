/**
 * Invented answers of Facebook's internal API, in the shapes `graph.ts` reads (see
 * docs/page-notes.md). The fake Helper answers a fetch by its friendly name from these.
 */

export const ME = "9000";

function actor(id: string, name: string) {
  return { node: { messaging_actor: { id, name, __typename: "User" } } };
}

export const LIST = {
  data: {
    viewer: {
      message_threads: {
        nodes: [
          {
            thread_key: { other_user_id: "1001", thread_fbid: null },
            thread_type: "ONE_TO_ONE",
            name: null,
            unread_count: 1,
            updated_time_precise: "1760191320000",
            last_message: { nodes: [{ snippet: "Can you look at the booking page?" }] },
            all_participants: { edges: [actor("1001", "Ada Lovelace"), actor(ME, "Test Reader")] },
          },
          {
            thread_key: { thread_fbid: "1002", other_user_id: null },
            thread_type: "GROUP",
            name: "Weekend crew",
            unread_count: 0,
            updated_time_precise: "1760100000000",
            last_message: { nodes: [{ snippet: "see you at 5" }] },
            all_participants: {
              edges: [actor("1004", "Grace Hopper"), actor(ME, "Test Reader")],
            },
          },
          {
            thread_key: { other_user_id: "1003" },
            thread_type: "ONE_TO_ONE",
            unread_count: 0,
            updated_time_precise: "1760000000000",
            last_message: { nodes: [{ snippet: "Thanks!" }] },
            all_participants: {
              edges: [actor("1003", "Charles Babbage"), actor(ME, "Test Reader")],
            },
          },
          { thread_key: null },
        ],
      },
    },
  },
};

export const GROUP_THREAD = {
  data: {
    message_thread: {
      name: "Weekend crew",
      thread_key: { thread_fbid: "1002" },
      all_participants: {
        nodes: [
          { messaging_actor: { id: "1004", name: "Grace Hopper" } },
          { messaging_actor: { id: ME, name: "Test Reader" } },
        ],
      },
      messages: {
        nodes: [
          {
            __typename: "UserMessage",
            message_sender: { id: "1004" },
            timestamp_precise: "1760100000000",
            message: { text: "see you at 5" },
          },
          {
            __typename: "UserMessage",
            message_sender: { id: ME },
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

/** An end-to-end encrypted chat is not in Facebook's store: the answer has no thread. */
export const NO_THREAD = { data: { message_thread: null } };

export const SENT =
  'for (;;);{"__ar":1,"payload":{"actions":[{"message_id":"mid.$abc","thread_fbid":"1002"}]}}';

export type Answer = { status?: number; url?: string; body: string };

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
