import { describe, expect, it } from "vitest";
import type { BookingRecord, CrewRecord, EventRecord, MilestoneRecord, PaymentRecord, ProjectRecord } from "../src/rules/records";
import { createStudioData, type StudioData } from "../src/tools/data";
import { findTool, MCP_TOOLS, runTool, TOOLS } from "../src/tools/registry";

const TODAY = "2026-03-01";

function booking(overrides: Partial<BookingRecord>): BookingRecord {
  return { bookingRef: null, clientName: "Client", packageValue: null, amountPaid: null, balanceDue: null, status: "confirmed", eventType: null, eventDate: null, start: null, end: null, venue: null, ...overrides };
}
function event(overrides: Partial<EventRecord>): EventRecord {
  return { bookingRef: null, clientName: "Client", type: null, date: TODAY, start: null, end: null, venue: null, ...overrides };
}
function payment(overrides: Partial<PaymentRecord>): PaymentRecord {
  return { clientName: "Client", bookingRef: null, amount: 0, date: "2026-02-10", status: "received", ...overrides };
}
function milestone(overrides: Partial<MilestoneRecord>): MilestoneRecord {
  return { clientName: "Client", bookingRef: null, name: "Advance", amount: 0, dueDate: null, ...overrides };
}
function project(overrides: Partial<ProjectRecord>): ProjectRecord {
  return {
    clientName: "Client", bookingRef: null, shootDate: null, backup: null, selection: null, editing: null, albumDesign: null, approval: null,
    printing: null, delivery: null, approvalSentDate: null, promisedDate: null, deliveredDate: null, ...overrides,
  };
}
function crew(overrides: Partial<CrewRecord>): CrewRecord {
  return { eventDate: TODAY, clientName: "Client", crewName: "Ravi", role: "photo", callTime: null, ...overrides };
}

function studio(): StudioData {
  const data = createStudioData();
  data.clients.push(
    { name: "Priya Sharma", phone: "+919876543210", email: null, externalRef: "C-1" },
    { name: "Priya Sharma", phone: "+919123456789", email: null, externalRef: "C-2" },
    { name: "Meera Iyer", phone: "+919876501234", email: "meera@example.com", externalRef: "C-3" },
  );
  data.bookings.push(
    booking({ bookingRef: "BK-1", clientName: "Meera Iyer", packageValue: 1_00_000_00, eventDate: TODAY }),
    booking({ bookingRef: "BK-2", clientName: "Rahul Verma", packageValue: 2_00_000_00, eventDate: "2026-03-05" }),
    booking({ bookingRef: "BK-3", clientName: "Sana Khan", packageValue: null, eventDate: "2026-03-05", status: "tentative" }),
  );
  data.events.push(event({ bookingRef: "BK-1", clientName: "Meera Iyer", date: TODAY, start: "10:00", venue: "Taj" }));
  data.crew.push(crew({ clientName: "Meera Iyer", crewName: "Ravi" }), crew({ eventDate: "2026-03-05", clientName: "Rahul Verma", crewName: "Ravi" }));
  data.payments.push(
    payment({ bookingRef: "BK-1", clientName: "Meera Iyer", amount: 40_000_00 }),
    payment({ bookingRef: "BK-2", clientName: "Rahul Verma", amount: 50_000_00, date: "2026-03-01" }),
    payment({ bookingRef: "BK-2", clientName: "Rahul Verma", amount: 10_000_00, date: "2026-03-01", status: "refunded" }),
  );
  data.milestones.push(
    milestone({ bookingRef: "BK-1", clientName: "Meera Iyer", name: "Advance", amount: 50_000_00, dueDate: "2026-02-01" }),
    milestone({ bookingRef: "BK-1", clientName: "Meera Iyer", name: "Delivery", amount: 50_000_00, dueDate: "2026-03-20" }),
  );
  data.projects.push(
    project({ bookingRef: "BK-1", clientName: "Meera Iyer", backup: "done", editing: "in_progress", promisedDate: "2026-03-04" }),
  );
  data.enquiries.push(
    { name: "Kavya", phone: null, askedDate: "2026-02-20", eventDate: "2026-05-01", status: "quoted", quoteAmount: 90_000_00, followUpDate: "2026-02-28" },
    { name: "Anil", phone: null, askedDate: "2026-02-25", eventDate: "2026-05-01", status: "new", quoteAmount: null, followUpDate: null },
  );
  return data;
}

function run(name: string, input: unknown = {}, data = studio()) {
  const tool = findTool(name);
  if (!tool) throw new Error(`no tool ${name}`);
  return runTool(tool, data, tool.input.parse(input), { today: TODAY });
}

