import type { CalendarDate, DateFormat } from "../dates";
import { getFieldSpecs, type EntityName, type FieldSpec } from "../entities";
import { normaliseHeader } from "../headers";
import type { OtherTab, TabMapping } from "../mapping-profile";
import { formatRupees } from "../money";
import { normaliseTab, isTotalsRow, type NormalisedRecord, type RejectedRow } from "../normalise";
import { nameKey } from "../rules/records";
import { isBlank, type Cell } from "../sheet";
import { parsePhone } from "../phones";
import { buildRawTab, displayCell, normaliseText, readDate, type ColumnKind } from "../sheet-map";
import { parseAmountToPaise } from "../money";
import { checkStructure } from "../structure";
import { checkFields, type ChangeFields, type CheckedFields } from "./fields";
import { showDate, writeAsText, writeDate, writeMoney, writePhone, writeStatus, writeTime, type WriteValue } from "./format";

type Rows = readonly (readonly Cell[])[];

/** A mapped tab as read for a change: values (UNFORMATTED_VALUE) and the same range read with FORMULA rendering */
export type ChangeSheet = { mapping: TabMapping; name: string; rows: Rows; formulas: Rows };
/** A "read as written" tab, likewise */
export type ChangeRowSheet = { tab: OtherTab; name: string; rows: Rows; formulas: Rows };

/** `who` is a name, a phone in any written form, or a booking ref; `date` narrows several records of one client */
export type RecordTarget = { who: string; date?: CalendarDate };
/** A row of a "read as written" tab: the row whose cell under `header` reads `value` */
export type RowTarget = { header: string; value: string };

/** `before` and `after` are what the owner reads; `value` is what is written (Sheets user-entered input) */
export type ProposedCell = { header: string; column: string; before: string | null; after: string; value: WriteValue };

export type Proposal = {
  kind: "proposal";
  id: string;
  action: "create" | "update" | "cancel";
  entity: EntityName | null;
  spreadsheet: string;
  tab: string;
  tabName: string;
  /** null for a new row, added below the last record */
  row: number | null;
  cells: ProposedCell[];
  summary: string;
  warnings: string[];
};

export type RecordMatch = { row: number; label: string };

export type Refusal = { message: string } & (
  | { kind: "ambiguous"; query: string; matches: RecordMatch[] }
  | { kind: "not_found"; query: string }
  | { kind: "formula_cell"; header: string }
  | { kind: "missing_fields"; fields: string[] }
  | { kind: "unknown_field"; field: string; allowed: string[] }
  | { kind: "invalid_value"; field: string; reason: string }
  | { kind: "unmapped_field"; field: string }
  | { kind: "unknown_column"; header: string; headers: string[] }
  | { kind: "cannot_cancel"; spreadsheet: string; tab: string; row: number }
  | { kind: "unreadable_row"; spreadsheet: string; tab: string; row: number; reasons: string[] }
  | { kind: "needs_remap"; missingHeaders: string[]; duplicateHeaders: string[] }
  | { kind: "no_change" }
  | { kind: "already_on_team"; name: string; row: number }
  | { kind: "choose_tab"; tabs: string[] }
  | { kind: "no_tab" }
);

export type ChangePlan = Proposal | Refusal;

const ENTITY_WORDS: Record<EntityName, string> = {
  Client: "client",
  Booking: "booking",
  Event: "shoot",
  TeamMember: "team member",
  CrewAssignment: "crew assignment",
  Payment: "payment",
  PaymentMilestone: "payment milestone",
  Project: "job",
  Enquiry: "enquiry",
  Task: "task",
};

// Only these kinds have a status that means "off"; every other record is left for the owner to remove in the sheet
const CANCEL_MEANING: Partial<Record<EntityName, { field: string; meaning: string }>> = {
  Booking: { field: "status", meaning: "cancelled" },
  Enquiry: { field: "status", meaning: "lost" },
  // A team member is marked inactive, never removed, so their past shoots still read (M22)
  TeamMember: { field: "status", meaning: "inactive" },
};

const NAME_FIELDS = ["clientName", "name", "title", "crewName"];
const DATE_FIELDS = ["eventDate", "date", "dueDate", "shootDate", "askedDate"];

