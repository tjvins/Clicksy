import {
  describeChange,
  describeIssues,
  dropEmptyArgs,
  fenceSheetData,
  findChangeTool,
  findNewRow,
  findPhosTeamTab,
  findUnconfirmedCells,
  isSameChange,
  MAX_TAB_ROWS,
  NEW_TEAM_SHEET_ID,
  PHOS_TEAM_HEADERS,
  planChange,
  proposalSchema,
  tabRange,
  type ChangeTool,
  type MappingProfile,
  type PlannedChange,
  type Proposal,
} from "@phos/studio-core";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { appendChangeActivity, findActivityResult } from "./activity";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { batchReadRanges, buildRowLink, cellRange, insertRow, isFileGone, writeCells } from "./google";
import { writeLog } from "./log";
import { forgetSpreadsheetCopy, readMappingProfile } from "./studio-data";
import { preparePhosTeamSheet } from "./team-sheet";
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
    const token = c.get("googleAccessToken");
    const { plan } = await proposeChange(token, tool, args);
    logToolCall(c, tool.name, plan);
    const shown = await linkRefusal(token, plan);
    if (liveNonce === undefined) return c.json({ plan: shown });
    // The arguments as planned (empty ones dropped): the Mac sends these to apply, which plans again from them
    return c.json({ plan: shown, args, modelResult: fenceSheetData(liveNonce, describeForModel(plan)) });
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
  const read = profile ?? (await readMappingProfile(token, { uses: [], isReload: true }));
  // A trashed Team sheet is planned as a new one, never written into the trash
  const mapping = tool.name === "addTeamMember" ? await withoutTrashedTeamSheet(token, read) : read;
  return planChange(tool, args, mapping, async ({ spreadsheetId, tab }) => {
    // The phOS Team sheet is created only on Confirm; until then it is planned as its empty header row
    if (spreadsheetId === NEW_TEAM_SHEET_ID) return { rows: [[...PHOS_TEAM_HEADERS]], formulas: [[...PHOS_TEAM_HEADERS]] };
    // Never the server copy: a change is planned from what the sheet holds now
    const [[rows = []], [formulas = []]] = await Promise.all([
      batchReadRanges(token, spreadsheetId, [tabRange(tab)]),
      batchReadRanges(token, spreadsheetId, [tabRange(tab)], "FORMULA"),
    ]);
    if (rows.length > MAX_TAB_ROWS) throw new AppError(422, "TAB_TOO_LARGE", `${tab} has more than ${MAX_TAB_ROWS.toLocaleString("en-IN")} rows, so phOS cannot change it`);
    return { rows, formulas };
  });
}

/** A record phOS cannot cancel opens in Google Sheets at its row, so the owner can change it there */
export async function linkRefusal(token: string, plan: PlannedChange["plan"]): Promise<PlannedChange["plan"] & { link?: string }> {
  if (plan.kind !== "cannot_cancel") return plan;
  return { ...plan, link: await buildSafeRowLink(token, plan.spreadsheet, plan.tab, plan.row) };
}

/** What the model is told: a proposal waits for the owner's Confirm; a refusal says why, so it can ask or explain */
export function describeForModel(plan: PlannedChange["plan"]): Record<string, unknown> {
  if (plan.kind === "proposal") return { kind: "proposal", summary: plan.summary, warnings: plan.warnings, saved: false, next: "The owner must tap Confirm on screen. Nothing is saved yet." };
  return plan;
}

