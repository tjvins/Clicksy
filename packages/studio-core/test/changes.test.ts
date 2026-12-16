import { describe, expect, it } from "vitest";
import { planCancel, planCancelRow, planCreate, planCreateRow, planUpdate, planUpdateRow, type ChangePlan, type ChangeRowSheet, type ChangeSheet, type Proposal } from "../src/changes/plan";
import type { DateFormat } from "../src/dates";
import type { EntityName } from "../src/entities";
import type { TabMapping } from "../src/mapping-profile";
import { normaliseTab } from "../src/normalise";
import type { Cell } from "../src/sheet";
import { hashHeaderRow } from "../src/structure";
import { CLIENTS_TAB, PAYMENTS_TAB, PAYMENT_HEADERS, buildPaymentsTab } from "./fixtures/sample-sheets";

type Rows = Cell[][];

// Layouts copied from real studio registers: their own headers, ₹ text and plain-number amounts, serial and text dates,
// their own status words, formula columns
const BOOKING_ROWS: Rows = [
  ["Booking ID", "Customer Name", "Event Type", "Event Date", "Start Time", "Venue", "Total Amount", "Advance", "Balance", "Booking Status"],
  ["BK-1002", "Meera Krishnan", "Corporate", 46384, 0.3541666666666667, "ITC Grand Chola", 85000, 20000, 65000, "Confirmed"],
  ["BK-1003", "Priya Deshmukh", "Birthday", 46392, 0.75, "The Leela Palace", 45000, 10000, 35000, "Pending"],
  ["BK-1004", "Priya Sharma", "Wedding", 46400, 0.25, "Taj Coromandel", 345000, 100000, 245000, "Confirmed"],
  ["BK-1005", "Priya Sharma", "Reception", 46401, 0.75, "Taj Coromandel", 150000, 0, 150000, "Confirmed"],
];
const BOOKING_FORMULAS: Rows = BOOKING_ROWS.map((row, index) => (index === 0 ? row : row.map((cell, column) => (column === 8 ? `=G${index + 1}-H${index + 1}` : cell))));
const BOOKING_COLUMNS = { bookingRef: "Booking ID", clientName: "Customer Name", eventType: "Event Type", eventDate: "Event Date", start: "Start Time", venue: "Venue", packageValue: "Total Amount", amountPaid: "Advance", balanceDue: "Balance", status: "Booking Status" };

const ENQUIRY_ROWS: Rows = [
  ["Name", "Phone", "Enquiry Date", "Wedding Date", "Lead Status", "Quote"],
  ["Ananya Rao", "98450 12345", "02-Dec-2026", "14-Feb-2027", "Quoted", "₹2,40,000"],
  ["Karthik S", "+91 99000 11122", "05-Dec-2026", "20-Mar-2027", "Follow up", "₹1,80,000"],
];
const ENQUIRY_COLUMNS = { name: "Name", phone: "Phone", askedDate: "Enquiry Date", eventDate: "Wedding Date", status: "Lead Status", quoteAmount: "Quote" };

const PROJECT_ROWS: Rows = [
  ["Job ID", "Booking ID", "Customer Name", "Shoot Date", "Editing", "Client Approval Status", "Delivery Date"],
  ["JOB-1004", "BK-2026-058", "Kavya & Dev Patel", 46370, "In Progress", "Changes Requested", "10/01/2027"],
  ["JOB-1006", "BK-1002", "Meera Krishnan", 46384, "Done", "In Review", "20/01/2027"],
];
const PROJECT_COLUMNS = { bookingRef: "Booking ID", clientName: "Customer Name", shootDate: "Shoot Date", editing: "Editing", approval: "Client Approval Status", promisedDate: "Delivery Date" };

