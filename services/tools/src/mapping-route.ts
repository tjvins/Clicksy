import { detectHeaderRow, ENTITY_NAMES, MAX_DOCUMENTS, getFieldSpecs, hashHeaderRow, STATUS_SETS, suggestMapping, type Cell, type EntityName, type MappingSuggestion } from "@phos/studio-core";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "./env";
import { AppError, buildErrorBody } from "./errors";
import { batchReadRanges, DOCUMENT_MIMES, listFolderSheets, readSpreadsheetInfo, SPREADSHEET_ID, tabRows } from "./google";
import { GeminiUsage } from "./gemini";
import { writeLog } from "./log";
import { recogniseTabs, type Recognition, type TabSample } from "./sheet-recognition";

const PREVIEW_ROWS = 10;
// Enough rows to see every status word a studio uses, without reading whole registers at setup
const SAMPLE_READ_ROWS = 300;
const MAX_DISTINCT_VALUES = 25;
const MAX_TABS = 30;
const MAX_CANDIDATES = 3;

const suggestInput = z.strictObject({ spreadsheetIds: z.array(z.string().regex(SPREADSHEET_ID)).min(1).max(10) });

export const mappingRoute = new Hono<AppEnv>();

const folderInput = z.strictObject({ folderId: z.string().regex(SPREADSHEET_ID) });

// Every Google Sheet in the owner's folder, newest first, and its 20 newest documents; the Mac app chooses the 10 it reads, keeping the ones it already
// reads. Files that are not Google Sheets are named so the owner knows what phOS cannot read
mappingRoute.post("/folder-sheets", async (c) => {
  const input = folderInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json(buildErrorBody("INVALID_INPUT", "Send folderId: the picked folder's id", c.get("correlationId")), 400);
  const folder = await listFolderSheets(c.get("googleAccessToken"), input.data.folderId);
  // Cut by characters, not UTF-16 units, so an emoji at the cut is never split into an invalid half
  const named = ({ id, name }: { id: string; name: string }) => ({ id, name: Array.from(name).slice(0, 200).join("") });
  return c.json({
    folder: { id: input.data.folderId, name: Array.from(folder.name).slice(0, 200).join("") },
    sheets: folder.sheets.map(named),
    documents: folder.documents.slice(0, MAX_DOCUMENTS).map((file) => ({ ...named(file), kind: DOCUMENT_MIMES[file.mimeType] })),
    skipped: [
      ...folder.otherSpreadsheets.map((file) => ({ ...named(file), reason: "not_google_sheet" })),
      ...folder.documents.slice(MAX_DOCUMENTS).map((file) => ({ ...named(file), reason: "documents_over_limit" })),
      ...folder.oldWordFiles.map((file) => ({ ...named(file), reason: "old_word" })),
    ],
  });
});

// Suggests, never saves: the owner confirms the mapping in the Mac app, which writes it to Drive app data.
// Gemini recognises each tab from its names, headers and sample values; header-word matching is the fallback
mappingRoute.post("/suggest", async (c) => {
  const input = suggestInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json(buildErrorBody("INVALID_INPUT", "Send spreadsheetIds: 1 to 10 picked file ids", c.get("correlationId")), 400);
  const token = c.get("googleAccessToken");
  const read = await Promise.all(input.data.spreadsheetIds.map((id) => readSpreadsheet(token, id)));
  const recognised = await recognise(c.env.GEMINI_API_KEY, read.flatMap((sheet) => sheet.samples), c.get("correlationId"));
  const spreadsheets = await Promise.all(read.map((sheet) => describeSpreadsheet(sheet, recognised)));
  // The Mac app tells the owner when its suggestions are only header matches, so a guess never looks like a reading
  const recognition = !c.env.GEMINI_API_KEY ? "off" : read.every((sheet) => sheet.samples.every((sample) => recognised.has(sample.key))) ? "done" : "unavailable";
  return c.json({ spreadsheets, recognition });
});

