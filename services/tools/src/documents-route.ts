import {
  answerWithTool,
  buildDocumentInstruction,
  describeDateCheck,
  detectDocumentType,
  DOCUMENT_READING_JSON_SCHEMA,
  documentReadingSchema,
  findChangeTool,
  findTool,
  planDocumentChanges,
  todayInTimeZone,
  type CalendarDate,
  type ChangeTool,
  type DocumentChange,
  type MappingProfile,
  type Proposal,
} from "@phos/studio-core";
import { Hono, type Context } from "hono";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { holdCharge, metered } from "./billing/meter";
import { GeminiUsage, generateJson } from "./gemini";
import { writeLog } from "./log";
import { proposeChange } from "./changes-route";
import { loadStudioData, readMappingProfile } from "./studio-data";
import { logToolCall } from "./tools-route";

/** Phone photos of invitation cards run to a few MB; Gemini takes inline files up to about 20 MB per request */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const READ_DEADLINE_MS = 25_000;
/** A record kind the studio may simply not keep: no tab for it is not worth telling the owner about */
const OPTIONAL_TOOLS = new Set(["addEvent", "addClient"]);

type ProposedDocumentChange = { tool: string; args: DocumentChange["args"]; proposal: Proposal };

export const documentsRoute = new Hono<AppEnv>();

/**
 * Reads one dropped image or PDF into change proposals. The file goes to Gemini once and is never stored or logged;
 * nothing is written to a sheet here: each proposal waits for the owner's Confirm on /v1/changes/apply
 */
documentsRoute.post("/read", async (c) => {
  const apiKey = c.env.GEMINI_API_KEY;
  if (!apiKey) throw new AppError(503, "AI_UNAVAILABLE", "phOS's AI is not set up on this server yet");
  const bytes = await readFile(c);
  const mimeType = detectDocumentType(bytes);
  if (mimeType === null) throw new AppError(415, "UNSUPPORTED_FILE", "phOS reads photos, screenshots and PDFs only");

  // A drop counts as the config's drop weight; an unreadable one, or any failure, is given back
  const hold = await holdCharge(c, { kind: "drop" });
  const usage = new GeminiUsage();
  return c.json(
    await metered(c, hold, async () => ({ value: await readDocument(c, apiKey, bytes, mimeType, usage), used: { kind: "drop", tokens: usage.tokens() } })),
  );
});

async function readDocument(c: Context<AppEnv>, apiKey: string, bytes: Uint8Array, mimeType: NonNullable<ReturnType<typeof detectDocumentType>>, usage: GeminiUsage) {
  const token = c.get("googleAccessToken");
  const profile = await readMappingProfile(token);
  const today = todayInTimeZone(profile.timezone, new Date());
  const answer = await generateJson(apiKey, {
    system: buildDocumentInstruction(today),
    text: "Read the attached document.",
    file: { mimeType, data: encodeBase64(bytes) },
    schema: DOCUMENT_READING_JSON_SCHEMA,
    skipThinking: true,
    signal: AbortSignal.timeout(READ_DEADLINE_MS),
    usage,
  }).finally(() => writeLog("info", "gemini usage", { correlationId: c.get("correlationId"), kind: "drop", mimeType, ...usage.toLog() }));
  const reading = documentReadingSchema.safeParse(answer);
  if (!reading.success) {
    logToolCall(c, "readDocument", null, new AppError(422, "UNREADABLE_DOCUMENT", "Unreadable"));
    throw new AppError(422, "UNREADABLE_DOCUMENT", "phOS could not read that document. Try a clearer photo");
  }
  const plan = planDocumentChanges(reading.data, today);
  logToolCall(c, "readDocument", { kind: plan.kind });

  const { changes, notes } = await proposeAll(c, plan.changes, profile);
  const schedule = await checkDates(token, profile, plan.eventDates, today);
  return { kind: plan.kind, changes, questions: [...plan.questions, ...notes], schedule };
}

async function readFile(c: Context<AppEnv>): Promise<Uint8Array> {
  if (Number(c.req.header("Content-Length") ?? "0") > MAX_DOCUMENT_BYTES) throw tooLarge();
  const body = c.req.raw.body;
  if (!body) throw empty();
  // Read as a stream and stopped at the limit, so a body with no length cannot be buffered whole
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > MAX_DOCUMENT_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(next.value);
  }
  if (size === 0) throw empty();
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function empty() {
  return new AppError(400, "INVALID_INPUT", "Send one photo, screenshot or PDF");
}

function tooLarge() {
  return new AppError(413, "FILE_TOO_LARGE", "That file is over 10 MB. Send a smaller photo or PDF");
}

/** btoa takes a binary string; built in chunks so a large file does not overflow the argument list */
export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Each change is planned against a fresh read, as a typed one is; a refusal becomes a line for the owner */
async function proposeAll(c: Context<AppEnv>, planned: DocumentChange[], profile: MappingProfile) {
  const token = c.get("googleAccessToken");
  const changes: ProposedDocumentChange[] = [];
  const notes: string[] = [];
  for (const change of planned) {
    const tool = findChangeTool(change.tool);
    if (!tool) throw new Error(`document plan named unknown change tool ${change.tool}`);
    try {
      const { plan, args } = await proposeKeptFields(token, tool, change.args, profile);
      logToolCall(c, tool.name, plan);
      if (plan.kind === "proposal") changes.push({ tool: tool.name, args, proposal: plan });
      else if (!(plan.kind === "no_tab" && OPTIONAL_TOOLS.has(tool.name))) notes.push(plan.message);
    } catch (err) {
      logToolCall(c, tool.name, null, err);
      throw err;
    }
  }
  return { changes, notes };
}

/**
 * A document shows more than a studio may keep (a UPI reference, a venue): a field the tab has no column for is left
 * out rather than refusing the whole record, which is what a typed change does
 */
async function proposeKeptFields(token: string, tool: ChangeTool, args: DocumentChange["args"], profile: MappingProfile) {
  let fields = args.fields;
  for (;;) {
    const { plan } = await proposeChange(token, tool, { fields }, profile);
    if (plan.kind !== "unmapped_field" || !(plan.field in fields)) return { plan, args: { fields } };
    const { [plan.field]: _dropped, ...kept } = fields;
    fields = kept;
  }
}

async function checkDates(token: string, profile: MappingProfile, dates: CalendarDate[], today: CalendarDate): Promise<string[]> {
  const unique = [...new Set(dates)];
  if (unique.length === 0) return [];
  const tool = findTool("checkAvailability");
  if (!tool) throw new Error("checkAvailability is missing from the tool registry");
  const data = await loadStudioData(token, profile, tool.entities);
  return unique.map((date) => {
    const { result, warnings } = answerWithTool(tool, data, { date }, { today });
    const availability = (result as { kind: string }).kind === "ok" ? (result as Parameters<typeof describeDateCheck>[1]) : null;
    return describeDateCheck(date, availability, warnings.length > 0);
  });
}
