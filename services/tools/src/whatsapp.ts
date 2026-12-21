import { z } from "zod";
import type { Env } from "./env";
import { AppError } from "./errors";
import { writeLog } from "./log";

/*
 * The one place phOS talks to WhatsApp: the OpenWA gateway at sanguvo.clevotics.com, reached only from the Worker.
 * Ported from the Clevotics invoice app's client. phOS only reads the session and sends texts the owner approved; it
 * never starts, links, logs out, updates or deletes anything in OpenWA (owner decision 2026-12-21). Each studio has its own gateway session and a key limited to that
 * session (OpenWA `allowedSessions`); the owner enters both in the Mac app, which keeps them in its Keychain and sends
 * them with each WhatsApp call. Holding a key limited to one session is the authority for that session, so the Worker
 * stores nothing and holds no gateway key. The key travels in a header, never a URL, because a URL ends up in proxy
 * logs. The host is fixed here rather than configurable, so nothing can point a key at another server
 */
const GATEWAY = "https://sanguvo.clevotics.com/api/sessions";
const TIMEOUT_MS = 15_000;

export const SESSION_HEADER = "X-WhatsApp-Session";
export const KEY_HEADER = "X-WhatsApp-Key";

export type StudioSession = { session: string; key: string };

const sessionHeaders = z.strictObject({ session: z.uuid(), key: z.string().min(8).max(512).regex(/^[\x21-\x7e]+$/) });

type ConnectionHeaders = { session: string | undefined; key: string | undefined };

/**
 * The connection the Mac sent, or null when the owner has not entered one; a malformed one is refused. A connection
 * entered by ID alone uses the WHATSAPP_DEMO_KEY Worker secret; OpenWA limits that key to the demo session, so any
 * other ID is refused by the gateway
 */
export function readStudioSession(env: Env, headers: ConnectionHeaders): StudioSession | null {
  if (!headers.session && !headers.key) return null;
  const isDemo = !headers.key && !!env.WHATSAPP_DEMO_KEY;
  const parsed = sessionHeaders.safeParse(isDemo ? { session: headers.session?.toLowerCase(), key: env.WHATSAPP_DEMO_KEY } : headers);
  if (!parsed.success) throw new AppError(400, "WHATSAPP_DETAILS_INVALID", "The connection ID or connection key is not in the right format. Check them and try again");
  return parsed.data;
}

export function requireStudioSession(env: Env, headers: ConnectionHeaders): StudioSession {
  const studio = readStudioSession(env, headers);
  if (!studio) throw new AppError(403, "WHATSAPP_NOT_ENABLED", "WhatsApp is not set up for this studio yet");
  return studio;
}

type GatewayReply = { status: number; body: unknown };

/**
 * One call to the studio's own session. A missing or cut-off reply becomes WHATSAPP_NO_REPLY; the gateway's own
 * error text can echo numbers or message text, so only its status is logged and nothing is passed on
 */
