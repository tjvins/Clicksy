import { z } from "zod";
import { ENTITY_NAMES, type EntityName } from "../entities";
import { isTotalsRow } from "../normalise";
import { isBlank, type Cell } from "../sheet";
import type { WriteValue } from "./format";
import type { Proposal } from "./plan";

/** A proposal as the Mac sends it back on Confirm: untrusted, so only compared with a fresh plan, never written as is */
export const proposalSchema = z.strictObject({
  kind: z.literal("proposal"),
  id: z.uuid(),
  action: z.enum(["create", "update", "cancel"]),
  entity: z.enum(ENTITY_NAMES as [EntityName, ...EntityName[]]).nullable(),
  spreadsheet: z.string().min(1).max(200),
  tab: z.string().min(1).max(200),
  tabName: z.string().max(400),
  row: z.number().int().min(1).nullable(),
  cells: z.array(z.strictObject({
    header: z.string().max(200),
    column: z.string().regex(/^[A-Z]{1,3}$/),
    before: z.string().max(1000).nullable(),
    after: z.string().max(1000),
    value: z.union([z.string().max(1000), z.number()]),
  })).min(1).max(50),
  summary: z.string().max(4000),
  warnings: z.array(z.string().max(1000)).max(50),
});

/**
 * The owner confirmed exactly this: same row, same cells before and after, same values. The id, summary and warnings are
 * derived, so a fresh plan of the same change matches even though its random id differs
 */
export function isSameChange(shown: Proposal, fresh: Proposal): boolean {
  const key = (proposal: Proposal) => JSON.stringify([proposal.action, proposal.entity, proposal.spreadsheet, proposal.tab, proposal.row, proposal.cells.map((cell) => [cell.header, cell.column, cell.before, cell.after, cell.value])]);
  return key(shown) === key(fresh);
}

/**
 * Where a new row goes: just below the last record, never inside a totals row or a note under the table. `insert` says a
 * blank row must be inserted there first because something already sits in that row
 */
export function findNewRow(rows: readonly (readonly Cell[])[], headerRow: number): { row: number; insert: boolean } {
  let last = headerRow;
  for (let index = headerRow; index < rows.length; index += 1) {
    const cells = rows[index] ?? [];
    if (!cells.every(isBlank) && !isTotalsRow(cells)) last = index + 1;
  }
  const next = rows[last] ?? [];
  return { row: last + 1, insert: !next.every(isBlank) };
}

/** What a written cell reads back as with UNFORMATTED_VALUE: the leading apostrophe that keeps text as text is not stored */
function readsBackAs(value: WriteValue): string | number {
  return typeof value === "number" ? value : value.startsWith("'") ? value.slice(1) : value;
}

/** Cells of the re-read row that do not hold what was written; empty when the write is confirmed */
export function findUnconfirmedCells(proposal: Proposal, rowCells: readonly Cell[]): { header: string; holds: string }[] {
  return proposal.cells.flatMap((cell) => {
    const index = columnIndex(cell.column);
    const actual = rowCells[index];
    const expected = readsBackAs(cell.value);
    const matches = typeof expected === "number" ? typeof actual === "number" && Math.abs(actual - expected) < 1e-9 : actual === expected;
    return matches ? [] : [{ header: cell.header, holds: isBlank(actual) ? "" : String(actual) }];
  });
}

export function columnIndex(column: string): number {
  return [...column].reduce((total, letter) => total * 26 + (letter.charCodeAt(0) - 64), 0) - 1;
}

/** The Activity sheet's Change cell: action, tab, row and each field before to after */
export function describeChange(proposal: Proposal, row: number): string {
  const cells = proposal.cells.map((cell) => `${cell.header}: ${cell.before ?? "(blank)"} → ${cell.after}`).join("; ");
  return `${proposal.action} ${proposal.tabName} row ${row}: ${cells}`;
}
