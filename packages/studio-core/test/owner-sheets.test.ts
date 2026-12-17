import { describe, expect, it } from "vitest";
import { mappingProfileSchema, type TabMapping } from "../src/mapping-profile";
import { normaliseTab } from "../src/normalise";
import { parseStatus } from "../src/statuses";
import { viewRecords, type BookingRecord, type PaymentRecord, type ProjectRecord } from "../src/rules/records";
import { calculateBalances } from "../src/rules/payments";
import { listScheduledEvents, listUpcomingEvents } from "../src/rules/schedule";
import { buildDailyBriefing } from "../src/tools/briefing";
import { addNormalisedTab, createStudioData } from "../src/tools/data";
import { findTool, runTool } from "../src/tools/registry";
import { addUnmappedCrewColumns } from "../src/headers";

// Rows shaped like a real studio's registers (S1, 2026-12-16): its own column names and its own status words
const HASH = "0".repeat(64);
const BOOKING_HEADERS = ["Booking ID", "Customer Name", "Event Type", "Event Date", "Start Time", "End Time", "Venue", "Total Amount", "Booking Status"];
const bookingsTab: TabMapping = {
  spreadsheetId: "s-bookings", spreadsheetTitle: "Booking Register", tab: "Sheet1", entity: "Booking", headerRow: 1,
  columns: { bookingRef: "Booking ID", clientName: "Customer Name", eventType: "Event Type", eventDate: "Event Date", start: "Start Time", end: "End Time", venue: "Venue", packageValue: "Total Amount", status: "Booking Status" },
  dateFormat: "DD/MM/YYYY", currency: "INR", structureHash: HASH,
  statusWords: { status: { pending: "tentative" } },
};
const bookingRows = [
  BOOKING_HEADERS,
  ["BK-1002", "Meera Krishnan", "Corporate", 46384, 0.3541666666666667, 0.7291666666666666, "ITC Grand Chola, Chennai", 85000, "Confirmed"],
  ["BK-1003", "Priya Deshmukh", "Birthday", 46392, 0.75, 0.9583333333333334, "The Leela Palace, Mumbai", 45000, "Pending"],
];
const jobsTab: TabMapping = {
  spreadsheetId: "s-jobs", spreadsheetTitle: "Shoot & Job Tracking", tab: "Sheet1", entity: "Project", headerRow: 1,
  columns: { bookingRef: "Booking ID", clientName: "Customer Name", shootDate: "Shoot Date", approval: "Client Approval Status" },
  dateFormat: "DD/MM/YYYY", currency: "INR", structureHash: HASH,
  statusWords: { approval: { "in review": "waiting_approval", "changes requested": "in_progress" } },
};
const jobRows = [
  ["Job ID", "Booking ID", "Customer Name", "Shoot Date", "Client Approval Status"],
  ["JOB-1004", "BK-2026-058", "Kavya & Dev Patel", 46370, "Changes Requested"],
  ["JOB-1005", "BK-2026-063", "TechNova Corp Event", 46374, "Pending"],
  ["JOB-1006", "BK-1002", "Meera Krishnan", 46384, "In Review"],
];

const BOOKING_FIELDS = ["bookingRef", "clientName", "packageValue", "amountPaid", "balanceDue", "status", "eventType", "eventDate", "start", "end", "venue"] as const;
const PROJECT_FIELDS = ["clientName", "bookingRef", "shootDate", "backup", "selection", "editing", "albumDesign", "approval", "printing", "delivery", "approvalSentDate", "promisedDate", "deliveredDate"] as const;
const bookings = () => viewRecords<BookingRecord>(normaliseTab(bookingRows, bookingsTab).records, [...BOOKING_FIELDS]);
const jobs = () => viewRecords<ProjectRecord>(normaliseTab(jobRows, jobsTab).records, [...PROJECT_FIELDS]);
const schedule = () => ({ bookings: bookings(), events: [], crew: [], projects: jobs() });

