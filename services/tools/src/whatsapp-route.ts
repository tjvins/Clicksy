import { parseCrewReply, planEventDayMessages, todayInTimeZone } from "@phos/studio-core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { scheduleActivity } from "./activity";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { loadStudioData, readMappingProfile, type CopyUse } from "./studio-data";
import { logToolCall } from "./tools-route";
import { readIncoming, readLinkQr, readLinkStatus, requireStudioSession, findStudioSession, sendWhatsAppText, startLinking, unlinkNumber } from "./whatsapp";

export const SEND_TOOL = "sendWhatsAppText";
export const REPLY_TOOL = "readWhatsAppReply";
export const MAX_TEXT_LENGTH = 2000;
export const MAX_REPLY_NUMBERS = 200;

// 11 to 15 digits: a 10-digit Indian mobile without 91 would be read as another country's number
const whatsappNumber = z.string().regex(/^[1-9]\d{10,14}$/);

const sendInput = z.strictObject({ number: whatsappNumber, text: z.string().trim().min(1).max(MAX_TEXT_LENGTH) });

// Replies are read for one day at most, and only from numbers phOS itself messaged
const repliesInput = z.strictObject({
  since: z.number().int().positive(),
  numbers: z.array(whatsappNumber).min(1).max(MAX_REPLY_NUMBERS),
});

async function readJson(c: Context<AppEnv>): Promise<unknown> {
  return c.req.json().catch(() => null);
}

/**
 * Mac app only, never over MCP. Each studio reaches only its own gateway session, chosen from the verified Google
 * account, never from the request
 */
export const whatsappRoute = new Hono<AppEnv>();

whatsappRoute.get("/status", async (c) => {
  const studio = findStudioSession(c.env, c.get("studioId"));
  if (!studio) return c.json({ enabled: false });
  const status = await readLinkStatus(studio, c.get("correlationId"));
  return c.json({ enabled: true, ...status });
});

whatsappRoute.post("/link", async (c) => {
  try {
    await startLinking(requireStudioSession(c.env, c.get("studioId")), c.get("correlationId"));
    logToolCall(c, "linkWhatsApp", null);
    return c.json({ started: true });
  } catch (err) {
    logToolCall(c, "linkWhatsApp", null, err);
    throw err;
  }
});

whatsappRoute.get("/qr", async (c) => {
  const qr = await readLinkQr(requireStudioSession(c.env, c.get("studioId")), c.get("correlationId"));
  return c.json({ qr });
});

whatsappRoute.post("/unlink", async (c) => {
  try {
    await unlinkNumber(requireStudioSession(c.env, c.get("studioId")), c.get("correlationId"));
    logToolCall(c, "unlinkWhatsApp", null);
    return c.json({ unlinked: true });
  } catch (err) {
    logToolCall(c, "unlinkWhatsApp", null, err);
    throw err;
  }
});

/** The owner tapped Send on a previewed message, or switched on event-day reminders, in the Mac app */
whatsappRoute.post("/send", async (c) => {
  try {
    const studio = requireStudioSession(c.env, c.get("studioId"));
    const input = sendInput.safeParse(await readJson(c));
    if (!input.success) {
      throw new AppError(400, "INVALID_INPUT", `Send a number of 11 to 15 digits with the country code first (919876543210) and a text of 1 to ${MAX_TEXT_LENGTH} characters`);
    }
    await sendWhatsAppText(studio, input.data.number, input.data.text, c.get("correlationId"));
    logToolCall(c, SEND_TOOL, null);
    return c.json({ sent: true });
  } catch (err) {
    logToolCall(c, SEND_TOOL, null, err);
    throw err;
  }
});

/**
 * Replies from crew phOS messaged. Reply text is untrusted: only OK, Done and Reached are recognised (`word`), the
 * rest is shown to the owner as text and never acted on
 */
whatsappRoute.post("/replies", async (c) => {
  const studio = requireStudioSession(c.env, c.get("studioId"));
  const input = repliesInput.safeParse(await readJson(c));
  if (!input.success) throw new AppError(400, "INVALID_INPUT", `Send since (epoch milliseconds) and 1 to ${MAX_REPLY_NUMBERS} numbers phOS messaged`);
  const oldest = Date.now() - 24 * 60 * 60 * 1000;
  const numbers = new Set(input.data.numbers);
  const incoming = await readIncoming(studio, Math.max(input.data.since, oldest), c.get("correlationId"));
  const replies = incoming.messages.filter((message) => numbers.has(message.number)).map((message) => ({ ...message, word: parseCrewReply(message.text) }));
  for (const reply of replies) {
    scheduleActivity(c.executionCtx, c.get("googleAccessToken"), { time: new Date(), app: "Mac app", tool: REPLY_TOOL, result: reply.word ?? "other", correlationId: c.get("correlationId") });
  }
  return c.json({ replies, complete: incoming.complete });
});

/**
 * Today's event-day reminders and check-ins, worked out from the schedule and team tabs. The Mac sends them while it
 * is on, paced, and only once the owner switched event-day messages on
 */
whatsappRoute.get("/today", async (c) => {
  requireStudioSession(c.env, c.get("studioId"));
  const token = c.get("googleAccessToken");
  const copy = { uses: [] as CopyUse[], isReload: false };
  const profile = await readMappingProfile(token, copy);
  const data = await loadStudioData(token, profile, ["TeamMember", "Booking", "Event", "CrewAssignment", "Project"], copy, false);
  const today = todayInTimeZone(profile.timezone, new Date());
  return c.json({ today, timezone: profile.timezone, messages: planEventDayMessages(data, today) });
});