const EVENT_ROWS: Rows = [
  ["Client", "Function", "Date", "Time", "Venue", "Photographer"],
  ["Meera Krishnan", "Mehendi", "18/12/2026", "4:00 PM", "Home", "Ravi"],
];
const CREW_ROWS: Rows = [
  ["Date", "Client", "Crew Name", "Role", "Reporting Time"],
  ["18/12/2026", "Meera Krishnan", "Ravi", "Candid", "15:30"],
];
const MILESTONE_ROWS: Rows = [
  ["Client", "Booking ID", "Instalment", "Due Amount", "Due On"],
  ["Meera Krishnan", "BK-1002", "Advance", "Rs. 20000/-", "2026-11-01"],
];
const TASK_ROWS: Rows = [
  ["Task", "Due", "Status", "Client"],
  ["Send album proofs", "20/12/2026", "Open", "Meera Krishnan"],
];

async function sheetOf(entity: EntityName, rows: Rows, columns: Record<string, string>, extra: Partial<TabMapping> = {}, formulas: Rows = rows): Promise<ChangeSheet> {
  const headerRow = extra.headerRow ?? 1;
  const mapping: TabMapping = {
    spreadsheetId: `s-${entity}`, tab: "Sheet1", entity, headerRow, columns, dateFormat: "DD/MM/YYYY", currency: "INR",
    structureHash: await hashHeaderRow(rows[headerRow - 1] ?? []), ...extra,
  };
  return { mapping, name: `${entity} register`, rows, formulas };
}

const bookings = () => sheetOf("Booking", BOOKING_ROWS, BOOKING_COLUMNS, { statusWords: { status: { pending: "tentative" } } }, BOOKING_FORMULAS);
const enquiries = () => sheetOf("Enquiry", ENQUIRY_ROWS, ENQUIRY_COLUMNS);
const clients = () => sheetOf("Client", CLIENTS_TAB, { name: "Customer Name", phone: "Mobile", email: "Email ID", externalRef: "Client Code" });
const payments = async (): Promise<ChangeSheet> => ({ mapping: await buildPaymentsTab(), name: "Payments 2026", rows: PAYMENTS_TAB, formulas: PAYMENTS_TAB });
const projects = () => sheetOf("Project", PROJECT_ROWS, PROJECT_COLUMNS, { statusWords: { approval: { "in review": "waiting_approval", "changes requested": "in_progress" } } });
const events = () => sheetOf("Event", EVENT_ROWS, { clientName: "Client", type: "Function", date: "Date", start: "Time", venue: "Venue", photographer: "Photographer" });
const crew = () => sheetOf("CrewAssignment", CREW_ROWS, { eventDate: "Date", clientName: "Client", crewName: "Crew Name", role: "Role", callTime: "Reporting Time" });
const milestones = () => sheetOf("PaymentMilestone", MILESTONE_ROWS, { clientName: "Client", bookingRef: "Booking ID", name: "Instalment", amount: "Due Amount", dueDate: "Due On" }, { dateFormat: "YYYY-MM-DD" });
const tasks = () => sheetOf("Task", TASK_ROWS, { title: "Task", dueDate: "Due", status: "Status", clientName: "Client" });

function proposal(plan: ChangePlan): Proposal {
  if (plan.kind !== "proposal") throw new Error(`expected a proposal, got ${plan.kind}: ${plan.message}`);
  return plan;
}

function columnIndex(letter: string): number {
  return [...letter].reduce((total, char) => total * 26 + char.charCodeAt(0) - 64, 0) - 1;
}

// What the sheet holds after the write: Sheets drops the text marker apostrophe
function applyToRows(rows: Rows, plan: Proposal): { rows: Rows; row: number } {
  const next = rows.map((cells) => [...cells]);
  const row = plan.row ?? next.length + 1;
  const width = Math.max(...rows.map((cells) => cells.length));
  next[row - 1] ??= Array.from({ length: width }, () => null);
  for (const cell of plan.cells) {
    const written = typeof cell.value === "string" && cell.value.startsWith("'") ? cell.value.slice(1) : cell.value;
    (next[row - 1] as Cell[])[columnIndex(cell.column)] = written;
  }
  return { rows: next, row };
}