describe("the owner's own status words", () => {
  it("reads every row once the owner has said what each word means", () => {
    expect(normaliseTab(bookingRows, bookingsTab).rejected).toEqual([]);
    expect(bookings().map((row) => row.status)).toEqual(["confirmed", "tentative"]);
    expect(jobs().map((row) => row.approval)).toEqual(["in_progress", "not_started", "waiting_approval"]);
  });

  it("keeps a booking whose status word nobody has explained, with no status, so its shoot still shows", () => {
    const { rejected, records, cleared } = normaliseTab(bookingRows, { ...bookingsTab, statusWords: {} });
    expect(rejected).toEqual([]);
    expect(records.find((record) => record.row === 3)?.values.status).toBeNull();
    expect(cleared).toEqual([{ row: 3, field: "status", reason: "'Pending' is not a known booking status" }]);
  });

  it("refuses a saved meaning that is not a status of that field", () => {
    const profile = { version: 1, timezone: "Asia/Kolkata", sheets: [{ ...bookingsTab, statusWords: { status: { pending: "received" } } }] };
    expect(mappingProfileSchema.safeParse(profile).success).toBe(false);
  });

  it("refuses words for a field that is not a status", () => {
    const profile = { version: 1, timezone: "Asia/Kolkata", sheets: [{ ...bookingsTab, statusWords: { venue: { hall: "confirmed" } } }] };
    expect(mappingProfileSchema.safeParse(profile).success).toBe(false);
  });
});

describe("shoots from a booking register and a job tracker", () => {
  it("a booking row carries its own start, end and venue", () => {
    const meera = listScheduledEvents(schedule()).find((event) => event.clientName === "Meera Krishnan");
    expect(meera).toMatchObject({ date: "2026-12-28", start: "08:30", end: "17:30", venue: "ITC Grand Chola, Chennai", bookingStatus: "confirmed" });
  });

  it("a job's shoot date schedules a shoot that no booking row lists", () => {
    expect(listUpcomingEvents(schedule(), "2026-12-16", "2026-12-22").map((event) => `${event.clientName} ${event.date}`)).toEqual(["TechNova Corp Event 2026-12-18"]);
  });

  it("does not list a shoot twice when the booking and the job both have it", () => {
    expect(listScheduledEvents(schedule()).filter((event) => event.clientName === "Meera Krishnan")).toHaveLength(1);
  });

  it("leaves a tentative booking out of upcoming shoots", () => {
    const upcoming = listUpcomingEvents(schedule(), "2026-12-16", "2027-01-31").map((event) => event.clientName);
    expect(upcoming).toEqual(["TechNova Corp Event", "Meera Krishnan"]);
  });
});

describe("balances from the owner's own booking columns", () => {
  const money = (overrides: Partial<BookingRecord>): BookingRecord => ({
    bookingRef: "BK-1", clientName: "Client", packageValue: 15_000_000, amountPaid: null, balanceDue: null, status: "confirmed",
    eventType: null, eventDate: null, start: null, end: null, venue: null, ...overrides,
  });
  const payment = (bookingRef: string, amount: number): PaymentRecord => ({ clientName: "Client", bookingRef, amount, date: "2026-12-01", status: "received" });
  const balanceOf = (bookings: BookingRecord[], payments: PaymentRecord[] = []) => {
    const result = calculateBalances({ bookings, payments, milestones: [] }, "2026-12-16");
    if (result.kind !== "ok") throw new Error(`expected balances, got ${result.kind}`);
    return result;
  };

  it("a balance column is the balance, so a fully paid completed booking owes nothing", () => {
    expect(balanceOf([money({ packageValue: 7_500_000, amountPaid: 7_500_000, balanceDue: 0, status: "completed" })]).bookings[0]).toMatchObject({ balance: 0, received: 7_500_000 });
  });

  it("uses the booking row's figures with no payments sheet at all", () => {
    expect(balanceOf([money({ amountPaid: 6_000_000, balanceDue: 9_000_000 })]).totalOutstanding).toBe(9_000_000);
  });

  it("a paid-so-far column alone gives the balance from the package value", () => {
    expect(balanceOf([money({ amountPaid: 6_000_000 })]).bookings[0]?.balance).toBe(9_000_000);
  });

  it("prefers the booking row and says so when the payments sheet disagrees", () => {
    const result = balanceOf([money({ amountPaid: 6_000_000, balanceDue: 9_000_000 })], [payment("BK-1", 125_000)]);
    expect(result.bookings[0]?.balance).toBe(9_000_000);
    expect(result.warnings).toContain("1 booking(s) show a different paid amount on the booking row than in the payments sheet; the booking row was used");
  });

  it("without owner figures, still sums the payments sheet", () => {
    expect(balanceOf([money({})], [payment("BK-1", 5_000_000)]).bookings[0]?.balance).toBe(10_000_000);
  });
});