export function columnLetter(index: number): string {
  let letter = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letter = String.fromCharCode(65 + ((n - 1) % 26)) + letter;
  return letter;
}

function isFormula(cell: Cell): boolean {
  return typeof cell === "string" && cell.startsWith("=");
}

// Mapped tabs ------------------------------------------------------------------------------------------------------

type Column = { field: string; header: string; index: number; spec: FieldSpec; cells: Cell[]; isFormulaColumn: boolean };

type OpenedSheet = { columns: Column[]; records: NormalisedRecord[]; rejected: RejectedRow[] };

async function openSheet(sheet: ChangeSheet): Promise<Refusal | OpenedSheet> {
  const { mapping } = sheet;
  const headerCells = sheet.rows[mapping.headerRow - 1] ?? [];
  const structure = await checkStructure(mapping, headerCells);
  if (structure.status === "needs_remap") {
    return { kind: "needs_remap", missingHeaders: structure.missingHeaders, duplicateHeaders: structure.duplicateHeaders, message: `The columns of ${sheet.name} changed since setup. Review the sheet in phOS's settings before changing it` };
  }
  const headers = headerCells.map(normaliseHeader);
  const specs = getFieldSpecs(mapping.entity);
  const body = bodyRows(sheet.rows, mapping.headerRow);
  const formulaBody = bodyRows(sheet.formulas, mapping.headerRow);
  const columns = Object.entries(mapping.columns).flatMap(([field, header]): Column[] => {
    const spec = specs[field];
    if (!spec) return [];
    const index = headers.indexOf(normaliseHeader(header));
    const cells = body.map((cells) => cells[index]);
    const formulaCount = formulaBody.filter((cells) => isFormula(cells[index])).length;
    return [{ field, header, index, spec, cells, isFormulaColumn: formulaCount > 0 && formulaCount * 2 >= Math.max(1, cells.filter((cell) => !isBlank(cell)).length) }];
  });
  const { records, rejected } = normaliseTab(sheet.rows, mapping);
  return { columns, records, rejected };
}

function bodyRows(rows: Rows, headerRow: number): Rows {
  return rows.slice(headerRow).filter((cells) => !cells.every(isBlank) && !isTotalsRow(cells));
}

function writeField(value: string | number, column: Column, mapping: TabMapping): WriteValue {
  const { type } = column.spec;
  if (typeof type === "object") return writeStatus(String(value), type.status, column.cells, mapping.statusWords?.[column.field]);
  switch (type) {
    case "money":
      return writeMoney(Number(value), column.cells);
    case "date":
      return writeDate(String(value), column.cells, mapping.dateFormat);
    case "time":
      return writeTime(String(value), column.cells);
    case "phone":
      return writePhone(String(value), column.cells);
    case "email":
    case "text":
      return writeAsText(String(value));
  }
}

function showValue(value: WriteValue, column: Column, dateFormat: DateFormat, canonical?: string | number | null): string {
  if (canonical !== undefined && canonical !== null) {
    if (column.spec.type === "money") return formatRupees(Number(canonical));
    if (column.spec.type === "date") return showDate(String(canonical), dateFormat);
  }
  const text = String(value);
  return text.startsWith("'") ? text.slice(1) : text;
}

function showBefore(cell: Cell, column: Column, record: NormalisedRecord | undefined, dateFormat: DateFormat): string | null {
  if (isBlank(cell)) return null;
  return showValue(typeof cell === "boolean" ? (cell ? "Yes" : "No") : (cell as WriteValue), column, dateFormat, record?.values[column.field]);
}

/** Field names the owner reads: the sheet's own header for each field */
function describeCells(cells: readonly ProposedCell[]): string {
  return cells.map((cell) => (cell.before === null ? `${cell.header} ${cell.after}` : `${cell.header} ${cell.before} → ${cell.after}`)).join(", ");
}

function recordName(record: NormalisedRecord): string {
  const field = NAME_FIELDS.find((name) => typeof record.values[name] === "string");
  return field ? String(record.values[field]) : `row ${record.row}`;
}