type ReadTab = { tab: string; rows: Cell[][]; headerRow: number | null };
type ReadSpreadsheet = { spreadsheetId: string; title: string; tabCount: number; tabs: ReadTab[]; samples: TabSample[] };

async function readSpreadsheet(token: string, spreadsheetId: string): Promise<ReadSpreadsheet> {
  const info = await readSpreadsheetInfo(token, spreadsheetId);
  const tabNames = info.tabs.slice(0, MAX_TABS);
  const values = await batchReadRanges(token, spreadsheetId, tabNames.map((tab) => tabRows(tab, SAMPLE_READ_ROWS)));
  const tabs = tabNames.map((tab, index): ReadTab => {
    const rows = values[index] ?? [];
    return { tab, rows, headerRow: detectHeaderRow(rows.slice(0, PREVIEW_ROWS)) };
  });
  const samples = tabs.flatMap(({ tab, rows, headerRow }) => (headerRow === null ? [] : [sampleOf(spreadsheetId, info.title, tab, rows, headerRow)]));
  return { spreadsheetId, title: info.title, tabCount: info.tabs.length, tabs, samples };
}

function sampleOf(spreadsheetId: string, spreadsheetTitle: string, tab: string, rows: Cell[][], headerRow: number): TabSample {
  // Headers stay exactly as written, so a recognised header matches the review screen's options and the saved mapping
  const headers = (rows[headerRow - 1] ?? []).map((cell) => String(cell ?? ""));
  const body = rows.slice(headerRow).filter((row) => row.some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== ""));
  return { key: keyOf(spreadsheetId, tab), spreadsheetTitle, tab, headers, rows: body, columnValues: distinctTextValues(headers, body) };
}

// Short text columns with few distinct values are where status words live; long or numeric columns are left out
function distinctTextValues(headers: readonly string[], rows: readonly Cell[][]): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  headers.forEach((header, index) => {
    if (header.trim() === "") return;
    const cells = rows.map((row) => row[index]).filter((cell): cell is string => typeof cell === "string" && cell.trim() !== "");
    const distinct = [...new Set(cells.map((cell) => cell.trim()))];
    if (distinct.length > 0 && distinct.length <= MAX_DISTINCT_VALUES && distinct.every((value) => value.length <= 40)) result[header] = distinct;
  });
  return result;
}

const keyOf = (spreadsheetId: string, tab: string) => `${spreadsheetId}|${tab}`;

// Tabs per Gemini call: a short answer that is never cut off, in few calls, since free and preview quotas count requests
const TABS_PER_CALL = 12;
const BUSY_RETRY_MS = 2000;
const RECOGNITION_DEADLINE_MS = 60_000;

// Without a key, or when Gemini fails, header-word suggestions still let the owner set up; a failed batch only loses its tabs
async function recognise(apiKey: string | undefined, samples: readonly TabSample[], correlationId: string): Promise<Map<string, Recognition>> {
  const recognised = new Map<string, Recognition>();
  if (!apiKey) return recognised;
  // All of setup's reading shares one deadline inside the Mac app's 90 s wait; what is not read by then falls back
  const signal = AbortSignal.timeout(RECOGNITION_DEADLINE_MS);
  const usage = new GeminiUsage();
  for (let start = 0; start < samples.length; start += TABS_PER_CALL) {
    const batch = samples.slice(start, start + TABS_PER_CALL);
    try {
      for (const [key, recognition] of await recogniseWithRetry(apiKey, batch, signal, usage)) recognised.set(key, recognition);
    } catch (error) {
      writeLog("warn", "sheet recognition unavailable, using header matching", { correlationId, error: error instanceof Error ? error.message : "unknown" });
    }
  }
  writeLog("info", "gemini usage", { correlationId, kind: "setup", ...usage.toLog() });
  return recognised;
}