describe("tool registry", () => {
  it("lists all 23 read-only tools with unique names", () => {
    expect(new Set(TOOLS.map((tool) => tool.name)).size).toBe(23);
    expect(TOOLS).toHaveLength(23);
  });

  it("keeps the crew WhatsApp message off MCP", () => {
    expect(MCP_TOOLS.map((tool) => tool.name)).not.toContain("draftCrewMessage");
    expect(MCP_TOOLS).toHaveLength(21);
  });

  it("rejects unknown input fields so an AI cannot smuggle a studio id", () => {
    expect(findTool("getPendingPayments")?.input.safeParse({ studioId: "other" }).success).toBe(false);
  });

  it("rejects an impossible calendar date", () => {
    expect(findTool("checkAvailability")?.input.safeParse({ date: "2026-02-31" }).success).toBe(false);
  });
});

describe("searchClient", () => {
  it("returns both clients when two share a name, never one of them", () => {
    const { result } = run("searchClient", { query: "priya sharma" });
    expect(result).toMatchObject({ kind: "ambiguous", matches: [{ externalRef: "C-1" }, { externalRef: "C-2" }] });
  });

  it("resolves the ambiguity by phone in any written form", () => {
    expect(run("searchClient", { query: "091234 56789" }).result).toMatchObject({ kind: "found", client: { externalRef: "C-2" } });
  });

  it("finds a client who exists only as a booking name", () => {
    expect(run("searchClient", { query: "rahul" }).result).toMatchObject({ kind: "found", client: { name: "Rahul Verma", source: "bookings" } });
  });

  it("says not found instead of guessing", () => {
    expect(run("searchClient", { query: "Zoya" }).result).toEqual({ kind: "not_found", query: "Zoya" });
  });
});

describe("money tools", () => {
  it("lists pending balances largest first and keeps unpriced bookings apart as unknown", () => {
    const { result, warnings } = run("getPendingPayments");
    expect(result).toMatchObject({
      totalOutstanding: 60_000_00 + 1_60_000_00,
      bookings: [{ bookingRef: "BK-2", balance: 1_60_000_00 }, { bookingRef: "BK-1", balance: 60_000_00 }],
      unknownBalance: [{ bookingRef: "BK-3" }],
    });
    expect(warnings.join(" ")).toMatch(/no package value/);
  });

  it("reports the overdue advance only", () => {
    expect(run("getOverduePayments").result).toMatchObject({ totalOverdue: 10_00_000, bookings: [{ bookingRef: "BK-1", overdue: 10_00_000 }] });
  });

  it("lists milestones due in the window", () => {
    expect(run("getMilestonesDue", { days: 30 }).result).toMatchObject({ totalDue: 50_000_00, milestones: [{ name: "Delivery" }] });
  });

  it("keeps refunds apart from received in monthly collections", () => {
    expect(run("getMonthlyCollections", { month: "2026-03" }).result).toMatchObject({ received: 50_000_00, refunded: 10_000_00, net: 40_000_00 });
  });

  it("returns no records rather than zero when there are no payments", () => {
    const data = studio();
    data.payments.length = 0;
    expect(run("getPendingPayments", {}, data).result).toEqual({ kind: "no_records", reason: "no payment records" });
  });
});

describe("schedule tools", () => {
  it("shows today's shoot with its crew", () => {
    expect(run("getTodaySchedule").result).toMatchObject({ events: [{ clientName: "Meera Iyer", venue: "Taj", crew: [{ crewName: "Ravi" }] }] });
  });

  it("treats a tentative booking as holding the date", () => {
    expect(run("checkAvailability", { date: "2026-03-05" }).result).toMatchObject({ isFree: false });
    expect(run("checkAvailability", { date: "2026-03-06" }).result).toMatchObject({ isFree: true });
  });

  it("flags the double booking on the 5th", () => {
    const { result } = run("getClashes");
    expect(result).toMatchObject({ clashes: expect.arrayContaining([expect.objectContaining({ kind: "booking", date: "2026-03-05" })]) });
  });

  it("filters the crew schedule by name", () => {
    expect(run("getCrewSchedule", { crewName: "ravi" }).result).toMatchObject({ assignments: [{ eventDate: TODAY }, { eventDate: "2026-03-05" }] });
  });

  it("asks which booking when a name matches two", () => {
    const data = studio();
    data.bookings.push(booking({ bookingRef: "BK-9", clientName: "Meera Iyer" }));
    expect(run("getBookingDetails", { clientName: "Meera Iyer" }, data).result).toMatchObject({ kind: "ambiguous" });
  });

  it("returns booking details with balance, events and project", () => {
    expect(run("getBookingDetails", { bookingRef: "bk-1" }).result).toMatchObject({
      kind: "found",
      balance: { balance: 60_000_00 },
      events: [{ venue: "Taj" }],
      project: { editing: "in_progress" },
    });
  });
});

