import {
  describeChange,
  describeIssues,
  dropEmptyArgs,
  fenceSheetData,
  findChangeTool,
  findNewRow,
  findUnconfirmedCells,
  isSameChange,
  MAX_TAB_ROWS,
  planChange,
  proposalSchema,
  tabRange,
  type ChangeTool,
  type MappingProfile,
  type PlannedChange,
  type Proposal,
} from "@clicksy/studio-core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { appendChangeActivity, findActivityResult } from "./activity";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { batchReadRanges, cellRange, insertRow, writeCells } from "./google";
import { writeLog } from "./log";
import { forgetSpreadsheetCopy, readMappingProfile } from "./studio-data";
import { LIVE_NONCE_HEADER, logToolCall } from "./tools-route";

const changeInput = z.strictObject({ tool: z.string().min(1).max(64), args: z.record(z.string(), z.unknown()).default({}) });
const applyInput = changeInput.extend({ proposal: proposalSchema });

/** Outcomes recorded in the Activity sheet that mean the proposal was written; a second Confirm returns the first */
const WRITTEN = new Set(["SAVED", "WRITE_NOT_CONFIRMED"]);

/** Proposal ids being applied in this isolate, so a double tap landing here at once writes once */
const applying = new Set<string>();

export const changesRoute = new Hono<AppEnv>();

/** Plans a change against a fresh read of its tab and writes nothing; Gemini Live relays its change calls here */
changesRoute.post("/propose", async (c) => {
  const liveNonce = c.req.header(LIVE_NONCE_HEADER);
  if (liveNonce !== undefined && !/^[0-9a-f]{32}$/.test(liveNonce)) throw new AppError(400, "INVALID_INPUT", "Live session id is not valid");
  const { tool, args } = await readChangeRequest(c, changeInput, liveNonce !== undefined);
  try {
    const { plan } = await proposeChange(c.get("googleAccessToken"), tool, args);
    logToolCall(c, tool.name, plan);
    if (liveNonce === undefined) return c.json({ plan });
    return c.json({ plan, modelResult: fenceSheetData(liveNonce, describeForModel(plan)) });
  } catch (err) {
    logToolCall(c, tool.name, null, err);
    throw err;
  }
});

/**
 * Writes only the change the owner confirmed on screen: the change is planned again from a fresh read and written only
 * when it equals the proposal shown, else the fresh plan goes back for the owner to confirm again
 */
changesRoute.post("/apply", async (c) => {
  const { tool, args, proposal } = await readChangeRequest(c, applyInput, false);
  if (applying.has(proposal.id)) throw new AppError(409, "APPLY_IN_PROGRESS", "That change is already being saved");
  applying.add(proposal.id);
  try {
    return c.json(await applyChange(c, tool, args, proposal as Proposal));
  } catch (err) {
    logToolCall(c, tool.name, null, err);
    throw err;
  } finally {
    applying.delete(proposal.id);
  }
});

async function readChangeRequest<S extends typeof changeInput | typeof applyInput>(c: Context<AppEnv>, schema: S, fromModel: boolean) {
  const body = schema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new AppError(400, "INVALID_INPUT", describeIssues(body.error));
  const tool = findChangeTool(body.data.tool);
  if (!tool) {
    logToolCall(c, "(unknown tool)", null, new AppError(404, "TOOL_NOT_FOUND", "No such tool"));
    throw new AppError(404, "TOOL_NOT_FOUND", "No such change tool");
  }
  const args = tool.input.safeParse(fromModel ? dropEmptyArgs(body.data.args) : body.data.args);
  if (!args.success) {
    logToolCall(c, tool.name, null, new AppError(400, "INVALID_INPUT", "Invalid tool input"));
    throw new AppError(400, "INVALID_INPUT", describeIssues(args.error));
  }
  return { ...(body.data as z.infer<S>), tool, args: args.data };
}