// A busy Gemini (429 or 503) often clears within seconds, so one retry saves the owner a manual Try again
async function recogniseWithRetry(apiKey: string, batch: readonly TabSample[], signal: AbortSignal, usage: GeminiUsage): Promise<Map<string, Recognition>> {
  try {
    return await recogniseTabs(apiKey, batch, signal, usage);
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== "AI_BUSY" || signal.aborted) throw error;
    await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
    return recogniseTabs(apiKey, batch, signal, usage);
  }
}

async function describeSpreadsheet(sheet: ReadSpreadsheet, recognised: Map<string, Recognition>) {
  const tabs = await Promise.all(sheet.tabs.map((tab) => describeTab(tab, recognised.get(keyOf(sheet.spreadsheetId, tab.tab)))));
  // tabCount above tabs.length tells the Mac app some tabs were not previewed
  return { spreadsheetId: sheet.spreadsheetId, title: sheet.title, tabCount: sheet.tabCount, tabs };
}

/**
 * One tab for the review screen. With a recognition, `recommended` names the entity to preselect (null: not used) and the
 * status word meanings, and the recognised mapping is the first candidate; the header-word candidates follow for switching
 */
async function describeTab({ tab, rows, headerRow }: ReadTab, recognition: Recognition | undefined) {
  if (headerRow === null) return { tab, headerRow: null, headers: [], structureHash: null, candidates: [] };
  const headers = rows[headerRow - 1] ?? [];
  const byRules = rankEntities(headers);
  const base = { tab, headerRow, headers: headers.map((cell) => String(cell ?? "")), structureHash: await hashHeaderRow(headers) };
  if (!recognition) return { ...base, candidates: byRules };
  const statusWords = Object.entries(recognition.statusWords).flatMap(([field, words]) => Object.entries(words).map(([word, meaning]) => ({ field, word, meaning })));
  const recommended = { entity: recognition.entity, statusWords };
  if (!recognition.entity) return { ...base, candidates: byRules, recommended };
  const others = byRules.filter((candidate) => candidate.entity !== recognition.entity);
  return { ...base, candidates: [candidateFrom(recognition.entity, recognition.columns), ...others].slice(0, MAX_CANDIDATES), recommended };
}

function candidateFrom(entity: EntityName, columns: Record<string, string>) {
  const missingRequired = Object.entries(getFieldSpecs(entity)).filter(([field, spec]) => spec.required && !Object.hasOwn(columns, field)).map(([field]) => field);
  const suggestions = Object.entries(columns).map(([field, header]) => ({ field, header, confidence: "high" as const }));
  return { entity, suggestions, missingRequired, fields: describeFields(entity) };
}

/** Entities whose required fields all found a column, best covered first, each with every field it can map */
function rankEntities(headers: readonly Cell[]) {
  const highCount = (suggestion: MappingSuggestion) => suggestion.suggestions.filter((field) => field.confidence === "high").length;
  return ENTITY_NAMES.map((entity) => suggestMapping(entity, headers))
    .filter((suggestion) => suggestion.missingRequired.length === 0)
    // Ties go to the entity the headers cover more completely: "Amount Paid, Date, Status" is a whole payment row but a
    // small part of a booking row, so a payments tab is never preselected as bookings when recognition is unavailable
    .sort((a, b) => highCount(b) - highCount(a) || b.suggestions.length - a.suggestions.length || coverage(b) - coverage(a))
    .slice(0, MAX_CANDIDATES)
    .map((suggestion) => ({ ...suggestion, fields: describeFields(suggestion.entity) }));
}

function coverage(suggestion: MappingSuggestion): number {
  return suggestion.suggestions.length / Object.keys(getFieldSpecs(suggestion.entity)).length;
}

// The Mac app's mapping review lists these so the owner can map optional columns and is stopped on a missing required one;
// a status field carries its meanings, for the owner to set what each of their own words means
function describeFields(entity: EntityName) {
  return Object.entries(getFieldSpecs(entity)).map(([field, spec]) =>
    typeof spec.type === "string" ? { field, required: spec.required, type: spec.type } : { field, required: spec.required, type: "status", meanings: Object.keys(STATUS_SETS[spec.type.status]) },
  );
}