describe("review regressions", () => {
  it("counts a 1-day window as today only", () => {
    const data = studio();
    data.bookings.push(booking({ bookingRef: "BK-7", clientName: "Tomorrow Client", eventDate: "2026-03-02" }));
    expect(run("getUpcomingBookings", { days: 1 }, data).result).toMatchObject({ to: TODAY, events: [{ clientName: "Meera Iyer" }] });
  });

  it("keeps each ref-less booking's own balance when one client has two", () => {
    const data = createStudioData();
    data.bookings.push(
      booking({ clientName: "Priya", packageValue: 50_000_00, eventDate: "2026-04-01" }),
      booking({ clientName: "Priya", packageValue: 10_000_00, eventDate: "2026-03-10" }),
    );
    data.payments.push(payment({ clientName: "Other", amount: 1 }));
    const { result, warnings } = run("getClientDetails", { query: "Priya" }, data);
    expect(result).toMatchObject({ bookings: [{ balance: { packageValue: 50_000_00 }, events: null }, { balance: { packageValue: 10_000_00 }, events: null }] });
    expect(warnings.join(" ")).toMatch(/cannot be matched/);
  });
});

describe("pipeline, enquiries and summary", () => {
  it("puts the project at its current stage and flags the delivery at risk", () => {
    expect(run("getDeliveryPipeline").result).toMatchObject({ projects: [{ currentStage: "editing" }] });
    expect(run("getPendingDeliveries").result).toMatchObject({ deliveriesAtRisk: [{ bookingRef: "BK-1", isLate: false }] });
  });

  it("lists due follow-ups and enquiries without a quote", () => {
    expect(run("getQuoteFollowups").result).toMatchObject({ followUps: [{ name: "Kavya" }] });
    expect(run("getEnquiries", { eventDate: "2026-05-01" }).result).toMatchObject({ withoutQuote: [{ name: "Anil" }] });
  });
});

describe("structure changes", () => {
  it("stops a money answer when a payments tab needs remapping", () => {
    const data = studio();
    data.remap.push({ spreadsheetId: "s1", tab: "Payments", name: "Payments", entity: "Payment", missingHeaders: ["Amount Paid"], duplicateHeaders: [] });
    expect(run("getPendingPayments", {}, data).result).toMatchObject({ kind: "needs_remap", tabs: [{ tab: "Payments" }] });
    expect(run("getTodaySchedule", {}, data).result).toMatchObject({ kind: "ok" });
  });

  it("still runs the data-quality report and lists the tab to remap", () => {
    const data = studio();
    data.remap.push({ spreadsheetId: "s1", tab: "Payments", name: "Payments", entity: "Payment", missingHeaders: [], duplicateHeaders: ["Amount"] });
    expect(run("getDataQualityReport", {}, data).result).toMatchObject({ kind: "ok", needsRemap: [{ tab: "Payments" }] });
  });
});