/** Shared by /v1/changes/propose and the /v1/ask loop; the mapping is read fresh so a just-confirmed setup applies */
export async function proposeChange(token: string, tool: ChangeTool, args: unknown, profile?: MappingProfile): Promise<PlannedChange> {
  const mapping = profile ?? (await readMappingProfile(token, { uses: [], isReload: true }));
  return planChange(tool, args, mapping, async ({ spreadsheetId, tab }) => {
    // Never the server copy: a change is planned from what the sheet holds now
    const [[rows = []], [formulas = []]] = await Promise.all([
      batchReadRanges(token, spreadsheetId, [tabRange(tab)]),
      batchReadRanges(token, spreadsheetId, [tabRange(tab)], "FORMULA"),
    ]);
    if (rows.length > MAX_TAB_ROWS) throw new AppError(422, "TAB_TOO_LARGE", `${tab} has more than ${MAX_TAB_ROWS.toLocaleString("en-IN")} rows, so Clicksy cannot change it`);
    return { rows, formulas };
  });
}

/** What the model is told: a proposal waits for the owner's Confirm; a refusal says why, so it can ask or explain */
export function describeForModel(plan: PlannedChange["plan"]): Record<string, unknown> {
  if (plan.kind === "proposal") return { kind: "proposal", summary: plan.summary, warnings: plan.warnings, saved: false, next: "The owner must tap Confirm on screen. Nothing is saved yet." };
  return plan;
}

async function applyChange(c: Context<AppEnv>, tool: ChangeTool, args: unknown, shown: Proposal) {
  const token = c.get("googleAccessToken");
  const profile = await readMappingProfile(token, { uses: [], isReload: true });
  const isPicked = [...profile.sheets, ...(profile.otherTabs ?? [])].some((tab) => tab.spreadsheetId === shown.spreadsheet && tab.tab === shown.tab);
  if (!isPicked) throw new AppError(403, "SHEET_NOT_PICKED", "That sheet is not one Clicksy was given. Nothing was saved");

  const first = await findActivityResult(token, shown.id, WRITTEN);
  if (first) {
    logToolCall(c, tool.name, { kind: "ALREADY_APPLIED" });
    return { outcome: "ALREADY_APPLIED", firstResult: first.result, change: first.change };
  }

  const { plan, place, read } = await proposeChange(token, tool, args, profile);
  if (plan.kind !== "proposal" || !place || !read || !isSameChange(shown, plan)) {
    logToolCall(c, tool.name, { kind: "ROW_CHANGED" });
    return { outcome: "ROW_CHANGED", plan };
  }

  const fresh = { ...plan, id: shown.id };
  const row = await placeRow(token, fresh, place.headerRow, read.rows);
  await writeCells(token, fresh.spreadsheet, fresh.cells.map((cell) => ({ range: cellRange(fresh.tab, `${cell.column}${row}`), value: cell.value })));
  await forgetSpreadsheetCopy(token, fresh.spreadsheet, fresh.tab);

  const [rowCells = []] = (await batchReadRanges(token, fresh.spreadsheet, [cellRange(fresh.tab, `${row}:${row}`)]))[0] ?? [];
  const unconfirmed = findUnconfirmedCells(fresh, rowCells);
  const outcome = unconfirmed.length === 0 ? "SAVED" : "WRITE_NOT_CONFIRMED";
  const warnings = await recordChange(c, tool.name, outcome, fresh, row);
  return { outcome, proposal: fresh, row, warnings, ...(unconfirmed.length > 0 ? { sheetHolds: unconfirmed } : {}) };
}

/** An existing record keeps its row; a new one goes below the last record, with a row inserted above a totals row */
async function placeRow(token: string, proposal: Proposal, headerRow: number, rows: Parameters<typeof findNewRow>[0]): Promise<number> {
  if (proposal.row !== null) return proposal.row;
  const place = findNewRow(rows, headerRow);
  if (place.insert) await insertRow(token, proposal.spreadsheet, proposal.tab, place.row);
  return place.row;
}

/**
 * Appended before the reply, so a second Confirm finds it. The sheet is already written by now, so a failed append is
 * told to the owner as a warning rather than an error they might retry into a second row
 */
async function recordChange(c: Context<AppEnv>, tool: string, outcome: string, proposal: Proposal, row: number): Promise<string[]> {
  try {
    await appendChangeActivity(c.get("googleAccessToken"), { time: new Date(), app: "Mac app", tool, result: outcome, correlationId: proposal.id, change: describeChange(proposal, row) });
    return [];
  } catch (err) {
    writeLog("error", "change activity append failed", { correlationId: c.get("correlationId"), proposalId: proposal.id, error: err instanceof Error ? err.message : String(err) });
    return ["Saved, but Clicksy could not add it to your Activity sheet"];
  }
}
