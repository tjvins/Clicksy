import { parseStudioDate, type CalendarDate, type DateFormat } from "./dates";
import { normaliseHeader } from "./headers";
import { formatRupees, parseAmountToPaise } from "./money";
import { parsePhone } from "./phones";
import { isBlank, type Cell } from "./sheet";

/**
 * Every data row of one read tab with all its columns, exactly as the owner wrote them. `name` is the owner-facing
 * label (as `tabLabel` gives it); `headers` are unique, a blank header becomes "Column C"
 */
export type RawTab = {
  spreadsheetId: string;
  tab: string;
  name: string;
  dateFormat: DateFormat;
  headers: string[];
  kinds: ColumnKind[];
  rows: { row: number; cells: Cell[] }[];
  /** Set when the tab could not be read (renamed or removed since setup, or too large); it then has no rows */
  unreadable?: "missing" | "too_large";
};

export type ColumnKind = "date" | "money" | "number" | "status" | "phone" | "name" | "text" | "empty";
export type SheetMapColumn = { header: string; kind: ColumnKind; filled: number; examples: string[] };
/** `columnsLeftOut`: columns past the cap, named in full by queryRows' unknown_column reply */
export type SheetMapTab = { tab: string; rowCount: number; columns: SheetMapColumn[]; columnsLeftOut?: number; unreadable?: "missing" | "too_large" };

// Caps keep the map small enough for every prompt; a studio sheet rarely comes near them
const MAX_MAP_TABS = 30;
const MAX_MAP_COLUMNS = 40;
const MAX_EXAMPLES = 5;
const MAX_STATUS_WORDS = 12;
const MAX_EXAMPLE_LENGTH = 40;
/** About 6,000 tokens: room for a studio's usual tabs in full */
const MAX_MAP_CHARACTERS = 24_000;
/** Share of filled cells that must read as a kind for the column to be called that kind; one odd cell in four is allowed */
const MAJORITY = 0.75;
/** A status word is short; longer repeated text is a note */
const MAX_STATUS_LENGTH = 30;

// Header words only tip a column that the data already allows; they never decide alone
// "Due" and "pending" are left out: "Due by" is a date and "Pending" a status as often as an amount
const MONEY_HINT = /\b(amount|amt|price|paid|balance|total|value|fee|fees|charge|charges|advance|quote|quoted|cost|payment|package|budget|rs|inr|rupees|received)\b/;
const NAME_HINT = /\b(name|client|customer|couple|bride|groom|party)\b/;
// Sheets sends dates as day serials. A studio's dates fall within a few decades of today, and are rarely round numbers the
// way amounts are (25000, 40000), so a column of such serials is read as dates
const SERIAL_MIN = 40_000; // 2009
const SERIAL_MAX = 50_000; // 2036
const TOTALS_LABEL = /^(grand\s+|sub\s*)?totals?\b/i;

export function buildRawTab(source: { spreadsheetId: string; tab: string; name: string; dateFormat: DateFormat; headerRow: number }, rows: readonly (readonly Cell[])[]): RawTab {
  const headerCells = rows[source.headerRow - 1] ?? [];
  const body = rows.slice(source.headerRow).flatMap((cells, offset) =>
    cells.every(isBlank) || isTotalsRow(cells) ? [] : [{ row: source.headerRow + 1 + offset, cells: [...cells] }]);
  return describeTab(source, headerCells, body);
}

/** A tab Clicksy was asked to read but could not: listed so the owner hears why, never counted as empty */
export function buildUnreadableTab(source: { spreadsheetId: string; tab: string; name: string; dateFormat: DateFormat }, reason: "missing" | "too_large"): RawTab {
  return { ...describeTab(source, [], []), unreadable: reason };
}

function describeTab(source: { spreadsheetId: string; tab: string; name: string; dateFormat: DateFormat }, headerCells: readonly Cell[], body: RawTab["rows"]): RawTab {
  const width = Math.max(headerCells.length, ...body.map(({ cells }) => cells.length), 0);
  const headers = uniqueHeaders(Array.from({ length: width }, (_, index) => headerCells[index]));
  const kinds = headers.map((header, index) => detectKind(header, body.map(({ cells }) => cells[index]), source.dateFormat));
  return { spreadsheetId: source.spreadsheetId, tab: source.tab, name: source.name, dateFormat: source.dateFormat, headers, kinds, rows: body };
}

// Only a row led by "Total" with nothing but amounts after it; a note such as "Total 2 albums" in a record keeps the record
function isTotalsRow(cells: readonly Cell[]): boolean {
  const filled = cells.filter((cell) => !isBlank(cell));
  const [label, ...rest] = filled;
  return typeof label === "string" && TOTALS_LABEL.test(label.trim()) && rest.every((cell) => parseAmountToPaise(cell).ok);
}

function uniqueHeaders(cells: Cell[]): string[] {
  const seen = new Map<string, number>();
  return cells.map((cell, index) => {
    const text = isBlank(cell) ? `Column ${columnLetter(index)}` : String(cell).trim().slice(0, 100);
    const key = normaliseHeader(text);
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? text : `${text} (${count})`;
  });
}