function readBack(sheet: ChangeSheet, plan: Proposal) {
  const { rows, row } = applyToRows(sheet.rows as Rows, plan);
  const read = normaliseTab(rows, sheet.mapping);
  const record = read.records.find((entry) => entry.row === row);
  if (!record) throw new Error(`row ${row} did not read back: ${JSON.stringify(read.rejected)}`);
  return record.values;
}

describe("planCreate", () => {
  it("adds a payment in the column's most common amount, date and status forms, and it reads back as asked", async () => {
    const sheet = await payments();
    const plan = proposal(await planCreate(sheet, { clientName: "Priya & Arjun", bookingRef: "BK-101", amount: 20000, date: "2026-12-16", method: "UPI", status: "received" }));
    expect(plan.row).toBeNull();
    expect(plan.cells.map((cell) => [cell.header, cell.column, cell.value])).toEqual([
      ["Client Name", "A", "'Priya & Arjun"], ["Booking ID", "B", "'BK-101"], ["Amount Paid", "C", "'20000"], ["Paid On", "D", "'16/12/2026"], ["Mode", "E", "'UPI"], ["Status", "F", "'Paid"],
    ]);
    expect(plan.summary).toContain("New payment for Priya & Arjun in Payments 2026");
    expect(readBack(sheet, plan)).toMatchObject({ amount: 20_000_00, date: "2026-12-16", status: "received", clientName: "Priya & Arjun" });
  });

  it("adds a booking with numbers and date serials where the column holds them, in the owner's word for the status", async () => {
    const sheet = await bookings();
    const plan = proposal(await planCreate(sheet, { clientName: "Ravi Kumar", eventDate: "2027-01-20", start: "18:30", packageValue: "1.5 lakh", status: "tentative" }));
    const byHeader = Object.fromEntries(plan.cells.map((cell) => [cell.header, cell.value]));
    expect(byHeader).toEqual({ "Customer Name": "'Ravi Kumar", "Event Date": 46407, "Start Time": 0.7708333333333334, "Total Amount": 150000, "Booking Status": "'Pending" });
    expect(plan.cells.find((cell) => cell.header === "Event Date")?.after).toBe("20/01/2027");
    expect(plan.cells.find((cell) => cell.header === "Total Amount")?.after).toBe("₹1,50,000");
    expect(readBack(sheet, plan)).toMatchObject({ clientName: "Ravi Kumar", eventDate: "2027-01-20", start: "18:30", packageValue: 150_000_00, status: "tentative" });
  });

  it("leaves a formula column blank and warns", async () => {
    const plan = proposal(await planCreate(await bookings(), { clientName: "Ravi Kumar" }));
    expect(plan.cells.map((cell) => cell.header)).not.toContain("Balance");
    expect(plan.warnings[0]).toContain("Balance is a formula column");
  });

  it("refuses to write a value into a formula column", async () => {
    const plan = await planCreate(await bookings(), { clientName: "Ravi Kumar", balanceDue: 5000 });
    expect(plan).toMatchObject({ kind: "formula_cell", header: "Balance" });
  });

  it("adds an enquiry with month-name dates, ₹ text and a phone written as text", async () => {
    const sheet = await enquiries();
    const plan = proposal(await planCreate(sheet, { name: "Divya M", phone: "+91 98400 55555", askedDate: "2026-12-16", status: "new", quoteAmount: "2,00,000" }));
    const byHeader = Object.fromEntries(plan.cells.map((cell) => [cell.header, cell.value]));
    expect(byHeader).toMatchObject({ "Enquiry Date": "'16-Dec-2026", Quote: "'₹2,00,000", Phone: "'+919840055555", "Lead Status": "'New" });
    expect(readBack(sheet, plan)).toMatchObject({ name: "Divya M", phone: "+919840055555", askedDate: "2026-12-16", status: "new", quoteAmount: 2_00_000_00 });
  });

  it("round-trips a new record of every other kind", async () => {
    const cases: [ChangeSheet, Record<string, string | number>, Record<string, unknown>][] = [
      [await clients(), { name: "Divya M", phone: "9840055555", email: "Divya@Example.com" }, { name: "Divya M", phone: "+919840055555", email: "divya@example.com" }],
      [await projects(), { clientName: "Divya M", shootDate: "2027-02-01", editing: "not_started", approval: "in_progress", promisedDate: "2027-03-01" }, { shootDate: "2027-02-01", editing: "not_started", approval: "in_progress", promisedDate: "2027-03-01" }],
      [await events(), { clientName: "Divya M", type: "Sangeet", date: "2027-02-01", start: "19:00", venue: "Hall" }, { date: "2027-02-01", start: "19:00", type: "Sangeet" }],
      [await crew(), { eventDate: "2027-02-01", crewName: "Ravi", role: "Video", callTime: "17:15" }, { eventDate: "2027-02-01", crewName: "Ravi", callTime: "17:15" }],
      [await milestones(), { clientName: "Divya M", name: "Balance", amount: 50000, dueDate: "2027-02-01" }, { amount: 50_000_00, dueDate: "2027-02-01", name: "Balance" }],
      [await tasks(), { title: "Call the album printer", dueDate: "2027-01-05", status: "open" }, { title: "Call the album printer", dueDate: "2027-01-05", status: "open" }],
    ];
    for (const [sheet, fields, expected] of cases) {
      const plan = proposal(await planCreate(sheet, fields));
      expect(readBack(sheet, plan), sheet.mapping.entity).toMatchObject(expected);
    }
  });

  it("keeps the written forms: 'Rs. 20000/-' money, ISO dates, 4:00 PM times", async () => {
    const milestone = proposal(await planCreate(await milestones(), { clientName: "Divya M", name: "Balance", amount: 75000, dueDate: "2027-02-01" }));
    expect(milestone.cells.map((cell) => cell.value)).toEqual(["'Divya M", "'Balance", "'Rs. 75000/-", "'2027-02-01"]);
    const event = proposal(await planCreate(await events(), { clientName: "Divya M", date: "2027-02-01", start: "09:05" }));
    expect(event.cells.find((cell) => cell.header === "Time")?.value).toBe("'9:05 AM");
  });

  it("refuses a missing required field, an unknown field and a bad amount", async () => {
    const sheet = await payments();
    expect(await planCreate(sheet, { amount: 5000 })).toMatchObject({ kind: "missing_fields", fields: ["clientName"] });
    expect(await planCreate(sheet, { clientName: "A", amount: 5000, colour: "red" })).toMatchObject({ kind: "unknown_field", field: "colour" });
    expect(await planCreate(sheet, { clientName: "A", amount: 5000, colour: "red" })).toHaveProperty("message", expect.stringContaining("clientName, bookingRef, amount"));
    expect(await planCreate(sheet, { clientName: "A", amount: 0 })).toMatchObject({ kind: "invalid_value", field: "amount" });
    expect(await planCreate(sheet, { clientName: "A", amount: "12.345" })).toMatchObject({ kind: "invalid_value", field: "amount" });
    expect(await planCreate(sheet, { clientName: "A", amount: 100, date: "2026-02-31" })).toMatchObject({ kind: "invalid_value", field: "date" });
  });

  it("refuses a field the sheet has no column for", async () => {
    expect(await planCreate(await payments(), { clientName: "A", amount: 100, reference: "UTR1" })).toMatchObject({ kind: "unmapped_field", field: "reference" });
  });

  it("returns needs_remap when the headers changed since setup", async () => {
    const sheet = await payments();
    const renamed = sheet.rows.map((cells, index) => (index === 2 ? ["Client", ...PAYMENT_HEADERS.slice(1)] : cells));
    expect(await planCreate({ ...sheet, rows: renamed, formulas: renamed }, { clientName: "A", amount: 100 })).toMatchObject({ kind: "needs_remap", missingHeaders: ["Client Name"] });
  });
});

