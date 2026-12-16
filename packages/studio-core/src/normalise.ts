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
export type NormalisedTab = { records: NormalisedRecord[]; rejected: RejectedRow[] };

// Callers run checkStructure first, so every mapped header is present here
export function normaliseTab(rows: readonly (readonly Cell[])[], tab: TabMapping): NormalisedTab {
  const headers = (rows[tab.headerRow - 1] ?? []).map(normaliseHeader);
  const specs = getFieldSpecs(tab.entity);
  const columns = Object.entries(tab.columns).map(([field, header]) => {
    const index = headers.indexOf(normaliseHeader(header));
    const spec = specs[field];
    if (index === -1 || !spec) throw new Error(`tab ${tab.tab}: mapped header '${header}' for ${field} is not in row ${tab.headerRow}`);
    return { field, index, spec };
  });

  const result: NormalisedTab = { records: [], rejected: [] };
  rows.slice(tab.headerRow).forEach((cells, offset) => {
    if (cells.every(isBlank)) return;
    const row = tab.headerRow + 1 + offset;
    const values: Record<string, FieldValue> = {};
    const reasons: string[] = [];
    for (const { field, index, spec } of columns) {
      const cell = cells[index];
      if (isBlank(cell)) {
        if (spec.required) reasons.push(`${field} is empty`);
        values[field] = null;
        continue;
      }
      const outcome = parseField(cell, spec.type, tab.dateFormat);
      if (outcome.ok) values[field] = outcome.value;
      else reasons.push(`${field}: ${outcome.reason}`);
    }
    if (reasons.length > 0) result.rejected.push({ row, reasons });
    else result.records.push({ row, values });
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
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? parsed(text) : failed(`${describeCell(cell)} is not an email address`);
    }
    case "text":
      return parsed(String(cell).trim());
  }
}
