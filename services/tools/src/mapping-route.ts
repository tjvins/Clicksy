import { detectHeaderRow, ENTITY_NAMES, getFieldSpecs, hashHeaderRow, suggestMapping, type Cell, type EntityName, type MappingSuggestion } from "@clicksy/studio-core";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "./env";
import { buildErrorBody } from "./errors";
import { batchReadRanges, readSpreadsheetInfo, SPREADSHEET_ID, tabRows } from "./google";

const PREVIEW_ROWS = 10;
const MAX_TABS = 30;
const MAX_CANDIDATES = 3;

const suggestInput = z.strictObject({ spreadsheetIds: z.array(z.string().regex(SPREADSHEET_ID)).min(1).max(10) });

export const mappingRoute = new Hono<AppEnv>();

// Suggests, never saves: the owner confirms the mapping in the Mac app, which writes it to Drive app data
mappingRoute.post("/suggest", async (c) => {
  const input = suggestInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json(buildErrorBody("INVALID_INPUT", "Send spreadsheetIds: 1 to 10 picked file ids", c.get("correlationId")), 400);
  const token = c.get("googleAccessToken");
  const spreadsheets = await Promise.all(input.data.spreadsheetIds.map((id) => suggestForSpreadsheet(token, id)));
  return c.json({ spreadsheets });
});

async function suggestForSpreadsheet(token: string, spreadsheetId: string) {
  const info = await readSpreadsheetInfo(token, spreadsheetId);
  const tabNames = info.tabs.slice(0, MAX_TABS);
  const previews = await batchReadRanges(token, spreadsheetId, tabNames.map((tab) => tabRows(tab, PREVIEW_ROWS)));
  const tabs = await Promise.all(tabNames.map((tab, index) => suggestForTab(tab, previews[index] ?? [])));
  // tabCount above tabs.length tells the Mac app some tabs were not previewed
  return { spreadsheetId, title: info.title, tabCount: info.tabs.length, tabs };
}

async function suggestForTab(tab: string, rows: Cell[][]) {
  const headerRow = detectHeaderRow(rows);
  if (headerRow === null) return { tab, headerRow: null, headers: [], structureHash: null, candidates: [] };
  const headers = rows[headerRow - 1] ?? [];
  return { tab, headerRow, headers: headers.map((cell) => String(cell ?? "")), structureHash: await hashHeaderRow(headers), candidates: rankEntities(headers) };
}

/** Entities whose required fields all found a column, best covered first, each with every field it can map */
function rankEntities(headers: readonly Cell[]) {
  const highCount = (suggestion: MappingSuggestion) => suggestion.suggestions.filter((field) => field.confidence === "high").length;
  return ENTITY_NAMES.map((entity) => suggestMapping(entity, headers))
    .filter((suggestion) => suggestion.missingRequired.length === 0)
    .sort((a, b) => highCount(b) - highCount(a) || b.suggestions.length - a.suggestions.length)
    .slice(0, MAX_CANDIDATES)
    .map((suggestion) => ({ ...suggestion, fields: describeFields(suggestion.entity) }));
}

// The Mac app's mapping review lists these so the owner can map optional columns and is stopped on a missing required one
function describeFields(entity: EntityName) {
  return Object.entries(getFieldSpecs(entity)).map(([field, spec]) => ({ field, required: spec.required, type: typeof spec.type === "string" ? spec.type : "status" }));
}
