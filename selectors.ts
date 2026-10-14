/**
 * Everything the page code looks for in Facebook's Messenger web client: roles, aria labels, link
 * shapes and the words the page shows in English and Swedish. The table is sent into the tab as
 * JSON beside the code, so a Messenger change is a change to this file and nothing else.
 *
 * Every entry is UNVERIFIED until the live spike has run: see docs/page-notes.md, which says which
 * ones are guesses (all of them, at the time of writing).
 */

export const BASE_URL = "https://www.facebook.com/messages/";
export const REQUESTS_URL = "https://www.facebook.com/messages/requests/";
export const THREAD_URL = "https://www.facebook.com/messages/t/";
export const E2EE_THREAD_URL = "https://www.facebook.com/messages/e2ee/t/";

/** The words the page shows, lower-cased, English then Swedish. Matched with "contains". */
export const LABELS = {
  /** A conversation with a message the reader has not read. */
  unread: ["unread", "oläst", "olästa"],
  /** Menu words that contain "unread" without saying a conversation is. */
  notUnread: ["mark as unread", "markera som oläst"],
  /** A message row that is the reader's own. */
  mine: ["you sent", "you:", "du skickade", "du:"],
  /** The send button's accessible name: the hint first, matched with "contains". */
  sendHint: ["press enter to send", "tryck på enter för att skicka"],
  /** The send button's accessible name, matched whole. */
  send: ["send", "skicka"],
  /** The end-to-end encryption restore prompt that asks for the reader's PIN. */
  pin: [
    "enter your pin",
    "pin code",
    "restore chat history",
    "restore your chats",
    "ange din pin",
    "pin-kod",
    "återställ chatthistorik",
    "återställ dina chattar",
  ],
};

/** The patterns, as CSS selectors and path fragments. */
export const SELECTORS = {
  /** A conversation in the left rail; the href holds the thread id. */
  threadLink: 'a[href*="/messages/t/"], a[href*="/messages/e2ee/t/"]',
  /** The id of a thread out of a link's href, as a regular expression source. */
  threadPath: "/messages/(e2ee/)?t/([^/?#]+)",
  /** The container of one rail entry, around its link. */
  railRow: '[role="row"], [role="listitem"], li',
  /** The pictures of a rail entry: two or more means a group. */
  avatar: 'img, [role="img"]',
  /** The signed-out page. */
  loginForm: 'form[action*="login"], input[name="pass"], #login_form',
  /** The PIN field of the restore prompt. */
  pinInput:
    'input[type="password"], input[autocomplete="one-time-code"], input[inputmode="numeric"]',
  /** Where the page keeps who is signed in. */
  userLabel:
    '[role="banner"] [aria-label][role="link"], [role="navigation"] [aria-label][role="link"]',
  /** Path fragments of the pages Facebook sends a doubted session to. */
  checkpointPaths: ["/checkpoint/", "/challenge/", "/two_step_verification/"],
  /** The message composer: a Lexical editor. */
  composer: '[role="textbox"][contenteditable="true"]',
  /** Buttons of the main region, among which the thread's send button. */
  sendButton: '[role="button"][aria-label]',
  /** The main region of the page, where the open thread and its composer live. */
  main: '[role="main"]',
  /** What the thread read waits for before it runs. */
  messageArea: '[role="main"] [role="row"]',
  /** One message in the open thread. */
  messageRow: '[role="main"] [role="row"]',
  /** The part of a message row that holds the text. */
  messageText: '[dir="auto"]',
  /** A sender's name above a message, and a heading elsewhere. */
  rowHeading: 'h4, [role="heading"]',
  /** A message's time. */
  time: "time[datetime], abbr[aria-label], abbr[title]",
  /** A date separator between messages. */
  dateBreak: '[role="main"] [data-scope="date_break"], [role="main"] [role="separator"]',
  /** The open conversation's name, in the header of the thread. */
  threadTitle: '[role="main"] h1, [role="main"] [role="heading"][aria-level="1"]',
  /** The scrolling element that holds the messages. */
  scroller: '[role="main"] [role="grid"], [role="main"] [role="log"]',
  /** Pictures inside a message row. */
  image: "img",
};

/** Numbers the page code needs. */
export const LIMITS = {
  /** A picture smaller than this on a side is an avatar or an emoji. */
  imageMin: 64,
  /** Pictures turned into data URLs per thread, and the most bytes of each. */
  maxImages: 8,
  maxImageBytes: 4_000_000,
  /** The pause between scrolls back, in ms, a person's. */
  pauseMin: 600,
  pauseMax: 1400,
  /** Polls of 200 ms for a page to arrive after a click: 10 s. */
  navTries: 50,
  /** Scrolls back at most, whatever the thread. */
  maxScrolls: 25,
  /** Polls of 100 ms for the composer to empty after a send: 5 s. */
  submitTries: 50,
};

/** What is sent into the tab with every code string. */
export const TABLE = { ...SELECTORS, ...LIMITS, labels: LABELS };

export type Table = typeof TABLE;
