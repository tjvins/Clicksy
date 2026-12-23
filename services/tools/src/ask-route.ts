import {
  answerWithTool,
  buildSheetMap,
  findGeneralWords,
  buildSystemInstruction,
  CHANGE_RULES,
  CHANGE_TOOL_DECLARATIONS,
  ENTITY_NAMES,
  findChangeTool,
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
  type MappingProfile,
  type PlannedChange,
  type Proposal,
} from "@phos/studio-core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { GeminiUsage, generateContent, type GeminiContent, type GeminiPart } from "./gemini";
import { describeForModel, linkRefusal, proposeChange } from "./changes-route";
import { loadStudioData, readMappingProfile } from "./studio-data";
import { writeLog } from "./log";
import { logToolCall } from "./tools-route";
import { holdCharge, metered } from "./billing/meter";
import { DOCUMENT_RULES, DOCUMENT_TOOL_DECLARATIONS, isDocumentTool, runDocumentTool } from "./document-tools";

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
  if (!apiKey) throw new AppError(503, "AI_UNAVAILABLE", "phOS's AI is not set up on this server yet");
  const input = askInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new AppError(400, "INVALID_INPUT", "Send a question of 1 to 1,000 characters and at most 10 recent turns");

  // Held before any AI call and charged once from Gemini's own counts; a failed answer is given back
  const hold = await holdCharge(c, { kind: "question" });
  const usage = new GeminiUsage();
  try {
    return c.json(
      await metered(c, hold, async () => {
        const answer = await answerQuestion(c, apiKey, input.data, usage);
        return { value: answer.body, used: { kind: "question", tokens: usage.tokens(), hasReadDocument: answer.hasReadDocument } };
      }),
    );
  } finally {
    // One line per question, failed ones too: Google bills the calls that were made
    writeLog("info", "gemini usage", { correlationId: c.get("correlationId"), kind: "ask", ...usage.toLog() });
  }
});

async function answerQuestion(c: Context<AppEnv>, apiKey: string, question: z.infer<typeof askInput>, usage: GeminiUsage) {
  const token = c.get("googleAccessToken");
  const profile = await readMappingProfile(token);
  const syncedAt = new Date();
  // Read before the first model turn: the sheet map in the prompt lets the model name the owner's own tabs and columns
  const data = await loadStudioData(token, profile, ENTITY_NAMES, undefined, true);
  // One deadline for the whole answer, inside the Mac app's 30 s wait; a PDF read inside it shares the same deadline
  const signal = AbortSignal.timeout(ASK_DEADLINE_MS);
  const session = new AskSession(c, { today: todayInTimeZone(profile.timezone, syncedAt) }, data, profile, signal, usage);
  const documents = profile.documents ?? [];
  const system = buildSystemInstruction(session.nonce, session.ctx.today, profile.timezone, buildSheetMap(data.tabs)) + CHANGE_RULES +
    (documents.length > 0 ? DOCUMENT_RULES(session.nonce, documents) : "");
  // A question naming one of the owner's own columns that no named tool reads can only be answered from the rows, so
  // the model is given only the general tools: it cannot reach for an unrelated named tool (M12, seen 2026-12-16)
  const isGeneral = needsGeneralTools(question.question, findGeneralWords(profile, data.tabs));
  // Change tools stay declared either way: "mark editing done for Meera" names a column too
  const tools = [
    ...(isGeneral ? TOOL_DECLARATIONS.filter((tool) => GENERAL_TOOL_NAMES.has(tool.name)) : TOOL_DECLARATIONS),
    ...CHANGE_TOOL_DECLARATIONS,
    // Documents answer what no sheet holds (packages, contracts, policies), so they stay declared for general questions too
    ...(documents.length > 0 ? DOCUMENT_TOOL_DECLARATIONS : []),
  ];
  const contents: GeminiContent[] = [
    ...question.turns.map((turn): GeminiContent => ({ role: turn.role === "user" ? "user" : "model", parts: [{ text: turn.text }] })),
    { role: "user", parts: [{ text: question.question }] },
  ];

  const finish = (body: object) => ({ body, hasReadDocument: session.hasReadDocument });
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const reply = await generateContent(apiKey, { system, contents, tools, signal, usage });
    contents.push(reply);
    const calls = reply.parts.flatMap((part) => ("functionCall" in part ? [part.functionCall] : []));
    if (calls.length === 0) return finish(await session.buildAnswerResponse(readText(reply.parts), syncedAt));
    const responses: GeminiPart[] = [];
    for (const call of calls) {
      responses.push({ functionResponse: { name: call.name, response: await session.callTool(call.name, call.args ?? {}) } });
      // A proposal ends the question: the owner confirms on screen, so the model gets no turn to call it saved
      if (session.change) return finish(session.buildChangeResponse(session.change, syncedAt));
    }
    contents.push({ role: "user", parts: responses });
  }
  throw new AppError(502, "AI_NO_ANSWER", "phOS could not finish that answer. Try asking more simply");
}