function recordLabel(record: NormalisedRecord, dateFormat: DateFormat): string {
  const date = DATE_FIELDS.map((field) => record.values[field]).find((value) => typeof value === "string");
  const parts = [recordName(record), typeof date === "string" ? showDate(date, dateFormat) : null, `row ${record.row}`];
  return parts.filter(Boolean).join(", ");
}

/** Booking ref first, then phone in any written form, then name: exact, else word prefix. Never picks between several */
function findRecords(records: readonly NormalisedRecord[], target: RecordTarget): NormalisedRecord[] {
  const query = target.who.trim();
  const byRef = records.filter((record) => typeof record.values.bookingRef === "string" && normaliseText(record.values.bookingRef) === normaliseText(query));
  const digits = query.replace(/\D/g, "");
  const phone = parsePhone(query);
  const byPhone = digits.length >= 6
    ? records.filter((record) => typeof record.values.phone === "string" && (phone.ok ? record.values.phone === phone.value : record.values.phone.replace(/\D/g, "").endsWith(digits)))
    : [];
  const key = nameKey(query);
  const names = (record: NormalisedRecord) => NAME_FIELDS.map((field) => record.values[field]).filter((value): value is string => typeof value === "string").map(nameKey);
  const exact = key === "" ? [] : records.filter((record) => names(record).includes(key));
  const prefix = key === "" ? [] : records.filter((record) => names(record).some((name) => ` ${name} `.includes(` ${key}`)));
  return [byRef, byPhone, exact, prefix].find((matches) => matches.length > 0) ?? [];
}

/** The one record the owner means, or why not: none, several, none on the given date, or a row phOS cannot read */
function pickRecord(opened: OpenedSheet, target: RecordTarget, sheet: ChangeSheet): Refusal | NormalisedRecord {
  const word = ENTITY_WORDS[sheet.mapping.entity];
  const { dateFormat } = sheet.mapping;
  const found = findRecords(opened.records, target);
  const onDate = target.date === undefined ? found : found.filter((record) => DATE_FIELDS.some((field) => record.values[field] === target.date));
  if (onDate.length === 1) return onDate[0] as NormalisedRecord;
  const listed = (records: readonly NormalisedRecord[]) => records.map((record) => ({ row: record.row, label: recordLabel(record, dateFormat) }));
  if (onDate.length > 1) return { kind: "ambiguous", query: target.who, matches: listed(onDate), message: `${onDate.length} ${word}s match '${target.who}' in ${sheet.name}. Say which one` };
  if (found.length > 0 && target.date !== undefined) {
    return { kind: "ambiguous", query: target.who, matches: listed(found), message: `No ${word} for '${target.who}' on ${showDate(target.date, dateFormat)} in ${sheet.name}. Say which one` };
  }
  const unreadable = findUnreadableRow(opened, target, sheet);
  if (unreadable) {
    return { kind: "unreadable_row", spreadsheet: sheet.mapping.spreadsheetId, tab: sheet.mapping.tab, row: unreadable.row, reasons: unreadable.reasons, message: `Row ${unreadable.row} of ${sheet.name} looks like '${target.who}', but phOS cannot read it (${unreadable.reasons.join("; ")}). Open it in Google Sheets to fix it` };
  }
  return { kind: "not_found", query: target.who, message: `No ${word} for '${target.who}' in ${sheet.name}` };
}

// A row the readers skipped (an empty required cell, an unreadable amount) cannot be changed safely, but the owner is
// told where it is rather than that it does not exist
function findUnreadableRow(opened: OpenedSheet, target: RecordTarget, sheet: ChangeSheet): RejectedRow | undefined {
  const key = nameKey(target.who);
  if (key === "") return undefined;
  const indexes = opened.columns.filter((column) => NAME_FIELDS.includes(column.field) || column.field === "bookingRef").map((column) => column.index);
  return opened.rejected.find((rejected) => {
    const cells = sheet.rows[rejected.row - 1] ?? [];
    return indexes.some((index) => typeof cells[index] === "string" && ` ${nameKey(cells[index] as string)} `.includes(` ${key}`));
  });
}