describe("review findings (S1)", () => {
  const row = (overrides: Partial<BookingRecord>): BookingRecord => ({
    bookingRef: null, clientName: "Client", packageValue: null, amountPaid: null, balanceDue: null, status: "confirmed",
    eventType: null, eventDate: null, start: null, end: null, venue: null, ...overrides,
  });
  const job = (overrides: Partial<ProjectRecord>): ProjectRecord => ({
    clientName: "Client", bookingRef: null, shootDate: null, backup: null, selection: null, editing: null, albumDesign: null, approval: null,
    printing: null, delivery: null, approvalSentDate: null, promisedDate: null, deliveredDate: null, ...overrides,
  });

  it("a balance column alone is the balance, even with no package or paid figure", () => {
    const result = calculateBalances({ bookings: [row({ balanceDue: 2_000_000 })], payments: [], milestones: [] }, "2026-12-16");
    expect(result.kind === "ok" && result.bookings[0]?.balance).toBe(2_000_000);
  });

  it("with no payments sheet, a booking with no figures has an unknown balance, never its whole package", () => {
    const result = calculateBalances({ bookings: [row({ clientName: "A", amountPaid: 1_000_000, packageValue: 5_000_000 }), row({ clientName: "B", packageValue: 4_000_000 })], payments: [], milestones: [] }, "2026-12-16");
    if (result.kind !== "ok") throw new Error("expected balances");
    expect(result.bookings.map((booking) => booking.balance)).toEqual([4_000_000, null]);
    expect(result.totalOutstanding).toBe(4_000_000);
    expect(result.warnings).toContain("1 booking(s) have no paid or balance figure and no payments sheet, so their balance is unknown");
  });

  it("a job linked to a booking by ref is the same shoot even when the name is spelled differently", () => {
    const bookingsOnly = [row({ bookingRef: "BK-1002", clientName: "Meera Krishnan", eventDate: "2026-12-28" })];
    const events = listScheduledEvents({ bookings: bookingsOnly, events: [], crew: [], projects: [job({ bookingRef: "BK-1002", clientName: "Meera K", shootDate: "2026-12-28" })] });
    expect(events).toHaveLength(1);
  });

  it("a job linked to a booking that already has its own date adds no second shoot", () => {
    const bookingsOnly = [row({ bookingRef: "BK-1002", clientName: "Meera Krishnan", eventDate: "2026-12-28" })];
    const events = listScheduledEvents({ bookings: bookingsOnly, events: [], crew: [], projects: [job({ bookingRef: "BK-1002", clientName: "Meera K", shootDate: "2026-12-20" })] });
    expect(events.map((event) => event.date)).toEqual(["2026-12-28"]);
  });

  it("two job rows for one shoot (photo and video) give one shoot", () => {
    const jobs = [job({ clientName: "TechNova", shootDate: "2026-12-18" }), job({ clientName: "TechNova", shootDate: "2026-12-18" })];
    expect(listScheduledEvents({ bookings: [], events: [], crew: [], projects: jobs })).toHaveLength(1);
  });
});