async function applyChange(c: Context<AppEnv>, tool: ChangeTool, args: unknown, proposal: Proposal) {
  const token = c.get("googleAccessToken");
  const saved = await readMappingProfile(token, { uses: [], isReload: true });
  const placed = await placeNewTeamSheet(token, tool, args, saved, proposal);
  if ("outcome" in placed) {
    logToolCall(c, tool.name, { kind: "ROW_CHANGED" });
    return placed;
  }
  const { profile, shown } = placed;
  const isPicked = [...profile.sheets, ...(profile.otherTabs ?? [])].some((tab) => tab.spreadsheetId === shown.spreadsheet && tab.tab === shown.tab);
  if (!isPicked) throw new AppError(403, "SHEET_NOT_PICKED", "That sheet is not one phOS was given. Nothing was saved");

  const first = await findActivityResult(token, shown.id, WRITTEN);
  if (first) {
    logToolCall(c, tool.name, { kind: "ALREADY_APPLIED" });
    return { outcome: "ALREADY_APPLIED", firstResult: first.result, change: first.change };
  }

  const { plan, place, read } = await proposeChange(token, tool, args, profile);
  if (plan.kind !== "proposal" || !place || !read || !isSameChange(shown, plan)) {
    logToolCall(c, tool.name, { kind: "ROW_CHANGED" });
    return { outcome: "ROW_CHANGED", plan: await linkRefusal(token, plan) };
  }

  const fresh = { ...plan, id: shown.id };
  const row = await placeRow(token, fresh, place.headerRow, read.rows);
  await writeCells(token, fresh.spreadsheet, fresh.cells.map((cell) => ({ range: cellRange(fresh.tab, `${cell.column}${row}`), value: cell.value })));
  await forgetSpreadsheetCopy(token, fresh.spreadsheet, fresh.tab);

  const [rowCells = []] = (await batchReadRanges(token, fresh.spreadsheet, [cellRange(fresh.tab, `${row}:${row}`)]))[0] ?? [];
  const unconfirmed = findUnconfirmedCells(fresh, rowCells);
  const outcome = unconfirmed.length === 0 ? "SAVED" : "WRITE_NOT_CONFIRMED";
  const warnings = await recordChange(c, tool.name, outcome, fresh, row);
  const link = await buildSafeRowLink(token, fresh.spreadsheet, fresh.tab, row);
  return { outcome, proposal: fresh, row, link, warnings, ...(unconfirmed.length > 0 ? { sheetHolds: unconfirmed } : {}) };
}

/**
 * A first team member confirmed before the phOS Team sheet exists (or after the owner trashed it). The change is planned
 * again first, and only when it still matches is the sheet made and added to the setup; the proposal is then compared as
 * if planned against that sheet. Any other change naming the not-yet-made sheet is refused
 */
async function placeNewTeamSheet(token: string, tool: ChangeTool, args: unknown, saved: MappingProfile, shown: Proposal) {
  if (shown.spreadsheet !== NEW_TEAM_SHEET_ID) return { profile: saved, shown };
  if (tool.name !== "addTeamMember") throw new AppError(400, "INVALID_INPUT", "Only a new team member can create the phOS Team sheet");
  const profile = await withoutTrashedTeamSheet(token, saved);
  if (findPhosTeamTab(profile)) return { profile, shown };
  const { plan } = await proposeChange(token, tool, args, profile);
  if (plan.kind !== "proposal" || !isSameChange(shown, plan)) return { outcome: "ROW_CHANGED" as const, plan: await linkRefusal(token, plan) };
  const prepared = await preparePhosTeamSheet(token, profile);
  return { profile: prepared.profile, shown: { ...shown, spreadsheet: prepared.tab.spreadsheetId, tab: prepared.tab.tab } };
}

/** A Team sheet the owner trashed or deleted is dropped from the setup, so the next add makes a new one */
async function withoutTrashedTeamSheet(token: string, profile: MappingProfile): Promise<MappingProfile> {
  const kept = findPhosTeamTab(profile);
  if (!kept) return profile;
  return (await isFileGone(token, kept.spreadsheetId)) ? { ...profile, sheets: profile.sheets.filter((sheet) => sheet !== kept) } : profile;
}

/**
 * The link is a convenience: a failed lookup of the tab's id opens the spreadsheet instead of failing a reply whose
 * answer, or write, is already done
 */
async function buildSafeRowLink(token: string, spreadsheetId: string, tab: string, row: number): Promise<string> {
  try {
    return await buildRowLink(token, spreadsheetId, tab, row);
  } catch {
    return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;
  }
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
    return ["Saved, but phOS could not add it to your Activity sheet"];
  }
}
