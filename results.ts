/**
 * What the page code returns, read tolerantly: it crosses a boundary, so one odd value is repaired
 * or dropped, never allowed to blank the list. A result that is not even an object of the right
 * shape reads as null, and the caller treats that as a failed read.
 */

export type ProbeState = "signed-in" | "signed-out" | "checkpoint" | "pin-needed";
export type Evidence = {
  url: string;
  pinInputs: number;
  visiblePinInDialog: boolean;
  labelMatched: string;
  dialogs: number;
};
export type Probe = {
  state: ProbeState;
  user: string;
  lang: string;
  /** What the page showed of a PIN prompt; counts and the path only, no message content. */
  evidence: Evidence;
};
export type Folder = "inbox" | "requests";
export type ThreadRow = {
  id: string;
  e2ee: boolean;
  name: string;
  snippet: string;
  at: string;
  unread: boolean;
  isGroup: boolean;
  folder: Folder;
};
export type PictureRef = { src: string; dataUrl?: string };
export type Message = {
  from: string;
  mine: boolean;
  at: string;
  text: string;
  images: PictureRef[];
};
/** A conversation read; `e2ee` when it is end-to-end encrypted (read in the page). */
export type ThreadRead = { name: string; e2ee: boolean; messages: Message[] };
export type SendResult = { filled: boolean; sent: boolean; reason: string };
export type Tokens = {
  fbDtsg: string;
  lsd: string;
  userId: string;
  docIds: Record<string, string>;
};

const STATES: readonly string[] = ["signed-in", "signed-out", "checkpoint", "pin-needed"];

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" ? String(value) : "";
}

export function parseProbe(value: unknown): Probe | null {
  const found = record(value);
  const state = text(found?.["state"]);
  if (found === null || !STATES.includes(state)) return null;
  const shown = record(found["evidence"]);
  const count = (v: unknown): number => (typeof v === "number" ? v : 0);
  return {
    state: state as ProbeState,
    user: text(found["user"]),
    lang: text(found["lang"]),
    evidence: {
      url: text(shown?.["url"]),
      pinInputs: count(shown?.["pinInputs"]),
      visiblePinInDialog: shown?.["visiblePinInDialog"] === true,
      labelMatched: text(shown?.["labelMatched"]),
      dialogs: count(shown?.["dialogs"]),
    },
  };
}

export function parseRow(value: unknown, folder: Folder): ThreadRow | null {
  const found = record(value);
  const id = text(found?.["id"]);
  if (found === null || id === "") return null;
  return {
    id,
    e2ee: found["e2ee"] === true,
    name: text(found["name"]) || "Unnamed conversation",
    snippet: text(found["snippet"]),
    at: text(found["at"]),
    unread: found["unread"] === true,
    isGroup: found["isGroup"] === true,
    folder,
  };
}

/** The rows of a threads result, every one stamped with the folder that was read. */
export function parseThreads(value: unknown, folder: Folder): ThreadRow[] | null {
  const list = record(value)?.["threads"];
  if (!Array.isArray(list)) return null;
  const seen = new Set<string>();
  const rows: ThreadRow[] = [];
  for (const item of list) {
    const row = parseRow(item, folder);
    if (row === null || seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  return rows;
}

function parsePicture(value: unknown): PictureRef | null {
  const found = record(value);
  const src = text(found?.["src"]);
  const dataUrl = text(found?.["dataUrl"]);
  if (found === null || (src === "" && dataUrl === "")) return null;
  return dataUrl.startsWith("data:") ? { src, dataUrl } : { src };
}

function parseMessage(value: unknown): Message | null {
  const found = record(value);
  if (found === null) return null;
  const images = Array.isArray(found["images"])
    ? found["images"].flatMap((i) => parsePicture(i) ?? [])
    : [];
  const body = text(found["text"]);
  if (body === "" && images.length === 0) return null;
  return {
    from: text(found["from"]) || "Unknown",
    mine: found["mine"] === true,
    at: text(found["at"]),
    text: body,
    images,
  };
}

export function parseThread(value: unknown): ThreadRead | null {
  const found = record(value);
  const list = found?.["messages"];
  if (found === null || !Array.isArray(list)) return null;
  return {
    name: text(found["name"]),
    e2ee: found["e2ee"] === true,
    messages: list.flatMap((m) => parseMessage(m) ?? []),
  };
}

export function parseSend(value: unknown): SendResult | null {
  const found = record(value);
  if (found === null || typeof found["filled"] !== "boolean") return null;
  return { filled: found["filled"], sent: found["sent"] === true, reason: text(found["reason"]) };
}

/**
 * Tokens need `fb_dtsg`, `lsd` and the user id (a signed-out page says "0"); a doc id that is not
 * all digits is dropped.
 */
export function parseTokens(value: unknown): Tokens | null {
  const found = record(value);
  const fbDtsg = text(found?.["fb_dtsg"]);
  const lsd = text(found?.["lsd"]);
  const userId = text(found?.["userId"]);
  if (fbDtsg === "" || lsd === "" || userId === "" || userId === "0") return null;
  const docIds: Record<string, string> = {};
  for (const [name, id] of Object.entries(record(found?.["docIds"]) ?? {})) {
    if (/^[0-9]{6,}$/.test(text(id))) docIds[name] = text(id);
  }
  return { fbDtsg, lsd, userId, docIds };
}
