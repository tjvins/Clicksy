import { describe, expect, it } from "vitest";
import { columnIndex, findNewRow, findUnconfirmedCells, isSameChange } from "../src/changes/apply";
import type { Proposal } from "../src/changes/plan";
import { CHANGE_TOOL_DECLARATIONS, CHANGE_TOOLS, findChangeTool, planChange } from "../src/changes/tools";
import type { MappingProfile } from "../src/mapping-profile";
import { hashHeaderRow } from "../src/structure";
import { TOOLS } from "../src/tools/registry";

const PROPOSAL: Proposal = {
  kind: "proposal", id: "8f0c2a52-6b5e-4a43-9a51-3f2a1c0e9b11", action: "update", entity: "Booking", spreadsheet: "sheet1", tab: "Bookings", tabName: "Bookings", row: 4,
  cells: [{ header: "Status", column: "D", before: "Hold", after: "Cancelled", value: "'Cancelled" }, { header: "Package", column: "C", before: null, after: "₹50,000", value: 50000 }],
  summary: "Cancel the booking", warnings: [],
};

describe("change tool registry", () => {
  it("keeps change tools apart from the read registry", () => {
    const readNames = new Set(TOOLS.map((tool) => tool.name));
    expect(CHANGE_TOOLS.some((tool) => readNames.has(tool.name))).toBe(false);
    expect(CHANGE_TOOL_DECLARATIONS.map((tool) => tool.name)).toEqual(CHANGE_TOOLS.map((tool) => tool.name));
  });

  it("types addPayment's fields from the Payment entity and refuses unknown ones", () => {
    const tool = findChangeTool("addPayment");
    expect(tool?.input.safeParse({ fields: { clientName: "Meera", amount: "20000" } }).success).toBe(true);
    expect(tool?.input.safeParse({ fields: { clientName: "Meera", tip: "500" } }).success).toBe(false);
  });

  it("asks which tab when two tabs hold the same kind of record and none is named", async () => {
    const header = ["Client", "Amount"];
    const tab = async (name: string) => ({ spreadsheetId: "sheet1", tab: name, entity: "Payment" as const, headerRow: 1, columns: { clientName: "Client", amount: "Amount" }, dateFormat: "DD/MM/YYYY" as const, currency: "INR" as const, structureHash: await hashHeaderRow(header) });
    const profile: MappingProfile = { version: 1, sheets: [await tab("2025"), await tab("2026")], timezone: "Asia/Kolkata" };
    const tool = findChangeTool("addPayment");
    if (!tool) throw new Error("addPayment missing");
    const read = async () => ({ rows: [header], formulas: [header] });
    expect((await planChange(tool, { fields: { clientName: "Meera", amount: "20000" } }, profile, read)).plan).toMatchObject({ kind: "choose_tab", tabs: ["2025", "2026"] });
    expect((await planChange(tool, { sheet: "2026", fields: { clientName: "Meera", amount: "20000" } }, profile, read)).plan).toMatchObject({ kind: "proposal", tab: "2026" });
  });
});

describe("applying a proposal", () => {
  it("matches a fresh plan of the same change whatever its id", () => {
    expect(isSameChange(PROPOSAL, { ...PROPOSAL, id: "0b5d0f0e-1111-4c4c-8888-000000000000" })).toBe(true);
    expect(isSameChange(PROPOSAL, { ...PROPOSAL, row: 5 })).toBe(false);
    expect(isSameChange(PROPOSAL, { ...PROPOSAL, cells: PROPOSAL.cells.map((cell) => (cell.header === "Status" ? { ...cell, before: "Confirmed" } : cell)) })).toBe(false);
  });

  it("places a new row below the last record, inserting above a totals row and skipping blank rows", () => {
    expect(findNewRow([["Client"], ["A"], ["B"]], 1)).toEqual({ row: 4, insert: false });
    expect(findNewRow([["Client"], ["A"], ["Grand Total", 100]], 1)).toEqual({ row: 3, insert: true });
    expect(findNewRow([["Client"], ["A"], [], ["Total", 5]], 1)).toEqual({ row: 3, insert: false });
    expect(findNewRow([["Title"], ["Client"]], 2)).toEqual({ row: 3, insert: false });
  });

  it("confirms a write only when each cell reads back as written, text without its apostrophe", () => {
    const row = [null, null, 50000, "Cancelled"];
    expect(findUnconfirmedCells(PROPOSAL, row)).toEqual([]);
    expect(findUnconfirmedCells(PROPOSAL, [null, null, 50000, "Hold"])).toEqual([{ header: "Status", holds: "Hold" }]);
  });

  it("turns column letters into indexes", () => {
    expect([columnIndex("A"), columnIndex("Z"), columnIndex("AA")]).toEqual([0, 25, 26]);
  });
});
