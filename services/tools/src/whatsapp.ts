import { z } from "zod";
import type { Env } from "./env";
import { AppError } from "./errors";
import { writeLog } from "./log";

/*
 * The one place phOS talks to WhatsApp: the OpenWA gateway at sanguvo.clevotics.com, reached only from the Worker.
 * Ported from the Clevotics invoice app's client. Each studio has its own gateway session and a key limited to that
 * session, created by the operator on request and kept in the WHATSAPP_STUDIOS secret; the Worker never holds the
 * admin key. The key travels in a header, never a URL, because a URL ends up in proxy logs. The host is fixed here
 * rather than configurable, so nothing can point a key at another server
 */
const GATEWAY = "https://sanguvo.clevotics.com/api/sessions";
const TIMEOUT_MS = 15_000;

export type StudioSession = { session: string; key: string };

const studiosSchema = z.record(z.string().min(1), z.strictObject({ session: z.uuid(), key: z.string().min(8) }));

/** The verified Google account's own session, or null when WhatsApp is not set up for it */
export function findStudioSession(env: Env, studioId: string): StudioSession | null {
  if (!env.WHATSAPP_STUDIOS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(env.WHATSAPP_STUDIOS);
  } catch {
    throw new Error("WHATSAPP_STUDIOS is not JSON; expected { \"<google sub>\": { \"session\": \"<uuid>\", \"key\": \"<key>\" } }");
  }
  const studios = studiosSchema.safeParse(parsed);
  if (!studios.success) throw new Error(`WHATSAPP_STUDIOS has an invalid entry: ${studios.error.issues[0]?.path.join(".") ?? "?"}`);
  return studios.data[studioId] ?? null;
}

export function requireStudioSession(env: Env, studioId: string): StudioSession {
  const studio = findStudioSession(env, studioId);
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

/** Starts the session so it shows a QR to scan; an already started session is fine */
export async function startLinking(studio: StudioSession, correlationId: string): Promise<void> {
  const reply = await callGateway(studio, "POST", "/start", correlationId);
  if (reply.status >= 500) throw new AppError(502, "WHATSAPP_START_FAILED", "WhatsApp could not start linking. Try again in a minute");
}

const qrSchema = z.looseObject({ qrCode: z.string().startsWith("data:image/png;base64,").max(200_000) });

export async function readLinkQr(studio: StudioSession, correlationId: string): Promise<string | null> {
  const reply = await callGateway(studio, "GET", "/qr", correlationId);
  // 400: the QR is not ready yet or the number is already linked; the app keeps asking for the status
  if (reply.status === 400 || reply.status === 404) return null;
  const qr = qrSchema.safeParse(reply.body);
  if (reply.status !== 200 || !qr.success) throw new AppError(502, "WHATSAPP_QR_FAILED", "Could not get the WhatsApp QR code. Try again");
  return qr.data.qrCode;
}

export async function unlinkNumber(studio: StudioSession, correlationId: string): Promise<void> {
  const reply = await callGateway(studio, "POST", "/logout", correlationId);
  // 400: not started, 409: no linked device; either way nothing is linked any more
  if (reply.status >= 200 && reply.status < 300) return;
  if (reply.status === 400 || reply.status === 409) return;
  throw new AppError(502, "WHATSAPP_UNLINK_FAILED", "WhatsApp did not unlink the number. Try again, or unlink phOS from Linked devices on the studio phone");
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