function readText(parts: GeminiPart[]): string {
  const text = parts.flatMap((part) => ("text" in part ? [part.text] : [])).join("").trim();
  if (text === "") throw new AppError(502, "AI_NO_ANSWER", "phOS could not answer that. Try asking another way");
  return text;
}

/** State for one question: the sheets are read once, before the first turn, and every tool result becomes a card */
class AskSession {
  readonly nonce = crypto.randomUUID().replace(/-/g, "");
  private readonly cards: ToolAnswer[] = [];
  private callCount = 0;
  /** A folder document read by this question: its answer may be charged by real cost (PRD 3.15) */
  hasReadDocument = false;
  /** The tool and arguments travel with the proposal: /v1/changes/apply plans the change again from them */
  change: { tool: string; args: unknown; proposal: Proposal } | null = null;
  /** The last refusal the owner can act on by tapping: pick one of several matches, or open the row */
  private refusal: Extract<PlannedChange["plan"], { kind: "ambiguous" | "cannot_cancel" }> | null = null;

  constructor(
    private readonly c: Context<AppEnv>,
    readonly ctx: ToolContext,
    private readonly data: StudioData,
    private readonly profile: MappingProfile,
    private readonly signal: AbortSignal,
    private readonly usage: GeminiUsage,
  ) {}

  /** Returns what the model sees. Refusals are explained to the model so it can correct itself or tell the owner */
  async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.callCount += 1;
    if (this.callCount > MAX_TOOL_CALLS) return { error: `Tool call limit of ${MAX_TOOL_CALLS} reached. Answer from the results you have.` };
    if (isDocumentTool(name)) return this.readDocument(name, args);
    const change = findChangeTool(name);
    if (change) return this.proposeChange(change, args);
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

  /** A failed read goes back to the model as a sentence, so it can tell the owner which document could not be opened */
  private async readDocument(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const documents = this.profile.documents ?? [];
    try {
      const result = await runDocumentTool(name, args, { token: this.c.get("googleAccessToken"), apiKey: this.c.env.GEMINI_API_KEY ?? "", documents, signal: this.signal, usage: this.usage });
      this.hasReadDocument = true;
      logToolCall(this.c, name, result.logged);
      return { result: fenceSheetData(this.nonce, result.forModel) };
    } catch (err) {
      logToolCall(this.c, name, null, err);
      if (err instanceof AppError && err.code !== "GOOGLE_TOKEN_INVALID") return { error: err.message };
      throw err;
    }
  }

  /** Plans the change from a fresh read; a proposal is kept for the reply, a refusal goes back to the model */
  private async proposeChange(tool: NonNullable<ReturnType<typeof findChangeTool>>, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const input = tool.input.safeParse(dropEmptyArgs(args));
    if (!input.success) {
      logToolCall(this.c, tool.name, null, new AppError(400, "INVALID_INPUT", "Invalid tool input"));
      return { error: `Invalid input: ${input.error.issues.map((issue) => `${issue.path.join(".") || "input"} ${issue.message}`).join("; ").slice(0, 300)}` };
    }
    try {
      const { plan } = await proposeChange(this.c.get("googleAccessToken"), tool, input.data, this.profile);
      logToolCall(this.c, tool.name, plan);
      if (plan.kind === "proposal") this.change = { tool: tool.name, args: input.data, proposal: plan };
      this.refusal = plan.kind === "ambiguous" || plan.kind === "cannot_cancel" ? plan : null;
      return { result: fenceSheetData(this.nonce, describeForModel(plan)) };
    } catch (err) {
      logToolCall(this.c, tool.name, null, err);
      throw err;
    }
  }

  /** The answer is written here, not by the model, so it can never say the change is saved */
  buildChangeResponse(change: NonNullable<AskSession["change"]>, syncedAt: Date) {
    const response = this.buildResponse(`${change.proposal.summary}. Tap Confirm to save.`, syncedAt);
    return { ...response, change };
  }

  /** The model words the answer; a refusal beside it gives the panel the matches to pick or the row to open */
  async buildAnswerResponse(answer: string, syncedAt: Date) {
    const response = this.buildResponse(answer, syncedAt);
    if (!this.refusal) return response;
    return { ...response, refusal: await linkRefusal(this.c.get("googleAccessToken"), this.refusal) };
  }

  buildResponse(answer: string, syncedAt: Date) {
    const sources = new Map(this.cards.flatMap((card) => card.source).map((tab) => [`${tab.spreadsheetId}|${tab.tab}`, tab]));
    return { answer, cards: this.cards, sources: [...sources.values()], syncedAt: syncedAt.toISOString() };
  }
}
