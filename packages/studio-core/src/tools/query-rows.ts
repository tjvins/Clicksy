import { z } from "zod";
import { normaliseHeader } from "../headers";
import { parseAmountToPaise } from "../money";
import { noRecords } from "../rules/records";
import { buildSheetMap, displayCell, normaliseText, readDate, type RawTab } from "../sheet-map";
import { isBlank, type Cell } from "../sheet";
import type { StudioData } from "./data";

const columnName = z.string().trim().min(1).max(120);

const filterSchema = z
  .strictObject({
    column: columnName.describe("A column header exactly as the sheet map lists it"),
    op: z.enum(["equals", "contains", "oneOf", "dateBetween", "isEmpty", "notEmpty"]),
    value: z.string().trim().min(1).max(200).optional().describe("For equals and contains"),
    values: z.array(z.string().trim().min(1).max(200)).min(1).max(20).optional().describe("For oneOf"),
    from: z.iso.date().optional().describe("For dateBetween: first date, YYYY-MM-DD"),
    to: z.iso.date().optional().describe("For dateBetween: last date, YYYY-MM-DD"),
  })
  .refine((filter) => (filter.op === "equals" || filter.op === "contains" ? filter.value !== undefined : true), "equals and contains need a value")
  .refine((filter) => (filter.op === "oneOf" ? filter.values !== undefined : true), "oneOf needs values")
  .refine((filter) => (filter.op === "dateBetween" ? filter.from !== undefined || filter.to !== undefined : true), "dateBetween needs from or to");

export const queryRowsInput = z.strictObject({
  tab: z.string().trim().min(1).max(250).describe("The tab name exactly as the sheet map lists it"),
  filters: z.array(filterSchema).max(6).default([]).describe("Every filter must match for a row to count"),
  groupBy: columnName.optional().describe("Count the matching rows per value of this column (for example a Status column)"),
  sumColumn: columnName.optional().describe("Add up this money column over the matching rows"),
  sortBy: columnName.optional(),
  descending: z.boolean().default(false),
  limit: z.number().int().min(1).max(50).default(25).describe("Most rows to list; counts and totals always cover every matching row"),
});

type QueryInput = z.infer<typeof queryRowsInput>;
type Filter = QueryInput["filters"][number];
type Row = RawTab["rows"][number];
type ToolOutput = { result: unknown; warnings: string[] };

const MAX_CELL_TEXT = 120;

/** The sheet map as a tool result, for AI apps that are not given it in their prompt (MCP, Gemini Live) */
export function runGetSheetMap(data: StudioData): ToolOutput {
  if (data.tabs.length === 0) return { result: noRecords("no sheets read"), warnings: [] };
  return { result: { kind: "ok", tabs: buildSheetMap(data.tabs) }, warnings: [] };
}

/** Rows of one tab matching every filter: listed, counted per group and summed; code does every count and total */
export function runQueryRows(data: StudioData, input: QueryInput): ToolOutput {
  const tab = findTab(data.tabs, input.tab);
  if (!tab) return { result: { kind: "not_found", query: { tab: input.tab }, tabs: data.tabs.map((item) => item.name) }, warnings: [] };
  if (tab.unreadable) return { result: { kind: "unreadable", tab: tab.name, reason: tab.unreadable }, warnings: [] };
  const named = [...input.filters.map((filter) => filter.column), input.groupBy, input.sumColumn, input.sortBy].filter((name): name is string => name !== undefined);
  const unknown = named.find((name) => columnIndex(tab, name) === -1);
  if (unknown !== undefined) return { result: { kind: "unknown_column", tab: tab.name, column: unknown, columns: tab.headers }, warnings: [] };
  if (tab.rows.length === 0) return { result: { ...noRecords(`no rows in ${tab.name}`), tab: tab.name }, warnings: [] };

  const warnings: string[] = [];
  const unreadableDates = { count: 0 };
  const matches = tab.rows.filter((row) => input.filters.every((filter) => matchesFilter(tab, row, filter, unreadableDates)));
  if (unreadableDates.count > 0) warnings.push(`${unreadableDates.count} row(s) have a date that could not be read, so they are left out of the date filter`);
  const sorted = input.sortBy === undefined ? matches : sortRows(tab, matches, columnIndex(tab, input.sortBy), input.descending);
  const sumIndex = input.sumColumn === undefined ? -1 : columnIndex(tab, input.sumColumn);
  const total = sumIndex === -1 ? null : sumAmounts(matches, sumIndex);
  if (total !== null && total.unreadable > 0) warnings.push(`${total.unreadable} value(s) in the summed column are not amounts, so they are left out of the total`);

  return {
    result: {
      kind: "ok",
      tab: tab.name,
      matchedCount: matches.length,
      shownCount: Math.min(input.limit, sorted.length),
      rows: sorted.slice(0, input.limit).map((row) => describeRow(tab, row)),
      ...(input.groupBy === undefined ? {} : { groupBy: headerOf(tab, input.groupBy), groups: groupRows(tab, matches, columnIndex(tab, input.groupBy), sumIndex) }),
      ...(total === null ? {} : { sumColumn: headerOf(tab, input.sumColumn ?? ""), sum: total.sum }),
    },
    warnings,
  };
}

