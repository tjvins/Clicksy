// A cell as the Sheets API returns it with UNFORMATTED_VALUE: numbers for amounts and date serials, text otherwise
export type Cell = string | number | boolean | null | undefined;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export function parsed<T>(value: T): ParseResult<T> {
  return { ok: true, value };
}

export function failed<T>(reason: string): ParseResult<T> {
  return { ok: false, reason };
}

export function isBlank(cell: Cell): boolean {
  return cell === null || cell === undefined || (typeof cell === "string" && cell.trim() === "");
}

export function describeCell(cell: Cell): string {
  return `'${String(cell).slice(0, 40)}'`;
}