describe("planUpdate", () => {
  it("moves a project stage in the owner's word, naming the record and the before value", async () => {
    const sheet = await projects();
    const plan = proposal(await planUpdate(sheet, { who: "Meera" }, { approval: "done", promisedDate: "2027-01-25" }));
    expect(plan.row).toBe(3);
    expect(plan.cells).toEqual([
      { header: "Client Approval Status", column: "F", before: "In Review", after: "Done", value: "'Done" },
      { header: "Delivery Date", column: "G", before: "20/01/2027", after: "25/01/2027", value: "'25/01/2027" },
    ]);
    expect(plan.summary).toContain("Change the job for Meera Krishnan");
    expect(readBack(sheet, plan)).toMatchObject({ approval: "done", promisedDate: "2027-01-25" });
  });

  it("edits a client's phone found by phone number in another written form", async () => {
    const sheet = await clients();
    const plan = proposal(await planUpdate(sheet, { who: "+91 98765 01234" }, { phone: "9000011111" }));
    expect(plan.row).toBe(4);
    expect(readBack(sheet, plan)).toMatchObject({ name: "Meera Iyer", phone: "+919000011111" });
  });

  it("finds a booking by its booking ref", async () => {
    const plan = proposal(await planUpdate(await bookings(), { who: "bk-1003" }, { status: "confirmed" }));
    expect(plan.row).toBe(3);
    expect(plan.cells[0]).toMatchObject({ before: "Pending", after: "Confirmed" });
  });

  it("returns the matches when a name fits several records, and never picks", async () => {
    const plan = await planUpdate(await bookings(), { who: "Priya" }, { venue: "Hall" });
    expect(plan).toMatchObject({ kind: "ambiguous" });
    expect(plan.kind === "ambiguous" && plan.matches.map((match) => match.row)).toEqual([3, 4, 5]);
  });

  it("narrows several records of one client by date", async () => {
    const plan = proposal(await planUpdate(await bookings(), { who: "Priya Sharma", date: "2027-01-14" }, { venue: "Hall" }));
    expect(plan.row).toBe(5);
  });

  it("says not found for nobody", async () => {
    expect(await planUpdate(await bookings(), { who: "Zoya" }, { venue: "Hall" })).toMatchObject({ kind: "not_found", query: "Zoya" });
  });

  it("refuses to overwrite a formula cell", async () => {
    expect(await planUpdate(await bookings(), { who: "BK-1002" }, { balanceDue: 1000 })).toMatchObject({ kind: "formula_cell", header: "Balance" });
  });

  it("says nothing changes when the record already holds the value", async () => {
    expect(await planUpdate(await bookings(), { who: "BK-1002" }, { status: "confirmed" })).toMatchObject({ kind: "no_change" });
  });

  it("gives two identical new payments two ids, so a second real entry is never taken for a double tap", async () => {
    const fields = { clientName: "Sana Khan", amount: 5000, method: "Cash" };
    const one = proposal(await planCreate(await payments(), fields));
    const two = proposal(await planCreate(await payments(), fields));
    expect(one.cells).toEqual(two.cells);
    expect(one.id).not.toBe(two.id);
  });

  it("allows a balance of zero but never a negative one", async () => {
    const plan = await planUpdate(await sheetOf("Booking", BOOKING_ROWS, BOOKING_COLUMNS), { who: "BK-1003" }, { amountPaid: 0 });
    expect(proposal(plan).cells[0]).toMatchObject({ header: "Advance", after: "₹0", value: 0 });
    expect(await planUpdate(await bookings(), { who: "BK-1003" }, { amountPaid: -10 })).toMatchObject({ kind: "invalid_value", field: "amountPaid" });
  });

  it("never edits the one record of a client when the owner named a date it is not on", async () => {
    const plan = await planUpdate(await bookings(), { who: "Meera", date: "2027-02-01" }, { venue: "Hall" });
    expect(plan).toMatchObject({ kind: "ambiguous", matches: [{ row: 2 }] });
    expect(plan.kind === "ambiguous" && plan.message).toContain("No booking for 'Meera' on 01/02/2027");
  });

  it("names a row it cannot read instead of saying the record does not exist", async () => {
    const rows = [...BOOKING_ROWS, ["BK-1009", "Lakshmi Narayan", "Wedding", 46410, null, "Hall", "lots", null, null, "Confirmed"]];
    const sheet = await sheetOf("Booking", rows, BOOKING_COLUMNS);
    expect(await planUpdate(sheet, { who: "Lakshmi" }, { venue: "Hall 2" })).toMatchObject({ kind: "unreadable_row", row: 6 });
  });
});