function fieldRefusal(check: Exclude<ReturnType<typeof checkFields>, { kind: "ok" }>, entity: EntityName): Refusal {
  const word = ENTITY_WORDS[entity];
  switch (check.kind) {
    case "unknown_field":
      return { ...check, message: `A ${word} has no field '${check.field}'. Its fields are ${check.allowed.join(", ")}` };
    case "missing_fields":
      return { ...check, message: `A new ${word} needs ${check.fields.join(", ")}` };
    case "invalid_value":
      return { ...check, message: `${check.field}: ${check.reason}` };
  }
}

// Random, so two identical real entries (two ₹5,000 cash payments on one day) are two proposals. A double tap on one
// proposal repeats its id; apply checks a fresh plan against the cells, never against the id
function propose(proposal: Omit<Proposal, "id">): Proposal {
  return { ...proposal, id: crypto.randomUUID() };
}

function checkedFor(sheet: ChangeSheet, mode: "create" | "update", fields: ChangeFields, columns: readonly Column[]): Refusal | CheckedFields {
  const check = checkFields(sheet.mapping.entity, mode, fields, sheet.mapping.statusWords);
  if (check.kind !== "ok") return fieldRefusal(check, sheet.mapping.entity);
  const unmapped = Object.keys(check.fields).find((field) => !columns.some((column) => column.field === field));
  if (unmapped !== undefined) return { kind: "unmapped_field", field: unmapped, message: `${sheet.name} has no column for ${unmapped}` };
  return check.fields;
}

function isRefusal(value: object): value is Refusal {
  return "kind" in value && "message" in value && value.kind !== "proposal";
}

/** A new record as a new row below the last one, every cell in the column's own format */
export async function planCreate(sheet: ChangeSheet, fields: ChangeFields): Promise<ChangePlan> {
  const opened = await openSheet(sheet);
  if (isRefusal(opened)) return opened;
  const checked = checkedFor(sheet, "create", fields, opened.columns);
  if (isRefusal(checked)) return checked;
  const formulaColumn = opened.columns.find((column) => column.isFormulaColumn && Object.hasOwn(checked, column.field));
  if (formulaColumn) return { kind: "formula_cell", header: formulaColumn.header, message: `${formulaColumn.header} in ${sheet.name} is worked out by a formula, so phOS cannot write it` };
  const twin = sheet.mapping.entity === "TeamMember" ? findSameMember(opened.records, checked.name) : undefined;
  // Someone who left and comes back is made active again on their own row, with the details just given
  if (twin && twin.values.status === "inactive" && opened.columns.some((column) => column.field === "status")) {
    const { name: _name, ...rest } = checked;
    return updateRecord(sheet, opened.columns, twin, { ...rest, status: "active" }, "update");
  }
  if (twin) return { kind: "already_on_team", name: String(twin.values.name), row: twin.row, message: `${String(twin.values.name)} is already on ${sheet.name}. Change their number instead of adding them again` };

  const cells = opened.columns
    .filter((column) => Object.hasOwn(checked, column.field))
    .sort((a, b) => a.index - b.index)
    .map((column): ProposedCell => {
      const value = writeField(checked[column.field] as string | number, column, sheet.mapping);
      return { header: column.header, column: columnLetter(column.index), before: null, after: showValue(value, column, sheet.mapping.dateFormat, checked[column.field]), value };
    });
  const warnings = opened.columns.filter((column) => column.isFormulaColumn).map((column) => `${column.header} is a formula column and is left blank; fill it down in Google Sheets if it does not fill itself`);
  if (sheet.rows.slice(sheet.mapping.headerRow).some(isTotalsRow)) warnings.push(`${sheet.name} has a totals row; check the new row lands above it and the total includes it`);
  const word = ENTITY_WORDS[sheet.mapping.entity];
  const who = NAME_FIELDS.map((field) => checked[field]).find((value) => typeof value === "string");
  return propose({
    kind: "proposal", action: "create", entity: sheet.mapping.entity, spreadsheet: sheet.mapping.spreadsheetId, tab: sheet.mapping.tab, tabName: sheet.name, row: null, cells,
    summary: `New ${word}${who ? ` for ${who}` : ""} in ${sheet.name}: ${describeCells(cells)}`,
    warnings,
  });
}

// The same name twice on one team list would make every message to that person ambiguous
function findSameMember(records: readonly NormalisedRecord[], name: unknown): NormalisedRecord | undefined {
  if (typeof name !== "string") return undefined;
  return records.find((record) => typeof record.values.name === "string" && nameKey(record.values.name) === nameKey(name));
}

