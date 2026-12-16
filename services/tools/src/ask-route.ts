import {
  answerWithTool,
  buildSheetMap,
  findGeneralWords,
  buildSystemInstruction,
  ENTITY_NAMES,
  fenceSheetData,
  findTool,
  needsGeneralTools,
  presentForModel,
  todayInTimeZone,
  TOOL_DECLARATIONS,
  type StudioData,
  dropEmptyArgs,
  type ToolAnswer,
  type ToolContext,
} from "@clicksy/studio-core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { generateContent, type GeminiContent, type GeminiPart } from "./gemini";
import { loadStudioData, readMappingProfile } from "./studio-data";
import { logToolCall } from "./tools-route";

const GENERAL_TOOL_NAMES = new Set(["getSheetMap", "queryRows"]);

/** Model turns per question; a question needing more tool rounds than this is answered with AI_NO_ANSWER */
const MAX_ROUNDS = 6;
const ASK_DEADLINE_MS = 24_000;
/** Tool runs per question across all turns; each one reads sheets and appends an activity row */
const MAX_TOOL_CALLS = 10;

const askInput = z.strictObject({
  question: z.string().trim().min(1).max(1000),
  // Recent turns kept by the Mac app; the Worker stores no conversation
  turns: z.array(z.strictObject({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).max(10).default([]),
});


export const askRoute = new Hono<AppEnv>();

askRoute.post("/", async (c) => {
  const apiKey = c.env.GEMINI_API_KEY;
  if (!apiKey) throw new AppError(503, "AI_UNAVAILABLE", "Clicksy's AI is not set up on this server yet");
  const input = askInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new AppError(400, "INVALID_INPUT", "Send a question of 1 to 1,000 characters and at most 10 recent turns");

  const token = c.get("googleAccessToken");
  const profile = await readMappingProfile(token);
  const syncedAt = new Date();
  // Read before the first model turn: the sheet map in the prompt lets the model name the owner's own tabs and columns
  const data = await loadStudioData(token, profile, ENTITY_NAMES, undefined, true);
  const session = new AskSession(c, { today: todayInTimeZone(profile.timezone, syncedAt) }, data);
  const system = buildSystemInstruction(session.nonce, session.ctx.today, profile.timezone, buildSheetMap(data.tabs));
  // A question naming one of the owner's own columns that no named tool reads can only be answered from the rows, so
  // the model is given only the general tools: it cannot reach for an unrelated named tool (M12, seen 2026-12-16)
  const isGeneral = needsGeneralTools(input.data.question, findGeneralWords(profile, data.tabs));
  const tools = isGeneral ? TOOL_DECLARATIONS.filter((tool) => GENERAL_TOOL_NAMES.has(tool.name)) : TOOL_DECLARATIONS;
  const contents: GeminiContent[] = [
    ...input.data.turns.map((turn): GeminiContent => ({ role: turn.role === "user" ? "user" : "model", parts: [{ text: turn.text }] })),
    { role: "user", parts: [{ text: input.data.question }] },
  ];

  // One deadline for the whole answer, inside the Mac app's 30 s wait
  const signal = AbortSignal.timeout(ASK_DEADLINE_MS);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const reply = await generateContent(apiKey, { system, contents, tools, signal });
    contents.push(reply);
    const calls = reply.parts.flatMap((part) => ("functionCall" in part ? [part.functionCall] : []));
    if (calls.length === 0) return c.json(session.buildResponse(readText(reply.parts), syncedAt));
    const responses: GeminiPart[] = [];
    for (const call of calls) responses.push({ functionResponse: { name: call.name, response: await session.callTool(call.name, call.args ?? {}) } });
    contents.push({ role: "user", parts: responses });
  }
  throw new AppError(502, "AI_NO_ANSWER", "Clicksy could not finish that answer. Try asking more simply");
});

function readText(parts: GeminiPart[]): string {
  const text = parts.flatMap((part) => ("text" in part ? [part.text] : [])).join("").trim();
  if (text === "") throw new AppError(502, "AI_NO_ANSWER", "Clicksy could not answer that. Try asking another way");
  return text;
}

/** State for one question: the sheets are read once, before the first turn, and every tool result becomes a card */
class AskSession {
  readonly nonce = crypto.randomUUID().replace(/-/g, "");
  private readonly cards: ToolAnswer[] = [];
  private callCount = 0;

  constructor(
    private readonly c: Context<AppEnv>,
    readonly ctx: ToolContext,
    private readonly data: StudioData,
  ) {}

  /** Returns what the model sees. Refusals are explained to the model so it can correct itself or tell the owner */
  async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.callCount += 1;
    if (this.callCount > MAX_TOOL_CALLS) return { error: `Tool call limit of ${MAX_TOOL_CALLS} reached. Answer from the results you have.` };
    const tool = findTool(name);
    if (!tool) {
      logToolCall(this.c, "(unknown tool)", null, new AppError(404, "TOOL_NOT_FOUND", "No such tool"));
      return { error: "No such tool. Use only the declared tools." };
    }
    const input = tool.input.safeParse(dropEmptyArgs(args));
    if (!input.success) {
      logToolCall(this.c, tool.name, null, new AppError(400, "INVALID_INPUT", "Invalid tool input"));
      return { error: `Invalid input: ${input.error.issues.map((issue) => `${issue.path.join(".") || "input"} ${issue.message}`).join("; ").slice(0, 300)}` };
    }
    try {
      const card = answerWithTool(tool, this.data, input.data, this.ctx);
      this.cards.push(card);
      logToolCall(this.c, tool.name, card.result);
      return { result: fenceSheetData(this.nonce, presentForModel(card.result)), warnings: card.warnings };
    } catch (err) {
      logToolCall(this.c, tool.name, null, err);
      throw err;
    }
  }

  buildResponse(answer: string, syncedAt: Date) {
    const sources = new Map(this.cards.flatMap((card) => card.source).map((tab) => [`${tab.spreadsheetId}|${tab.tab}`, tab]));
    return { answer, cards: this.cards, sources: [...sources.values()], syncedAt: syncedAt.toISOString() };
  }
}
