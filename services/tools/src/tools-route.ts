import { answerWithTool, describeIssues, dropEmptyArgs, fenceSheetData, findTool, presentForModel, todayInTimeZone, type Tool } from "@clicksy/studio-core";
import { Hono, type Context } from "hono";
import { scheduleActivity } from "./activity";
import type { AppEnv } from "./env";
import { AppError, buildErrorBody } from "./errors";
import { writeLog } from "./log";
import { loadStudioData, readMappingProfile, type CopyUse } from "./studio-data";

/**
 * Gemini Live and Full Jarvis relay tool results through the Mac, so the Mac sends the session's fence nonce (from
 * /v1/live/token or /v1/jarvis/session) and passes `modelResult` on unchanged: rupee text inside the fence, the same
 * view /v1/ask gives the model
 */
export const LIVE_NONCE_HEADER = "X-Clicksy-Live-Nonce";

/** Every /v1 caller is the Mac app; MCP calls (T7) log their AI app name instead */
const MAC_APP = "Mac app";

export const toolsRoute = new Hono<AppEnv>();

toolsRoute.post("/:name", async (c) => {
  const tool = findTool(c.req.param("name"));
  const liveNonce = c.req.header(LIVE_NONCE_HEADER);
  if (liveNonce !== undefined && !/^[0-9a-f]{32}$/.test(liveNonce)) {
    return c.json(buildErrorBody("INVALID_INPUT", "Live session id is not valid", c.get("correlationId")), 400);
  }
  if (!tool) {
    // The name is client text, so the row records only that the tool was unknown
    logToolCall(c, "(unknown tool)", null, new AppError(404, "TOOL_NOT_FOUND", "No such tool"));
    return c.json(buildErrorBody("TOOL_NOT_FOUND", "No such tool", c.get("correlationId")), 404);
  }
  try {
    const body = await readBody(c);
    // A nonce means the arguments were written by a model (Gemini Live or Full Jarvis), as in /v1/ask
    const input = tool.input.safeParse(liveNonce === undefined ? body : dropEmptyArgs(body));
    if (!input.success) throw new AppError(400, "INVALID_INPUT", describeIssues(input.error));
    const isReload = c.req.header("Cache-Control")?.toLowerCase().includes("no-cache") ?? false;
    const response = await runStudioTool(c.get("googleAccessToken"), tool, input.data, { correlationId: c.get("correlationId"), isReload });
    logToolCall(c, tool.name, response.result);
    if (liveNonce === undefined) return c.json(response);
    return c.json({ ...response, modelResult: fenceSheetData(liveNonce, presentForModel(response.result)) });
  } catch (err) {
    logToolCall(c, tool.name, null, err);
    throw err;
  }
});

/**
 * One tool against the owner's sheets with their Google token; shared by `/v1/tools` and `/mcp`. `isReload` (the
 * owner pressed Reload) skips the server copy, so the answer is read from Google now
 */
export async function runStudioTool(token: string, tool: Tool, input: unknown, timing: { correlationId: string; isReload?: boolean }) {
  const started = Date.now();
  const copy = { uses: [] as CopyUse[], isReload: timing.isReload ?? false };
  const profile = await readMappingProfile(token, copy);
  const mappingMs = Date.now() - started;
  const data = await loadStudioData(token, profile, tool.entities, copy, tool.readsAllTabs === true);
  const sheetsMs = Date.now() - started - mappingMs;
  const syncedAt = new Date();
  const answer = answerWithTool(tool, data, input, { today: todayInTimeZone(profile.timezone, syncedAt) });
  // Step times show whether a question's second and later tool calls skipped the Google reads (M10 exit criterion)
  writeLog("info", "tool timing", { correlationId: timing.correlationId, tool: tool.name, mappingMs, sheetsMs, runMs: Date.now() - started - mappingMs - sheetsMs, copy: copy.isReload ? "reload" : copy.uses.join(",") });
  return { ...answer, syncedAt: syncedAt.toISOString() };
}

// An empty body means "no arguments"; anything else must be JSON
async function readBody(c: Context<AppEnv>): Promise<unknown> {
  const text = await c.req.text();
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    // Translated to the owner-facing 400 so a malformed body never becomes a 500
    throw new AppError(400, "INVALID_INPUT", "Request body is not JSON");
  }
}

export function describeOutcome(result: unknown, err: unknown): string {
  if (err instanceof AppError) return err.code;
  if (err) return "INTERNAL";
  const kind = (result as { kind?: unknown } | null)?.kind;
  return typeof kind === "string" ? kind : "ok";
}

export function logToolCall(c: Context<AppEnv>, tool: string, result: unknown, err?: unknown): void {
  // A rejected Google token cannot write the row either, so it is not attempted
  if (err instanceof AppError && err.code === "GOOGLE_TOKEN_INVALID") return;
  scheduleActivity(c.executionCtx, c.get("googleAccessToken"), {
    time: new Date(),
    app: MAC_APP,
    tool,
    result: describeOutcome(result, err),
    correlationId: c.get("correlationId"),
  });
}