/** Changes the given fields of one record; untouched cells stay as they are */
export async function planUpdate(sheet: ChangeSheet, target: RecordTarget, fields: ChangeFields): Promise<ChangePlan> {
  const opened = await openSheet(sheet);
  if (isRefusal(opened)) return opened;
  const checked = checkedFor(sheet, "update", fields, opened.columns);
  if (isRefusal(checked)) return checked;
  const record = pickRecord(opened, target, sheet);
  if (isRefusal(record)) return record;
  return updateRecord(sheet, opened.columns, record, checked, "update");
}

/** Marks a booking cancelled or an enquiry lost in its own status column; any other record is never cancelled here */
export async function planCancel(sheet: ChangeSheet, target: RecordTarget): Promise<ChangePlan> {
  const opened = await openSheet(sheet);
  if (isRefusal(opened)) return opened;
  const record = pickRecord(opened, target, sheet);
  if (isRefusal(record)) return record;
  const cancel = CANCEL_MEANING[sheet.mapping.entity];
  if (!cancel) {
    return { kind: "cannot_cancel", spreadsheet: sheet.mapping.spreadsheetId, tab: sheet.mapping.tab, row: record.row, message: `phOS cannot cancel a ${ENTITY_WORDS[sheet.mapping.entity]}. Open row ${record.row} of ${sheet.name} in Google Sheets to change it` };
  }
  if (!opened.columns.some((column) => column.field === cancel.field)) {
    return { kind: "unmapped_field", field: cancel.field, message: `${sheet.name} has no status column to mark it ${cancel.meaning === "inactive" ? "inactive" : "cancelled"}` };
  }
  return updateRecord(sheet, opened.columns, record, { [cancel.field]: cancel.meaning }, "cancel");
}

async function updateRecord(sheet: ChangeSheet, columns: readonly Column[], record: NormalisedRecord, checked: CheckedFields, action: "update" | "cancel"): Promise<ChangePlan> {
  const rowIndex = record.row - 1;
  const rowCells = sheet.rows[rowIndex] ?? [];
  const formulaCells = sheet.formulas[rowIndex] ?? [];
  const touched = columns.filter((column) => Object.hasOwn(checked, column.field)).sort((a, b) => a.index - b.index);
  const formulaColumn = touched.find((column) => isFormula(formulaCells[column.index]));
  if (formulaColumn) return { kind: "formula_cell", header: formulaColumn.header, message: `${formulaColumn.header} in row ${record.row} of ${sheet.name} is worked out by a formula, so phOS cannot change it` };

  const cells = touched.flatMap((column): ProposedCell[] => {
    if (record.values[column.field] === checked[column.field]) return [];
    const value = writeField(checked[column.field] as string | number, column, sheet.mapping);
    return [{
      header: column.header,
      column: columnLetter(column.index),
      before: showBefore(rowCells[column.index], column, record, sheet.mapping.dateFormat),
      after: showValue(value, column, sheet.mapping.dateFormat, checked[column.field]),
      value,
    }];
  });
  const word = ENTITY_WORDS[sheet.mapping.entity];
  if (cells.length === 0) return { kind: "no_change", message: `The ${word} for ${recordName(record)} already says that` };
  const label = recordLabel(record, sheet.mapping.dateFormat);
  return propose({
    kind: "proposal", action, entity: sheet.mapping.entity, spreadsheet: sheet.mapping.spreadsheetId, tab: sheet.mapping.tab, tabName: sheet.name, row: record.row, cells,
    summary: action === "update" ? `Change the ${word} for ${label} in ${sheet.name}: ${describeCells(cells)}`
      : sheet.mapping.entity === "TeamMember" ? `Mark ${recordName(record)} inactive in ${sheet.name}, so phOS stops messaging them: ${describeCells(cells)}`
        : `Cancel the ${word} for ${label} in ${sheet.name}: ${describeCells(cells)}`,
    warnings: [],
  });
}

// "Read as written" tabs -------------------------------------------------------------------------------------------