describe("getDailyBriefing", () => {
  it("collects upcoming shoots, overdue money and deliveries at risk", () => {
    const { result, warnings } = run("getDailyBriefing");
    expect(result).toMatchObject({
      date: TODAY,
      upcomingShoots: [{ clientName: "Meera Iyer", venue: "Taj" }, { clientName: "Rahul Verma", date: "2026-03-05" }, { clientName: "Sana Khan", bookingStatus: "tentative" }],
      overdue: { totalOverdue: 10_000_00, bookings: [{ bookingRef: "BK-1", overdue: 10_000_00 }] },
      deliveriesAtRisk: [{ bookingRef: "BK-1" }],
    });
    expect(result).not.toHaveProperty("quoteFollowUps");
    expect(result).not.toHaveProperty("clashesNext7Days");
    expect(result).not.toHaveProperty("approvalWaits");
    expect(warnings).toEqual(expect.arrayContaining([expect.stringMatching(/no package value/)]));
  });

  it("lists a shoot by its date whatever the status says, leaving out only cancelled bookings", () => {
    const data = studio();
    data.bookings.push(
      booking({ bookingRef: "BK-7", clientName: "Copied Row", eventDate: "2026-03-02", status: "completed" }),
      booking({ bookingRef: "BK-8", clientName: "Called Off", eventDate: "2026-03-02", status: "cancelled" }),
    );
    const result = run("getDailyBriefing", {}, data).result as { upcomingShoots: { clientName: string; bookingStatus: string | null }[] };
    expect(result.upcomingShoots.map((shoot) => `${shoot.clientName} ${shoot.bookingStatus}`)).toEqual(["Meera Iyer confirmed", "Copied Row completed"]);
  });

  it("lists every shoot on the next two shoot dates however far ahead, and none after", () => {
    const data = studio();
    data.bookings.push(
      booking({ bookingRef: "BK-4", clientName: "Anita Rao", eventDate: "2026-03-05" }),
      booking({ bookingRef: "BK-5", clientName: "Later Client", eventDate: "2026-04-30" }),
    );
    const result = run("getDailyBriefing", {}, data).result as { upcomingShoots: { clientName: string; date: string }[] };
    expect(result.upcomingShoots.map((shoot) => `${shoot.date} ${shoot.clientName}`)).toEqual([
      "2026-03-01 Meera Iyer", "2026-03-05 Rahul Verma", "2026-03-05 Sana Khan", "2026-03-05 Anita Rao",
    ]);
  });

  it("skips past dates, so the next two dates can both be weeks away", () => {
    const data = studio();
    data.bookings.push(booking({ bookingRef: "BK-6", clientName: "Far Client", eventDate: "2026-05-10" }));
    const tool = findTool("getDailyBriefing");
    if (!tool) throw new Error("no tool getDailyBriefing");
    const result = runTool(tool, data, {}, { today: "2026-03-06" }).result as { upcomingShoots: { clientName: string }[] };
    expect(result.upcomingShoots.map((shoot) => shoot.clientName)).toEqual(["Far Client"]);
  });

  it("lists payments due in the next 7 days and only those", () => {
    const data = studio();
    data.milestones.push(milestone({ bookingRef: "BK-2", clientName: "Rahul Verma", name: "Event day", amount: 70_000_00, dueDate: "2026-03-07" }));
    data.milestones.push(milestone({ bookingRef: "BK-2", clientName: "Rahul Verma", name: "Final", amount: 80_000_00, dueDate: "2026-03-08" }));
    expect(run("getDailyBriefing", {}, data).result).toMatchObject({ paymentsDueNext7Days: { totalDue: 30_000_00, milestones: [{ name: "Event day", unpaid: 30_000_00 }] } });
  });

  it("reports a section with no records as null, never as nothing due", () => {
    const data = studio();
    data.projects.length = 0;
    data.enquiries.length = 0;
    data.events.length = 0;
    data.bookings.length = 0;
    expect(run("getDailyBriefing", {}, data).result).toMatchObject({ upcomingShoots: null, deliveriesAtRisk: null });
  });
});

describe("draftMessage", () => {
  it("drafts a payment reminder with the calculated balance and overdue amount", () => {
    expect(run("draftMessage", { purpose: "payment_reminder", clientName: "Meera" }).result).toMatchObject({
      kind: "draft",
      recipient: { name: "Meera Iyer", phone: "+919876501234" },
      text: expect.stringMatching(/₹60,000 is pending for your booking \(BK-1\)\. Of this, ₹10,000 is past its due date/),
    });
  });

  it("asks which client when two share a name", () => {
    expect(run("draftMessage", { purpose: "payment_reminder", clientName: "Priya Sharma" }).result).toMatchObject({ kind: "ambiguous", matches: [{}, {}] });
  });

  it("refuses a payment reminder when the balance is unknown", () => {
    expect(run("draftMessage", { purpose: "payment_reminder", clientName: "Sana Khan" }).result).toMatchObject({ kind: "nothing_to_send", reason: expect.stringMatching(/unknown/) });
  });

  it("drafts a shoot reminder with the next shoot's date, time and venue", () => {
    expect(run("draftMessage", { purpose: "shoot_reminder", clientName: "Meera Iyer" }).result).toMatchObject({ text: expect.stringContaining("on 1 Mar 2026 at 10:00, Taj") });
  });

  it("drafts a quote follow-up from the enquiry", () => {
    expect(run("draftMessage", { purpose: "quote_followup", clientName: "Kavya" }).result).toMatchObject({ text: expect.stringContaining("our quote of ₹90,000 for your event on 1 May 2026") });
  });

  it("does not draft an approval reminder when nothing waits for approval", () => {
    expect(run("draftMessage", { purpose: "approval_reminder", clientName: "Meera Iyer" }).result).toMatchObject({ kind: "nothing_to_send" });
  });
});

describe("the phOS Team sheet when it is gone (M22)", () => {
  it("reads it as optional and leaves it out when trashed, never failing the answer", async () => {
    const { buildPhosTeamTab } = await import("../src/team-sheet");
    const { buildStudioData, tabsToRead } = await import("../src/tools/answer");
    const kept = await buildPhosTeamTab("team1", "Sheet1");
    const profile = { version: 1 as const, sheets: [kept], timezone: "Asia/Kolkata" };
    const reads = tabsToRead(profile, ["TeamMember"], false);
    expect([...reads.required.keys()]).toEqual([]);
    expect([...reads.optional.keys()]).toEqual(["team1"]);
    const data = await buildStudioData(profile, ["TeamMember"], () => null);
    expect(data.team).toEqual([]);
    expect(data.remap).toEqual([]);
  });
});
