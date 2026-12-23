import type { z } from "zod";
import type { EntityName } from "../entities";
import { addUnmappedCrewColumns } from "../headers";
import { tabLabel, type MappingProfile, type TabMapping } from "../mapping-profile";
import { buildRawTab, buildUnreadableTab } from "../sheet-map";
import { normaliseTab } from "../normalise";
import type { QualityIssue } from "../quality";
import type { Cell } from "../sheet";
import { checkStructure } from "../structure";
import { addNormalisedTab, addRemapNeeded, createStudioData, type StudioData } from "./data";
import { runTool, type Tool, type ToolContext } from "./registry";

export const MAX_TAB_ROWS = 10_000;

/** A cut-off read would under-count money, so an oversized tab stops the answer instead */
export class TabTooLargeError extends Error {
  readonly code = "TAB_TOO_LARGE";
}

/** Every column, one row past the limit so an oversized tab is noticed; the header hash covers the row the review hashed */
export function tabRange(tab: string): string {
  return `'${tab.replace(/'/g, "''")}'!1:${MAX_TAB_ROWS + 1}`;
}

/** The mapped tabs holding these entities, grouped so each spreadsheet is read with one batched call */
export function tabsBySpreadsheet(profile: MappingProfile, entities: readonly EntityName[]): Map<string, TabMapping[]> {
  const grouped = new Map<string, TabMapping[]>();
  for (const tab of profile.sheets.filter((sheet) => entities.includes(sheet.entity))) {
    grouped.set(tab.spreadsheetId, [...(grouped.get(tab.spreadsheetId) ?? []), tab]);
  }
  return grouped;
}

export type TabPlace = { spreadsheetId: string; tab: string };
/** Tab names to fetch per spreadsheet. A failed `optional` read (an other tab renamed since setup) never stops an answer */
export type TabReads = { required: Map<string, string[]>; optional: Map<string, string[]> };

/**
 * The tabs mapped to these entities, plus, when the tool reads every tab (`queryRows`, `getSheetMap`), every mapped tab
 * and, read apart so they cannot break the rest, the other tabs
 */
export function tabsToRead(profile: MappingProfile, entities: readonly EntityName[], readsAllTabs: boolean): TabReads {
  const wanted = readsAllTabs ? profile.sheets : profile.sheets.filter((sheet) => entities.includes(sheet.entity));
  // The phOS Team sheet sits loose in the owner's Drive and may be trashed; then it is left out, never a failed answer
  const required = groupTabs(wanted.filter((sheet) => sheet.keptByPhos !== true));
  const kept = wanted.filter((sheet) => sheet.keptByPhos === true);
  const others = readsAllTabs ? (profile.otherTabs ?? []).filter((other) => !required.get(other.spreadsheetId)?.includes(other.tab)) : [];
  return { required, optional: groupTabs([...kept, ...others]) };
}

function groupTabs(places: readonly TabPlace[]): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const { spreadsheetId, tab } of places) {
    const tabs = grouped.get(spreadsheetId) ?? [];
    if (!tabs.includes(tab)) grouped.set(spreadsheetId, [...tabs, tab]);
  }
  return grouped;
}

/**
 * Turns raw tab rows into the records a tool reads. Shared by the Worker (rows fresh from Google) and the Mac
 * (rows from its local copy), so both runtimes derive identical data. `rowsOf` gives null for a tab that could not be read
 */
export async function buildStudioData(profile: MappingProfile, entities: readonly EntityName[], rowsOf: (tab: TabPlace) => Cell[][] | null, readsAllTabs = false): Promise<StudioData> {
  const data = createStudioData();
  for (const tabs of tabsBySpreadsheet(profile, entities).values()) {
    for (const tab of tabs) {
      const rows = rowsOf(tab);
      if (rows === null && tab.keptByPhos === true) continue;
      await addTab(data, tab, tabLabel(tab, profile.sheets), rows ?? []);
    }
  }
  if (readsAllTabs) addRawTabs(data, profile, rowsOf);
  return data;
}