type OpenedRows = { headers: string[]; kinds: ColumnKind[]; rows: { row: number; cells: Cell[] }[]; formulaColumns: Set<number> };

function openRowSheet(sheet: ChangeRowSheet): OpenedRows {
  const raw = buildRawTab({ ...sheet.tab, name: sheet.name }, sheet.rows);
  const formulaColumns = new Set<number>();
  raw.headers.forEach((_, index) => {
    const formulas = raw.rows.filter(({ row }) => isFormula(sheet.formulas[row - 1]?.[index])).length;
    if (formulas > 0 && formulas * 2 >= raw.rows.length) formulaColumns.add(index);
  });
  return { headers: raw.headers, kinds: raw.kinds, rows: raw.rows, formulaColumns };
}

type RowEntry = { index: number; after: string; value: WriteValue };

/** A cell of a "read as written" tab as the owner reads it: dates in the tab's order, amounts in rupees */
function showRowCell(cell: Cell, kind: ColumnKind, dateFormat: DateFormat): string | null {
  const date = kind === "date" ? readDate(cell, dateFormat) : null;
  if (date !== null) return showDate(date, dateFormat);
  return displayCell(cell, kind, dateFormat);
}

// Amounts and dates go into amount and date columns as the column holds them, so the owner's totals and filters still
// count them; everything else is text exactly as given
function writeRowValue(text: string, index: number, opened: OpenedRows, sheet: ChangeRowSheet): RowEntry | string {
  const kind = opened.kinds[index] ?? "text";
  const column = opened.rows.map(({ cells }) => cells[index]);
  const { dateFormat } = sheet.tab;
  if (kind === "money") {
    const amount = parseAmountToPaise(text);
    if (!amount.ok || amount.value < 0) return `'${text}' is not an amount`;
    return { index, after: formatRupees(amount.value), value: writeMoney(amount.value, column) };
  }
  if (kind === "date") {
    const date = readDate(text, dateFormat);
    if (date === null) return `'${text}' is not a date`;
    return { index, after: showDate(date, dateFormat), value: writeDate(date, column, dateFormat) };
  }
  if (kind === "number" && /^-?\d+(\.\d+)?$/.test(text)) return { index, after: text, value: Number(text) };
  return { index, after: text, value: writeAsText(text) };
}

function resolveHeaders(opened: OpenedRows, values: Readonly<Record<string, string>>, sheet: ChangeRowSheet): Refusal | RowEntry[] {
  const entries: RowEntry[] = [];
  for (const [header, value] of Object.entries(values)) {
    const index = opened.headers.findIndex((name) => normaliseHeader(name) === normaliseHeader(header));
    if (index === -1) return { kind: "unknown_column", header, headers: opened.headers, message: `${sheet.name} has no column '${header}'. Its columns are ${opened.headers.join(", ")}` };
    const text = value.trim();
    if (text === "") continue;
    if (text.length > 500) return { kind: "invalid_value", field: header, reason: "is longer than 500 characters", message: `${header} is longer than 500 characters` };
    const entry = writeRowValue(text, index, opened, sheet);
    if (typeof entry === "string") return { kind: "invalid_value", field: header, reason: entry, message: `${header}: ${entry}` };
    entries.push(entry);
  }
  if (entries.length === 0) return { kind: "missing_fields", fields: opened.headers, message: `Say what to write in ${sheet.name}` };
  return entries.sort((a, b) => a.index - b.index);
}

/** A new row in a "read as written" tab: text by header name, exactly as given */
export async function planCreateRow(sheet: ChangeRowSheet, values: Readonly<Record<string, string>>): Promise<ChangePlan> {
  const opened = openRowSheet(sheet);
  const entries = resolveHeaders(opened, values, sheet);
  if (!Array.isArray(entries)) return entries;
  const formula = entries.find(({ index }) => opened.formulaColumns.has(index));
  if (formula) return { kind: "formula_cell", header: opened.headers[formula.index] ?? "", message: `${opened.headers[formula.index]} in ${sheet.name} is worked out by a formula, so phOS cannot write it` };
  const cells = entries.map(({ index, after, value }): ProposedCell => ({ header: opened.headers[index] ?? "", column: columnLetter(index), before: null, after, value }));
  const warnings = [...opened.formulaColumns].map((index) => `${opened.headers[index]} is a formula column and is left blank; fill it down in Google Sheets if it does not fill itself`);
  return propose({
    kind: "proposal", action: "create", entity: null, spreadsheet: sheet.tab.spreadsheetId, tab: sheet.tab.tab, tabName: sheet.name, row: null, cells,
    summary: `New row in ${sheet.name}: ${describeCells(cells)}`,
    warnings,
  });
}

