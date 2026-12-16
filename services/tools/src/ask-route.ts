import { ENTITY_NAMES, findTool, runTool, todayInTimeZone, TOOLS, type StudioData, type ToolContext } from "@clicksy/studio-core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { buildSystemInstruction, fenceSheetData, presentForModel } from "./ask-prompt";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { generateContent, type FunctionDeclaration, type GeminiContent, type GeminiPart } from "./gemini";
import { loadStudioData, readMappingProfile } from "./studio-data";
import { describeRejectedRows, logToolCall } from "./tools-route";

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

export type AskCard = { tool: string; result: unknown; source: { spreadsheetId: string; tab: string; name: string }[]; warnings: string[] };

export const FUNCTION_DECLARATIONS: FunctionDeclaration[] = TOOLS.map((tool) => {
  const { $schema: _dialect, ...parameters } = z.toJSONSchema(tool.input, { io: "input", unrepresentable: "any" });
  return { name: tool.name, description: tool.description, parametersJsonSchema: parameters };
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
  const session = new AskSession(c, { today: todayInTimeZone(profile.timezone, syncedAt) }, () => loadStudioData(token, profile, ENTITY_NAMES));
  const system = buildSystemInstruction(session.nonce, session.ctx.today, profile.timezone);
  const contents: GeminiContent[] = [
    ...input.data.turns.map((turn): GeminiContent => ({ role: turn.role === "user" ? "user" : "model", parts: [{ text: turn.text }] })),
    { role: "user", parts: [{ text: input.data.question }] },
  ];

  // One deadline for the whole answer, inside the Mac app's 30 s wait
  const signal = AbortSignal.timeout(ASK_DEADLINE_MS);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const reply = await generateContent(apiKey, { system, contents, tools: FUNCTION_DECLARATIONS, signal });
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

/** State for one question: the sheets are read once, on the first tool call, and every tool result becomes a card */
class AskSession {
  readonly nonce = crypto.randomUUID().replace(/-/g, "");
  private data: Promise<StudioData> | null = null;
  private readonly cards: AskCard[] = [];
  private callCount = 0;

  constructor(
    private readonly c: Context<AppEnv>,
    readonly ctx: ToolContext,
    private readonly loadData: () => Promise<StudioData>,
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
    const input = tool.input.safeParse(args);
    if (!input.success) {
      logToolCall(this.c, tool.name, null, new AppError(400, "INVALID_INPUT", "Invalid tool input"));
      return { error: `Invalid input: ${input.error.issues.map((issue) => `${issue.path.join(".") || "input"} ${issue.message}`).join("; ").slice(0, 300)}` };
    }
    try {
      this.data ??= this.loadData();
      const data = await this.data;
      const run = runTool(tool, data, input.data, this.ctx);
      const source = data.sources.filter((tab) => tool.entities.includes(tab.entity)).map(({ spreadsheetId, tab, name }) => ({ spreadsheetId, tab, name }));
      const quality = data.quality.filter((tab) => source.some((used) => used.spreadsheetId === tab.spreadsheetId && used.tab === tab.tab));
      const card = { tool: tool.name, result: run.result, source, warnings: [...run.warnings, ...describeRejectedRows(quality)] };
      this.cards.push(card);
      logToolCall(this.c, tool.name, run.result);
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