// An unreadable or oversized tab is listed as such instead of stopping the answer: other tabs can still answer
function addRawTabs(data: StudioData, profile: MappingProfile, rowsOf: (tab: TabPlace) => Cell[][] | null): void {
  const places = [...profile.sheets, ...(profile.otherTabs ?? [])];
  const seen = new Set<string>();
  for (const place of places) {
    const key = `${place.spreadsheetId}|${place.tab}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rows = rowsOf(place);
    const name = uniqueName(tabLabel(place, places), data.tabs.map((tab) => tab.name));
    if (rows === null) data.tabs.push(buildUnreadableTab({ ...place, name }, "missing"));
    else if (rows.length > MAX_TAB_ROWS) data.tabs.push(buildUnreadableTab({ ...place, name }, "too_large"));
    else data.tabs.push(buildRawTab({ ...place, name }, rows));
  }
}

// Two spreadsheets can share a title; the AI names a tab by its label, so each label must be unique
function uniqueName(name: string, taken: string[]): string {
  let candidate = name;
  for (let count = 2; taken.includes(candidate); count += 1) candidate = `${name} (${count})`;
  return candidate;
}

async function addTab(data: StudioData, tab: TabMapping, name: string, rows: Cell[][]): Promise<void> {
  if (rows.length > MAX_TAB_ROWS) throw new TabTooLargeError(`${name} has more than 10,000 rows. Move older rows to an archive tab`);
  const headers = rows[tab.headerRow - 1] ?? [];
  const structure = await checkStructure(tab, headers);
  if (structure.status === "needs_remap") {
    addRemapNeeded(data, tab, name, structure.missingHeaders, structure.duplicateHeaders);
    return;
  }
  addNormalisedTab(data, tab, name, normaliseTab(rows, addUnmappedCrewColumns(tab, headers)));
}

export type ToolSource = { spreadsheetId: string; tab: string; name: string };
export type ToolAnswer = { tool: string; result: unknown; source: ToolSource[]; warnings: string[] };

/** One tool's answer card: its result, the tabs it read, and warnings about rows left out of those tabs */
export function answerWithTool(tool: Tool, data: StudioData, input: unknown, ctx: ToolContext): ToolAnswer {
  const run = runTool(tool, data, input, ctx);
  if (tool.readsAllTabs) return { tool: tool.name, result: run.result, source: rawSources(tool, data, run.result), warnings: run.warnings };
  const source = data.sources.filter((tab) => tool.entities.includes(tab.entity)).map(({ spreadsheetId, tab, name }) => ({ spreadsheetId, tab, name }));
  const quality = data.quality.filter((tab) => source.some((used) => used.spreadsheetId === tab.spreadsheetId && used.tab === tab.tab));
  return { tool: tool.name, result: run.result, source, warnings: [...run.warnings, ...describeRejectedRows(quality)] };
}

// queryRows cites the tab it read (none when no tab matched); the sheet map cites every tab it describes
function rawSources(tool: Tool, data: StudioData, result: unknown): ToolSource[] {
  const named = (result as { tab?: unknown } | null)?.tab;
  if (tool.name === "queryRows" && typeof named !== "string") return [];
  return data.tabs.filter((tab) => typeof named !== "string" || tab.name === named).map(({ spreadsheetId, tab, name }) => ({ spreadsheetId, tab, name }));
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

/** A refused tool input in words the model can correct from: field path and problem, never the value */
/**
 * AI models fill optional arguments they do not use with null or "" (Gemini Live does), which a strict schema refuses;
 * absence is what they mean, so those keys are dropped before validation. Only model-written arguments go through this
 */
export function dropEmptyArgs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropEmptyArgs);
  if (value === null || typeof value !== "object") return value;
  const kept = Object.entries(value).filter(([, item]) => item !== null && item !== "");
  return Object.fromEntries(kept.map(([key, item]) => [key, dropEmptyArgs(item)]));
}

export function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ").slice(0, 300);
}
