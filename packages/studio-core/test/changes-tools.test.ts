import { describe, expect, it } from "vitest";
import { columnIndex, findNewRow, findUnconfirmedCells, isSameChange } from "../src/changes/apply";
import type { Proposal } from "../src/changes/plan";
import { CHANGE_TOOL_DECLARATIONS, CHANGE_TOOLS, findChangeTool, planChange } from "../src/changes/tools";
import type { MappingProfile } from "../src/mapping-profile";
import { hashHeaderRow } from "../src/structure";
import { buildPhosTeamTab, NEW_TEAM_SHEET_ID, PHOS_TEAM_HEADERS } from "../src/team-sheet";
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

describe("the phOS Team list (M22)", () => {
  const HEADER = [...PHOS_TEAM_HEADERS];
  const owner = async () => ({ spreadsheetId: "owner", tab: "Staff", entity: "TeamMember" as const, headerRow: 1, columns: { name: "Name", phone: "Mobile" }, dateFormat: "DD/MM/YYYY" as const, currency: "INR" as const, structureHash: await hashHeaderRow(["Name", "Mobile"]) });
  const tool = () => {
    const found = findChangeTool("addTeamMember");
    if (!found) throw new Error("addTeamMember missing");
    return found;
  };

  it("plans the first add against a sheet that does not exist yet, writing nothing", async () => {
    const profile: MappingProfile = { version: 1, sheets: [], timezone: "Asia/Kolkata" };
    const reads: string[] = [];
    const read = async ({ spreadsheetId }: { spreadsheetId: string }) => {
      reads.push(spreadsheetId);
      return { rows: [HEADER], formulas: [HEADER] };
    };
    const { plan } = await planChange(tool(), { fields: { name: "Sundar", phone: "98765 43210" } }, profile, read);
    expect(plan).toMatchObject({ kind: "proposal", action: "create", spreadsheet: NEW_TEAM_SHEET_ID, tabName: "phOS Team", row: null });
    expect(reads).toEqual([NEW_TEAM_SHEET_ID]);
    expect(plan.kind === "proposal" && plan.cells.map((cell) => [cell.header, cell.after])).toEqual([["Name", "Sundar"], ["Phone", "+919876543210"]]);
  });

  it("adds to the phOS Team sheet even when the owner keeps a team tab of their own", async () => {
    const kept = await buildPhosTeamTab("team1", "Sheet1");
    const profile: MappingProfile = { version: 1, sheets: [await owner(), kept], timezone: "Asia/Kolkata" };
    const read = async () => ({ rows: [HEADER], formulas: [HEADER] });
    expect((await planChange(tool(), { fields: { name: "Sundar", phone: "9876543210" } }, profile, read)).plan).toMatchObject({ kind: "proposal", spreadsheet: "team1", tab: "Sheet1" });
  });

  it("refuses the same name twice on the list", async () => {
    const profile: MappingProfile = { version: 1, sheets: [await buildPhosTeamTab("team1", "Sheet1")], timezone: "Asia/Kolkata" };
    const read = async () => ({ rows: [HEADER, ["Sundar Raj", "+919876543210", "", ""]], formulas: [HEADER, ["Sundar Raj", "+919876543210", "", ""]] });
    expect((await planChange(tool(), { fields: { name: "sundar  raj", phone: "9123456789" } }, profile, read)).plan).toMatchObject({ kind: "already_on_team", name: "Sundar Raj", row: 2 });
  });

  it("makes someone who left active again when they are added back, with the new number", async () => {
    const profile: MappingProfile = { version: 1, sheets: [await buildPhosTeamTab("team1", "Sheet1")], timezone: "Asia/Kolkata" };
    const rows = [HEADER, ["Sundar Raj", "+919876543210", "Candid", "Inactive"]];
    const { plan } = await planChange(tool(), { fields: { name: "Sundar Raj", phone: "9123456789" } }, profile, async () => ({ rows, formulas: rows }));
    expect(plan).toMatchObject({ kind: "proposal", action: "update", row: 2, cells: [{ header: "Phone", after: "+919123456789" }, { header: "Status", before: "Inactive", after: "Active" }] });
  });

  it("sends a team change with no tab named to the phOS Team list when the owner keeps a team tab too", async () => {
    const profile: MappingProfile = { version: 1, sheets: [await owner(), await buildPhosTeamTab("team1", "Sheet1")], timezone: "Asia/Kolkata" };
    const rows = [HEADER, ["Sundar Raj", "+919876543210", "", ""]];
    const cancel = findChangeTool("cancelRecord");
    if (!cancel) throw new Error("cancelRecord missing");
    expect((await planChange(cancel, { entity: "TeamMember", who: "Sundar" }, profile, async () => ({ rows, formulas: rows }))).plan).toMatchObject({ kind: "proposal", spreadsheet: "team1" });
  });

  it("marks a team member inactive in their Status cell, never removing the row", async () => {
    const profile: MappingProfile = { version: 1, sheets: [await buildPhosTeamTab("team1", "Sheet1")], timezone: "Asia/Kolkata" };
    const rows = [HEADER, ["Sundar Raj", "+919876543210", "Candid", "Active"]];
    const cancel = findChangeTool("cancelRecord");
    if (!cancel) throw new Error("cancelRecord missing");
    const { plan } = await planChange(cancel, { entity: "TeamMember", who: "Sundar" }, profile, async () => ({ rows, formulas: rows }));
    expect(plan).toMatchObject({ kind: "proposal", action: "cancel", row: 2, cells: [{ header: "Status", before: "Active", after: "Inactive" }] });
    expect(plan.kind === "proposal" && plan.summary).toContain("Mark Sundar Raj inactive");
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