function columnLetter(index: number): string {
  let letter = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letter = String.fromCharCode(65 + ((n - 1) % 26)) + letter;
  return letter;
}

/** The kind of a column, read from its filled cells; the header only breaks ties the data leaves open */
export function detectKind(header: string, cells: readonly Cell[], dateFormat: DateFormat): ColumnKind {
  const filled = cells.filter((cell) => !isBlank(cell));
  if (filled.length === 0) return "empty";
  const share = (test: (cell: Cell) => boolean) => filled.filter(test).length / filled.length;
  const words = normaliseHeader(header);
  const hasMoneyHint = MONEY_HINT.test(words);
  if (share((cell) => typeof cell === "string" && parseStudioDate(cell, dateFormat).ok) >= MAJORITY) return "date";
  if (share((cell) => typeof cell === "number") >= MAJORITY) {
    if (hasMoneyHint) return "money";
    if (share(isDateSerial) >= MAJORITY && share(isRoundAmount) < 0.5) return "date";
    if (share((cell) => parsePhone(cell).ok) >= MAJORITY) return "phone";
    return "number";
  }
  if (share((cell) => typeof cell === "string" && /₹|\brs\b|\binr\b|\/-|\blakhs?\b/i.test(cell) && parseAmountToPaise(cell).ok) >= MAJORITY) return "money";
  if (share((cell) => parsePhone(cell).ok) >= MAJORITY) return "phone";
  if (NAME_HINT.test(words)) return "name";
  // A status column repeats a few short words; a column where every value differs (ids, notes) is text
  const texts = filled.map((cell) => normaliseText(String(cell)));
  const distinct = new Set(texts);
  if (distinct.size < texts.length && distinct.size <= MAX_STATUS_WORDS && texts.every((text) => text.length <= MAX_STATUS_LENGTH)) return "status";
  return "text";
}

function isRoundAmount(cell: Cell): boolean {
  return typeof cell === "number" && cell % 50 === 0;
}

function isDateSerial(cell: Cell): boolean {
  return typeof cell === "number" && Number.isInteger(cell) && cell >= SERIAL_MIN && cell <= SERIAL_MAX;
}

export function normaliseText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** A cell as the owner and the AI read it: dates as YYYY-MM-DD, money as ₹ text, everything else as written */
export function displayCell(cell: Cell, kind: ColumnKind, dateFormat: DateFormat): string | null {
  if (isBlank(cell)) return null;
  if (kind === "date") {
    const date = readDate(cell, dateFormat);
    if (date !== null) return date;
  }
  if (kind === "money") {
    const amount = parseAmountToPaise(cell);
    if (amount.ok) return formatRupees(amount.value);
  }
  if (typeof cell === "boolean") return cell ? "Yes" : "No";
  return String(cell).trim();
}

/** A cell of a date column as YYYY-MM-DD; a typed filter value ("2026-12-18") reads the same in any tab */
export function readDate(cell: Cell, dateFormat: DateFormat): CalendarDate | null {
  const date = parseStudioDate(cell, dateFormat);
  return date.ok ? date.value : null;
}

/** Per tab: its name, row count, and each column's kind with a few distinct example values */
/**
 * Per tab: its name, row count, and each column's kind with a few distinct example values. Every tab is named, but
 * columns are listed only for the first MAX_MAP_TABS tabs and while the map stays under MAX_MAP_CHARACTERS: the map goes
 * into every Ask prompt, so its size (and the AI cost) stays bounded however many tabs the owner picks
 */
export function buildSheetMap(tabs: readonly RawTab[]): SheetMapTab[] {
  let size = 0;
  return tabs.map((tab, position) => {
    const columns = position < MAX_MAP_TABS ? describeColumns(tab) : [];
    const fits = size + JSON.stringify(columns).length <= MAX_MAP_CHARACTERS;
    const listed = fits ? columns : [];
    size += JSON.stringify(listed).length;
    const leftOut = tab.headers.length - listed.length;
    return {
      tab: tab.name,
      rowCount: tab.rows.length,
      ...(tab.unreadable ? { unreadable: tab.unreadable } : {}),
      ...(leftOut > 0 && !tab.unreadable ? { columnsLeftOut: leftOut } : {}),
      columns: listed,
    };
  });
}

function describeColumns(tab: RawTab): SheetMapColumn[] {
  return tab.headers.slice(0, MAX_MAP_COLUMNS).map((header, index) => {
    const kind = tab.kinds[index] ?? "empty";
    const values = tab.rows.map(({ cells }) => displayCell(cells[index], kind, tab.dateFormat)).filter((value): value is string => value !== null);
    return { header, kind, filled: values.length, examples: examplesOf(values, kind === "status" ? MAX_STATUS_WORDS : MAX_EXAMPLES) };
  });
}

function examplesOf(values: string[], cap: number): string[] {
  const seen = new Map<string, string>();
  for (const value of values) {
    const key = normaliseText(value);
    if (!seen.has(key)) seen.set(key, value.slice(0, MAX_EXAMPLE_LENGTH));
    if (seen.size >= cap) break;
  }
  return [...seen.values()];
}
