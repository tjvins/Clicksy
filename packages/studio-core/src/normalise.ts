import { parseStudioDate, parseTimeOfDay, type DateFormat } from "./dates";
import { getFieldSpecs, type FieldType } from "./entities";
import { normaliseHeader } from "./headers";
import type { TabMapping } from "./mapping-profile";
import { parseAmountToPaise } from "./money";
import { parsePhone } from "./phones";
import { describeCell, failed, isBlank, parsed, type Cell, type ParseResult } from "./sheet";
import { parseStatus } from "./statuses";

/** Money is paise, dates `YYYY-MM-DD`, times `HH:MM`, statuses canonical words; null means the cell was empty, never zero */
export type FieldValue = string | number | null;

export type NormalisedRecord = { row: number; values: Record<string, FieldValue> };
export type RejectedRow = { row: number; reasons: string[] };
/** An optional contact or time value that did not parse: kept as null on an accepted row and reported */
export type ClearedValue = { row: number; field: string; reason: string };
export type NormalisedTab = { records: NormalisedRecord[]; rejected: RejectedRow[]; cleared: ClearedValue[] };

// A bad value in these optional fields does not change any total or due date, so the row is kept.
// A bad status, amount or date always rejects the row: nulling it could count a failed payment as received or hide an overdue one
const SOFT_FIELD_TYPES: ReadonlySet<FieldType> = new Set(["phone", "email", "time", "text"]);
const TOTALS_LABEL = /^(grand\s+|sub\s*)?totals?\b/i;

// Callers run checkStructure first, so every mapped header is present here
export function normaliseTab(rows: readonly (readonly Cell[])[], tab: TabMapping): NormalisedTab {
  const headers = (rows[tab.headerRow - 1] ?? []).map(normaliseHeader);
  const specs = getFieldSpecs(tab.entity);
  const columns = Object.entries(tab.columns).map(([field, header]) => {
    const index = headers.indexOf(normaliseHeader(header));
    const spec = specs[field];
    if (index === -1 || !spec) throw new Error(`tab ${tab.tab}: mapped header '${header}' for ${field} is not in row ${tab.headerRow}`);
    if (headers.lastIndexOf(normaliseHeader(header)) !== index) throw new Error(`tab ${tab.tab}: mapped header '${header}' appears more than once`);
    return { field, index, spec };
  });

  const result: NormalisedTab = { records: [], rejected: [], cleared: [] };
  rows.slice(tab.headerRow).forEach((cells, offset) => {
    if (cells.every(isBlank)) return;
    const row = tab.headerRow + 1 + offset;
    const values: Record<string, FieldValue> = {};
    const reasons: string[] = [];
    const cleared: ClearedValue[] = [];
    if (cells.some((cell) => typeof cell === "string" && TOTALS_LABEL.test(cell.trim()))) {
      result.rejected.push({ row, reasons: ["row looks like a totals row, not a record"] });
      return;
    }
    for (const { field, index, spec } of columns) {
      const cell = cells[index];
      if (isBlank(cell)) {
        if (spec.required) reasons.push(`${field} is empty`);
        values[field] = null;
        continue;
      }
      const outcome = parseField(cell, spec.type, tab.dateFormat);
      if (outcome.ok) {
        values[field] = outcome.value;
      } else if (!spec.required && SOFT_FIELD_TYPES.has(spec.type)) {
        values[field] = null;
        cleared.push({ row, field, reason: outcome.reason });
      } else {
        reasons.push(`${field}: ${outcome.reason}`);
      }
    }
    if (reasons.length > 0) {
      result.rejected.push({ row, reasons });
      return;
    }
    result.records.push({ row, values });
    result.cleared.push(...cleared);
  });
  return result;
}

function parseField(cell: Cell, type: FieldType, dateFormat: DateFormat): ParseResult<string | number> {
  if (typeof type === "object") return parseStatus(cell, type.status);
  switch (type) {
    case "money":
      return parseAmountToPaise(cell);
    case "date":
      return parseStudioDate(cell, dateFormat);
    case "time":
      return parseTimeOfDay(cell);
    case "phone":
      return parsePhone(cell);
    case "email": {
      const text = String(cell).trim().toLowerCase();
      // The length cap (RFC 5321 limit) keeps a huge pasted cell from making this regex backtrack for seconds
      return text.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? parsed(text) : failed(`${describeCell(cell)} is not an email address`);
    }
    case "text":
      return parsed(String(cell).trim());
  }
}