describe("planCancel", () => {
  it("marks a booking cancelled in its own status column", async () => {
    const sheet = await bookings();
    const plan = proposal(await planCancel(sheet, { who: "Meera Krishnan" }));
    expect(plan.action).toBe("cancel");
    expect(plan.cells).toEqual([{ header: "Booking Status", column: "J", before: "Confirmed", after: "Cancelled", value: "'Cancelled" }]);
    expect(readBack(sheet, plan)).toMatchObject({ status: "cancelled" });
  });

  it("marks an enquiry lost", async () => {
    const sheet = await enquiries();
    const plan = proposal(await planCancel(sheet, { who: "Ananya" }));
    expect(plan.cells[0]).toMatchObject({ header: "Lead Status", after: "Lost" });
    expect(readBack(sheet, plan)).toMatchObject({ status: "lost" });
  });

  it("refuses to cancel every other kind, giving the row to open", async () => {
    const cases: [ChangeSheet, string, number][] = [
      [await clients(), "Meera", 4], [await payments(), "Meera", 0], [await projects(), "Kavya", 2], [await events(), "Meera", 2],
      [await crew(), "Meera", 2], [await milestones(), "Meera", 2], [await tasks(), "Send album", 2],
    ];
    for (const [sheet, who, row] of cases) {
      const plan = await planCancel(sheet, { who });
      if (row === 0) {
        expect(plan.kind, sheet.mapping.entity).toBe("ambiguous");
        continue;
      }
      expect(plan, sheet.mapping.entity).toMatchObject({ kind: "cannot_cancel", spreadsheet: sheet.mapping.spreadsheetId, tab: "Sheet1", row });
    }
  });
});