function findTab(tabs: readonly RawTab[], name: string): RawTab | null {
  const key = normaliseText(name);
  const byName = tabs.find((tab) => normaliseText(tab.name) === key);
  if (byName) return byName;
  // The AI may give the bare tab name ("Editing") where the label is "Studio 2026 › Editing"; only a unique match counts
  const byTab = tabs.filter((tab) => normaliseText(tab.tab) === key);
  return byTab.length === 1 ? (byTab[0] ?? null) : null;
}

function columnIndex(tab: RawTab, name: string): number {
  const key = normaliseHeader(name);
  return tab.headers.findIndex((header) => normaliseHeader(header) === key);
}

function headerOf(tab: RawTab, name: string): string {
  return tab.headers[columnIndex(tab, name)] ?? name;
}

function textOf(tab: RawTab, cell: Cell, index: number): string | null {
  return displayCell(cell, tab.kinds[index] ?? "text", tab.dateFormat);
}

function matchesFilter(tab: RawTab, row: Row, filter: Filter, unreadableDates: { count: number }): boolean {
  const index = columnIndex(tab, filter.column);
  const cell = row.cells[index];
  if (filter.op === "isEmpty") return isBlank(cell);
  if (filter.op === "notEmpty") return !isBlank(cell);
  if (isBlank(cell)) return false;
  if (filter.op === "dateBetween") {
    const date = readDate(cell, tab.dateFormat);
    if (date === null) {
      unreadableDates.count += 1;
      return false;
    }
    return (filter.from === undefined || date >= filter.from) && (filter.to === undefined || date <= filter.to);
  }
  const text = normaliseText(textOf(tab, cell, index) ?? "");
  if (filter.op === "contains") return text.includes(normaliseText(filter.value ?? ""));
  const wanted = filter.op === "oneOf" ? (filter.values ?? []) : [filter.value ?? ""];
  return wanted.some((value) => isSameValue(tab, index, cell, text, value));
}

// Money and dates compare by value, so "50000", "₹50,000" and "50k" all match a ₹50,000 cell, and "2026-12-18" a date
function isSameValue(tab: RawTab, index: number, cell: Cell, text: string, value: string): boolean {
  const kind = tab.kinds[index];
  if (kind === "money") {
    const [left, right] = [parseAmountToPaise(cell), parseAmountToPaise(value)];
    if (left.ok && right.ok) return left.value === right.value;
  }
  if (kind === "date") {
    const [left, right] = [readDate(cell, tab.dateFormat), readDate(value, tab.dateFormat)];
    if (left !== null && right !== null) return left === right;
  }
  return normaliseText(value) === text;
}

function sortRows(tab: RawTab, rows: Row[], index: number, descending: boolean): Row[] {
  const kind = tab.kinds[index];
  const keyOf = (row: Row): string | number | null => {
    const cell = row.cells[index];
    if (isBlank(cell)) return null;
    if (kind === "date") return readDate(cell, tab.dateFormat);
    if (kind === "money") {
      const amount = parseAmountToPaise(cell);
      return amount.ok ? amount.value : null;
    }
    // A text cell in a number column ("NA") has no place in a numeric order, so it goes last with the blanks
    if (kind === "number") return typeof cell === "number" ? cell : null;
    return normaliseText(String(cell));
  };
  // Blanks and unreadable values go last in either order, so they never pose as the earliest date or smallest amount
  return [...rows].sort((a, b) => {
    const [left, right] = [keyOf(a), keyOf(b)];
    if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
    const order = left < right ? -1 : left > right ? 1 : 0;
    return descending ? -order : order;
  });
}

function sumAmounts(rows: readonly Row[], index: number): { sum: number | null; unreadable: number } {
  let sum: number | null = null;
  let unreadable = 0;
  for (const { cells } of rows) {
    if (isBlank(cells[index])) continue;
    const amount = parseAmountToPaise(cells[index]);
    if (!amount.ok) {
      unreadable += 1;
      continue;
    }
    sum = (sum ?? 0) + amount.value;
  }
  return { sum, unreadable };
}

function groupRows(tab: RawTab, rows: readonly Row[], index: number, sumIndex: number) {
  const groups = new Map<string, { value: string | null; count: number; rows: Row[] }>();
  for (const row of rows) {
    const value = textOf(tab, row.cells[index], index);
    const key = value === null ? "" : normaliseText(value);
    const group = groups.get(key) ?? { value, count: 0, rows: [] };
    group.count += 1;
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((a, b) => b.count - a.count)
    .map(({ value, count, rows: members }) => ({ value, count, ...(sumIndex === -1 ? {} : { sum: sumAmounts(members, sumIndex).sum }) }));
}

/** A row as the owner wrote it, in column order; empty cells are left out to keep the result short */
function describeRow(tab: RawTab, row: Row): { row: number; cells: { column: string; value: string }[] } {
  const cells = tab.headers.flatMap((column, index) => {
    const text = textOf(tab, row.cells[index], index);
    return text === null ? [] : [{ column, value: text.slice(0, MAX_CELL_TEXT) }];
  });
  return { row: row.row, cells };
}