/** Changes cells of the one row whose `target.header` cell reads `target.value` (exactly, else as a word prefix) */
export async function planUpdateRow(sheet: ChangeRowSheet, target: RowTarget, values: Readonly<Record<string, string>>): Promise<ChangePlan> {
  const opened = openRowSheet(sheet);
  const entries = resolveHeaders(opened, values, sheet);
  if (!Array.isArray(entries)) return entries;
  const found = findRow(opened, target, sheet);
  if (!("cells" in found)) return found;
  const { row, cells: rowCells } = found;
  const formulaRow = sheet.formulas[row - 1] ?? [];
  const formula = entries.find(({ index }) => isFormula(formulaRow[index]));
  if (formula) return { kind: "formula_cell", header: opened.headers[formula.index] ?? "", message: `${opened.headers[formula.index]} in row ${row} of ${sheet.name} is worked out by a formula, so phOS cannot change it` };
  const cells = entries.flatMap(({ index, after, value }): ProposedCell[] => {
    const before = showRowCell(rowCells[index], opened.kinds[index] ?? "text", sheet.tab.dateFormat);
    if (before === after) return [];
    return [{ header: opened.headers[index] ?? "", column: columnLetter(index), before, after, value }];
  });
  if (cells.length === 0) return { kind: "no_change", message: `Row ${row} of ${sheet.name} already says that` };
  return propose({
    kind: "proposal", action: "update", entity: null, spreadsheet: sheet.tab.spreadsheetId, tab: sheet.tab.tab, tabName: sheet.name, row, cells,
    summary: `Change row ${row} of ${sheet.name}: ${describeCells(cells)}`,
    warnings: [],
  });
}

function findRow(opened: OpenedRows, target: RowTarget, sheet: ChangeRowSheet): Refusal | { row: number; cells: Cell[] } {
  const targetIndex = opened.headers.findIndex((name) => normaliseHeader(name) === normaliseHeader(target.header));
  if (targetIndex === -1) return { kind: "unknown_column", header: target.header, headers: opened.headers, message: `${sheet.name} has no column '${target.header}'. Its columns are ${opened.headers.join(", ")}` };
  const key = normaliseText(target.value);
  if (key === "") return { kind: "not_found", query: target.value, message: `Say which row of ${sheet.name} to change` };
  const textOf = (cells: Cell[]) => normaliseText(String(cells[targetIndex] ?? ""));
  const exact = opened.rows.filter(({ cells }) => textOf(cells) === key);
  const matches = exact.length > 0 ? exact : opened.rows.filter(({ cells }) => ` ${textOf(cells)} `.includes(` ${key}`));
  if (matches.length === 0) return { kind: "not_found", query: target.value, message: `No row in ${sheet.name} has ${target.header} '${target.value}'` };
  if (matches.length > 1) {
    return {
      kind: "ambiguous", query: target.value,
      matches: matches.map(({ row, cells }) => ({ row, label: `${String(cells[targetIndex] ?? "").trim()}, row ${row}` })),
      message: `${matches.length} rows in ${sheet.name} match '${target.value}'. Say which one`,
    };
  }
  return matches[0] as { row: number; cells: Cell[] };
}

/** Rows of "read as written" tabs are never cancelled by phOS: the owner gets the row's place to open it */
export async function planCancelRow(sheet: ChangeRowSheet, target: RowTarget): Promise<ChangePlan> {
  const found = findRow(openRowSheet(sheet), target, sheet);
  if (!("cells" in found)) return found;
  return { kind: "cannot_cancel", spreadsheet: sheet.tab.spreadsheetId, tab: sheet.tab.tab, row: found.row, message: `phOS cannot cancel rows in ${sheet.name}. Open row ${found.row} in Google Sheets to change it` };
}