const OTHER_ROWS: Rows = [
  ["Item", "Qty", "Supplier", "Total"],
  ["SD cards 128GB", 4, "Ritchie Street", 6000],
  ["Album covers", 10, "Sivakasi Press", 12000],
];
const OTHER_FORMULAS: Rows = OTHER_ROWS.map((row, index) => (index === 0 ? row : [...row.slice(0, 3), `=B${index + 1}*1500`]));
const otherSheet = (dateFormat: DateFormat = "DD/MM/YYYY"): ChangeRowSheet => ({
  tab: { spreadsheetId: "s-other", tab: "Purchases", headerRow: 1, dateFormat }, name: "Purchases", rows: OTHER_ROWS, formulas: OTHER_FORMULAS,
});

describe("read-as-written tabs", () => {
  it("writes amounts and dates as the column holds them, so the owner's totals still count them", async () => {
    const rows: Rows = [["Expense", "Amount", "Date"], ["Fuel", 1200, 46372], ["Lunch", 800, 46373]];
    const sheet: ChangeRowSheet = { tab: { spreadsheetId: "s-x", tab: "Expenses", headerRow: 1, dateFormat: "DD/MM/YYYY" }, name: "Expenses", rows, formulas: rows };
    const plan = proposal(await planCreateRow(sheet, { Expense: "Parking", Amount: "₹4,500", Date: "2026-12-16" }));
    expect(plan.cells.map((cell) => [cell.after, cell.value])).toEqual([["Parking", "'Parking"], ["₹4,500", 4500], ["16/12/2026", 46372]]);
    expect(await planCreateRow(sheet, { Amount: "a lot" })).toMatchObject({ kind: "invalid_value", field: "Amount" });
  });

  it("shows a date cell's before value as a date and knows when nothing changes", async () => {
    const rows: Rows = [["Expense", "Date"], ["Fuel", 46372], ["Lunch", 46373]];
    const sheet: ChangeRowSheet = { tab: { spreadsheetId: "s-x", tab: "Expenses", headerRow: 1, dateFormat: "DD/MM/YYYY" }, name: "Expenses", rows, formulas: rows };
    expect(proposal(await planUpdateRow(sheet, { header: "Expense", value: "Fuel" }, { Date: "2026-12-20" })).cells[0]).toMatchObject({ before: "16/12/2026", after: "20/12/2026" });
    expect(await planUpdateRow(sheet, { header: "Expense", value: "Fuel" }, { Date: "16/12/2026" })).toMatchObject({ kind: "no_change" });
  });

  it("adds a row by header name, as text, leaving the formula column and warning", async () => {
    const plan = proposal(await planCreateRow(otherSheet(), { item: "Batteries", Qty: "6", Supplier: "-Local" }));
    expect(plan.cells).toEqual([
      { header: "Item", column: "A", before: null, after: "Batteries", value: "'Batteries" },
      { header: "Qty", column: "B", before: null, after: "6", value: 6 },
      { header: "Supplier", column: "C", before: null, after: "-Local", value: "'-Local" },
    ]);
    expect(plan.warnings[0]).toContain("Total is a formula column");
  });

  it("updates the matching row and refuses its formula cell", async () => {
    const plan = proposal(await planUpdateRow(otherSheet(), { header: "Item", value: "album" }, { Supplier: "Chennai Press" }));
    expect(plan).toMatchObject({ row: 3, cells: [{ header: "Supplier", before: "Sivakasi Press", after: "Chennai Press" }] });
    expect(await planUpdateRow(otherSheet(), { header: "Item", value: "album" }, { Total: "100" })).toMatchObject({ kind: "formula_cell", header: "Total" });
  });

  it("refuses an unknown column with the tab's columns, and cancel with the row", async () => {
    expect(await planCreateRow(otherSheet(), { Colour: "red" })).toMatchObject({ kind: "unknown_column", headers: ["Item", "Qty", "Supplier", "Total"] });
    expect(await planCancelRow(otherSheet(), { header: "Item", value: "SD cards 128GB" })).toMatchObject({ kind: "cannot_cancel", row: 2 });
  });
});