async function callGateway(studio: StudioSession, method: "GET" | "POST", path: string, correlationId: string, body?: unknown): Promise<GatewayReply> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${GATEWAY}/${encodeURIComponent(studio.session)}${path}`, {
      method,
      headers: { "X-API-Key": studio.key, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await res.text();
  } catch (err) {
    writeLog("warn", "whatsapp gateway unreachable", { correlationId, path: path.split("?")[0], error: err instanceof Error ? err.message : String(err) });
    throw new AppError(502, "WHATSAPP_NO_REPLY", "WhatsApp did not answer. Check the studio phone before trying again");
  }
  if (!res.ok) writeLog("warn", "whatsapp gateway refused", { correlationId, path: path.split("?")[0], status: res.status });
  // A key for another session, or a wrong key, is refused by OpenWA with 401 or 403; a session ID it does not know, 404
  if (res.status === 401 || res.status === 403) throw new AppError(403, "WHATSAPP_WRONG_KEY", "The connection key does not match this connection ID. Check the key phOS sent you");
  if (res.status === 404 && path === "") throw new AppError(404, "WHATSAPP_WRONG_SESSION", "phOS could not find this connection ID. Check the ID phOS sent you");
  try {
    return { status: res.status, body: text === "" ? null : JSON.parse(text) };
  } catch {
    return { status: res.status, body: null };
  }
}

/** `number` is digits only, country code first (919876543210) */
export async function sendWhatsAppText(studio: StudioSession, number: string, text: string, correlationId: string): Promise<void> {
  const reply = await callGateway(studio, "POST", "/messages/send-text", correlationId, { chatId: `${number}@c.us`, text });
  if (reply.status < 200 || reply.status >= 300) {
    throw new AppError(502, "WHATSAPP_SEND_FAILED", "WhatsApp did not send the message. Check that the studio number is still linked");
  }
}

export type LinkState = "connected" | "needs_scan" | "starting" | "logged_out" | "problem";

const sessionSchema = z.looseObject({ status: z.string(), phone: z.string().nullish() });

// OpenWA reports READY when linked and QR_READY while waiting for a scan; the other words are mapped by meaning
function toLinkState(status: string): LinkState {
  const word = status.toLowerCase();
  if (["ready", "connected", "working", "authenticated"].includes(word)) return "connected";
  if (["qr_ready", "scan_qr", "scan_qr_code", "qr"].includes(word)) return "needs_scan";
  if (["initializing", "starting", "connecting", "loading"].includes(word)) return "starting";
  if (["disconnected", "logged_out", "stopped", "created", "idle"].includes(word)) return "logged_out";
  return "problem";
}

export async function readLinkStatus(studio: StudioSession, correlationId: string): Promise<{ state: LinkState; number: string | null }> {
  const reply = await callGateway(studio, "GET", "", correlationId);
  const session = sessionSchema.safeParse(reply.body);
  if (reply.status !== 200 || !session.success) throw new AppError(502, "WHATSAPP_STATUS_UNKNOWN", "Could not read the WhatsApp connection. Try again in a minute");
  const state = toLinkState(session.data.status);
  const number = state === "connected" && session.data.phone ? session.data.phone.replace(/\D/g, "") : null;
  return { state, number };
}

export type IncomingMessage = { number: string; text: string; time: string };

const MAX_REPLY_TEXT = 500;
const messagesSchema = z.looseObject({
  messages: z.array(z.looseObject({ from: z.string().nullish(), body: z.string().nullish(), direction: z.string().nullish(), timestamp: z.number().nullish() })),
});

const PAGE_SIZE = 100;
const MAX_PAGES = 10;

/**
 * Text messages received since `since` (epoch ms), newest first. The studio number also gets client messages, so the
 * whole window is paged through; `complete` is false when it held more than 1,000, and the caller reads again
 */
export async function readIncoming(studio: StudioSession, since: number, correlationId: string): Promise<{ messages: IncomingMessage[]; complete: boolean }> {
  const messages: IncomingMessage[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = new URLSearchParams({ direction: "incoming", since: String(since), limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE), inlineMedia: "false" });
    const reply = await callGateway(studio, "GET", `/messages?${query}`, correlationId);
    const list = messagesSchema.safeParse(reply.body);
    if (reply.status !== 200 || !list.success) throw new AppError(502, "WHATSAPP_REPLIES_FAILED", "Could not read WhatsApp replies. phOS will try again");
    messages.push(...toIncoming(list.data.messages));
    if (list.data.messages.length < PAGE_SIZE) return { messages, complete: true };
  }
  writeLog("warn", "whatsapp replies window over the page limit", { correlationId, pages: MAX_PAGES });
  return { messages, complete: false };
}

function toIncoming(list: z.infer<typeof messagesSchema>["messages"]): IncomingMessage[] {
  return list.flatMap((message) => {
    if (message.direction && message.direction.toLowerCase() !== "incoming") return [];
    const number = (message.from ?? "").split("@")[0]?.replace(/\D/g, "") ?? "";
    if (!number || !message.body || !message.timestamp) return [];
    return [{ number, text: message.body.slice(0, MAX_REPLY_TEXT), time: new Date(message.timestamp * 1000).toISOString() }];
  });
}
