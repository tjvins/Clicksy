import { findTool, runTool, todayInTimeZone, type QualityIssue, type Tool } from "@clicksy/studio-core";
import { Hono, type Context } from "hono";
import type { z } from "zod";
import { scheduleActivity } from "./activity";
import { fenceSheetData, presentForModel } from "./ask-prompt";
import type { AppEnv } from "./env";
import { AppError, buildErrorBody } from "./errors";
import { loadStudioData, readMappingProfile } from "./studio-data";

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
    const input = tool.input.safeParse(await readBody(c));
    if (!input.success) throw new AppError(400, "INVALID_INPUT", describeIssues(input.error));
    const response = await runStudioTool(c.get("googleAccessToken"), tool, input.data);
    logToolCall(c, tool.name, response.result);
    if (liveNonce === undefined) return c.json(response);
    return c.json({ ...response, modelResult: fenceSheetData(liveNonce, presentForModel(response.result)) });
  } catch (err) {
    logToolCall(c, tool.name, null, err);
    throw err;
  }
});

/** One tool against the owner's sheets with their Google token; shared by `/v1/tools` and `/mcp` */
export async function runStudioTool(token: string, tool: Tool, input: unknown) {
  const profile = await readMappingProfile(token);
  const data = await loadStudioData(token, profile, tool.entities);
  const syncedAt = new Date();
  const run = runTool(tool, data, input, { today: todayInTimeZone(profile.timezone, syncedAt) });
  const warnings = [...run.warnings, ...describeRejectedRows(data.quality)];
  return { tool: tool.name, result: run.result, source: data.sources.map(({ spreadsheetId, tab, name }) => ({ spreadsheetId, tab, name })), syncedAt: syncedAt.toISOString(), warnings };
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

export function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ").slice(0, 300);
}

const NAMED_ROWS = 3;

// Names the row only, never a header or cell text: warnings reach the AI outside the sheet-data fence
export function describeRejectedRows(quality: { name: string; issues: QualityIssue[] }[]): string[] {
  return quality.flatMap(({ name, issues }) => {
    const rejected = issues.flatMap((issue) => (issue.kind === "rejected_row" ? [issue] : []));
    const named = rejected.slice(0, NAMED_ROWS).map(({ row, columns }) =>
      columns.length > 0 ? `Row ${row} in ${name} is left out: a value in it could not be read` : `Row ${row} in ${name} is left out: it looks like a totals row`);
    const more = rejected.length - named.length;
    return more > 0 ? [...named, `${more} more row(s) in ${name} are left out`] : named;
  });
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