// A seeded generator so the property run is the same every time
function randomTexts(count: number): string[] {
  let seed = 7;
  const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31;
  const alphabet = "=+-@ab1 9.,/:()₹'\"!SUM";
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(next() * 12) }, () => alphabet[Math.floor(next() * alphabet.length)]).join("").trim()).filter((text) => text !== "");
}

describe("no formula ever reaches the sheet", () => {
  it("marks every formula-looking text as text, across text fields and read-as-written tabs", async () => {
    const tasks_ = await tasks();
    for (const text of randomTexts(300)) {
      for (const plan of [await planCreate(tasks_, { title: text, clientName: text }), await planCreateRow(otherSheet(), { Item: text, Supplier: text })]) {
        if (plan.kind !== "proposal") continue;
        for (const cell of plan.cells) {
          expect(typeof cell.value === "number" || cell.value.startsWith("'"), `${cell.header}: ${String(cell.value)}`).toBe(true);
          expect(cell.header).not.toBe("Total");
        }
      }
    }
  });

  it("writes a formula-looking status word from the column as text", async () => {
    const rows: Rows = [["Task", "Status"], ["A", "-done-"], ["B", "-done-"]];
    const sheet = await sheetOf("Task", rows, { title: "Task", status: "Status" }, { statusWords: { status: { done: "done" } } });
    const plan = proposal(await planCreate(sheet, { title: "C", status: "done" }));
    expect(plan.cells[1]?.value).toBe("'-done-");
  });
});