// The owner adds rows by typing into Google Sheets: dates and amounts arrive as text, statuses in their own words
describe("rows the owner types in later", () => {
  const typedRows = [
    ...bookingRows,
    // Copied from a finished booking, so it still says Completed
    ["BK-1006", "Nikhil Reddy", "Wedding", "2026-12-17", "09:00 AM", "09:30 PM", "Falaknuma Palace, Hyderabad", "₹75,000", "Completed"],
    ["BK-1007", "Anil Kumar", "Reception", "18/12/2026", "6 pm", "", "Hyatt", "60000", "Advance paid"],
    ["BK-1008", "Divya Rao", "Engagement", "12/20/2026", "", "", "", "₹40,000", "Confirmed"],
  ];

  it("reads a status phrase that holds one known word, and leaves a payment phrase unread", () => {
    expect(parseStatus("Cancelled by client", "booking")).toEqual({ ok: true, value: "cancelled" });
    expect(parseStatus("Booking confirmed", "booking")).toEqual({ ok: true, value: "confirmed" });
    expect(parseStatus("Confirmed then cancelled", "booking").ok).toBe(false);
    expect(parseStatus("Received via UPI", "payment").ok).toBe(false);
  });

  it("reads every typed row, whatever its date style or status word", () => {
    const { rejected, records } = normaliseTab(typedRows, bookingsTab);
    expect(rejected).toEqual([]);
    expect(records.map((record) => record.values.eventDate)).toEqual(["2026-12-28", "2027-01-05", "2026-12-17", "2026-12-18", "2026-12-20"]);
  });

  it("puts the typed bookings for tomorrow and the day after into the briefing's upcoming shoots", () => {
    const data = createStudioData();
    data.bookings.push(...viewRecords<BookingRecord>(normaliseTab(typedRows, bookingsTab).records, [...BOOKING_FIELDS]));
    const { result } = buildDailyBriefing(data, "2026-12-16");
    expect(result.upcomingShoots?.map((shoot) => `${shoot.date} ${shoot.clientName}`)).toEqual(["2026-12-17 Nikhil Reddy", "2026-12-18 Anil Kumar"]);
  });
});

// The owner's Booking Register names the photographer and videographer on each booking and keeps no crew sheet (2026-12-16)
describe("crew named on the booking register", () => {
  const headers = ["Booking ID", "Booking Date", "Customer ID", "Customer Name", "Package Name", "Event Type", "Event Date", "Start Time", "End Time", "Venue", "Photographer", "Videographer"];
  const rows = [
    headers,
    ["BK-1006", "2026-12-17", "CUST-044", "Nikhil Reddy", "Royal Wedding Gold", "Wedding", "2026-12-17", "09:00 AM", "09:30 PM", "Falaknuma Palace, Hyderabad", "Siddharth Rao", "Karthik Nair"],
    ["BK-1007", "2026-12-16", "CUST-043", "Priya Deshmukh", "Royal Wedding Gold", "Engagement", "2026-12-16", "05:30 PM", "09:30 PM", "ITC Grand Chola, Chennai", "Siddharth Rao", "Karthik Nair"],
  ];
  // Saved before bookings had crew fields: the photographer and videographer columns are not in it
  const savedTab: TabMapping = {
    spreadsheetId: "s-register", spreadsheetTitle: "Booking Register", tab: "Sheet1", entity: "Booking", headerRow: 1,
    columns: { bookingRef: "Booking ID", clientName: "Customer Name", eventType: "Event Type", eventDate: "Event Date", start: "Start Time", end: "End Time", venue: "Venue" },
    dateFormat: "YYYY-MM-DD", currency: "INR", structureHash: HASH,
  };
  const studioFrom = (tab: TabMapping) => {
    const data = createStudioData();
    addNormalisedTab(data, tab, "Booking Register", normaliseTab(rows, tab));
    return data;
  };
  const run = (name: string, data: ReturnType<typeof createStudioData>) => {
    const tool = findTool(name);
    if (!tool) throw new Error(`no tool ${name}`);
    return runTool(tool, data, tool.input.parse({}), { today: "2026-12-16" });
  };

  it("finds the photographer and videographer columns a saved mapping does not list", () => {
    expect(addUnmappedCrewColumns(savedTab, headers).columns).toMatchObject({ photographer: "Photographer", videographer: "Videographer" });
  });

  it("answers who shoots today from the booking row, with no crew sheet", () => {
    const data = studioFrom(addUnmappedCrewColumns(savedTab, headers));
    expect(run("getTodaySchedule", data).result).toMatchObject({
      events: [{ clientName: "Priya Deshmukh", crew: [{ crewName: "Siddharth Rao", role: "photographer" }, { crewName: "Karthik Nair", role: "videographer" }] }],
    });
    expect(run("getCrewSchedule", data).result).toMatchObject({ kind: "ok", assignments: expect.arrayContaining([expect.objectContaining({ eventDate: "2026-12-17", crewName: "Karthik Nair" })]) });
  });

  it("does not flag a staffed booking as a shoot with no crew", () => {
    const { result } = run("getClashes", studioFrom(addUnmappedCrewColumns(savedTab, headers)));
    expect(result).toMatchObject({ clashes: [] });
  });
});
