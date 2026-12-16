import { describe, expect, it } from "vitest";
import { addDays, todayInTimeZone } from "../src/dates";
import { findEnquiriesForDate, findEnquiriesWithoutQuote, findQuoteFollowUps } from "../src/rules/enquiries";
import { countByStage, findApprovalWaits, findDeliveriesAtRisk, findSelectionPending } from "../src/rules/pipeline";
import type { BookingRecord, CrewRecord, EnquiryRecord, EventRecord, ProjectRecord } from "../src/rules/records";
import { checkCrewAvailability, checkDateAvailability, findClashes, listUpcomingEvents, type ScheduleData } from "../src/rules/schedule";

const TODAY = "2026-03-01";

const booking = (ref: string, clientName: string, status: BookingRecord["status"] = "confirmed"): BookingRecord => ({
  bookingRef: ref, clientName, packageValue: null, amountPaid: null, balanceDue: null, status, eventType: null, eventDate: null, start: null, end: null, venue: null,
});
const event = (ref: string, clientName: string, date: string, start: string | null = null): EventRecord => ({
  bookingRef: ref, clientName, type: "Wedding", date, start, end: null, venue: null,
});
const crew = (crewName: string, eventDate: string, clientName: string | null): CrewRecord => ({ eventDate, clientName, crewName, role: "Photo", callTime: null });

const data: ScheduleData = {
  bookings: [booking("B1", "Priya"), booking("B2", "Meera", "tentative"), booking("B3", "Rahul", "cancelled"), booking("B4", "Sana")],
  events: [
    event("B1", "Priya", "2026-03-05", "18:00"),
    event("B1", "Priya", "2026-03-05", "09:00"),
    event("B2", "Meera", "2026-03-10"),
    event("B3", "Rahul", "2026-03-12"),
    event("B4", "Sana", "2026-03-10"),
  ],
  crew: [crew("Vikram", "2026-03-05", "Priya"), crew("Vikram", "2026-03-10", "Meera"), crew("vikram ", "2026-03-10", "Sana")],
  projects: [],
};

describe("schedule", () => {
  it("lists confirmed shoots only, in date and start order", () => {
    expect(listUpcomingEvents(data, TODAY, "2026-03-31").map((row) => `${row.clientName} ${row.date} ${row.start}`)).toEqual([
      "Priya 2026-03-05 09:00",
      "Priya 2026-03-05 18:00",
      "Sana 2026-03-10 null",
    ]);
  });

  it("a cancelled booking leaves its date free", () => {
    expect(checkDateAvailability(data, "2026-03-12").isFree).toBe(true);
  });

  it("a tentative hold blocks the date", () => {
    expect(checkDateAvailability(data, "2026-03-10").events.map((row) => row.clientName)).toEqual(["Meera", "Sana"]);
  });

  it("crew availability matches names ignoring case and spacing", () => {
    expect(checkCrewAvailability(data, "VIKRAM", "2026-03-10").assignments).toHaveLength(2);
    expect(checkCrewAvailability(data, "Vikram", "2026-03-11").isFree).toBe(true);
  });

  it("finds a two-booking clash, a crew double booking and shoots with no crew", () => {
    const clashes = findClashes(data, TODAY);
    expect(clashes.filter((clash) => clash.kind === "booking").map((clash) => clash.date)).toEqual(["2026-03-10"]);
    expect(clashes.filter((clash) => clash.kind === "crew").map((clash) => clash.date)).toEqual(["2026-03-10"]);
    expect(clashes.filter((clash) => clash.kind === "no_crew")).toEqual([]);
  });

  it("two events of the same booking on one day are not a clash", () => {
    expect(findClashes(data, TODAY).some((clash) => clash.kind === "booking" && clash.date === "2026-03-05")).toBe(false);
  });

  it("a booking with an event date but no Events row blocks that date", () => {
    const withBookingDate = { ...data, bookings: [...data.bookings, { ...booking("B9", "Kavya"), eventDate: "2027-01-20" }] };
    expect(checkDateAvailability(withBookingDate, "2027-01-20").isFree).toBe(false);
  });

  it("crew on a cancelled booking is neither busy nor clashing", () => {
    const rebooked = { ...data, crew: [crew("Ravi", "2026-03-12", "Rahul"), crew("Ravi", "2026-03-12", "Priya")] };
    expect(checkCrewAvailability(rebooked, "Ravi", "2026-03-12").assignments).toHaveLength(1);
    expect(findClashes(rebooked, TODAY).some((clash) => clash.kind === "crew")).toBe(false);
  });

  it("one person with two roles at a single-client shoot is not a crew clash", () => {
    const twoRoles = { ...data, crew: [crew("Arun", "2026-03-05", null), crew("Arun", "2026-03-05", null)] };
    expect(findClashes(twoRoles, TODAY).some((clash) => clash.kind === "crew")).toBe(false);
  });

  it("flags a shoot with no one assigned", () => {
    const unstaffed = { ...data, crew: [] };
    expect(findClashes(unstaffed, TODAY).filter((clash) => clash.kind === "no_crew")).toHaveLength(4);
  });
});

describe("studio dates", () => {
  it("today follows the studio time zone, not UTC", () => {
    expect(todayInTimeZone("Asia/Kolkata", new Date("2026-02-28T19:00:00Z"))).toBe("2026-03-01");
  });

  it("adds days across month and year ends", () => {
    expect(addDays("2026-02-25", 7)).toBe("2026-03-04");
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
  });
});

const project = (overrides: Partial<ProjectRecord>): ProjectRecord => ({
  clientName: "Client", bookingRef: null, shootDate: null, backup: "done", selection: "done", editing: "done", albumDesign: "done",
  approval: null, printing: null, delivery: null, approvalSentDate: null, promisedDate: null, deliveredDate: null, ...overrides,
});

describe("delivery pipeline", () => {
  it("lists clients who have not sent their selection", () => {
    const projects = [project({ clientName: "A", selection: "not_started" }), project({ clientName: "B" }), project({ clientName: "C", selection: null, delivery: "done" })];
    const result = findSelectionPending(projects);
    expect(result.kind === "ok" && result.projects.map((row) => row.clientName)).toEqual(["A"]);
  });

  it("an untracked stage column is skipped, not read as unfinished", () => {
    const noBackup = [project({ backup: null, editing: "in_progress" }), project({ backup: null, albumDesign: "not_started" })];
    expect(countByStage(noBackup)).toMatchObject({ backup: 0, editing: 1, albumDesign: 1 });
    expect(findSelectionPending([project({ selection: null })]).kind).toBe("no_records");
  });

  it("approval waiting over 14 days is flagged and exactly 14 days is not", () => {
    const projects = [
      project({ clientName: "Old", approval: "waiting_approval", approvalSentDate: "2026-02-14" }),
      project({ clientName: "Fourteen", approval: "waiting_approval", approvalSentDate: "2026-02-15" }),
      project({ clientName: "Unknown", approval: "waiting_approval" }),
    ];
    const waits = findApprovalWaits(projects, TODAY);
    expect(waits.overdue.map((row) => [row.clientName, row.waitingDays])).toEqual([["Old", 15]]);
    expect(waits.unknownSince.map((row) => row.clientName)).toEqual(["Unknown"]);
  });

  it("delivery due within 7 days or already late is at risk", () => {
    const projects = [
      project({ clientName: "Late", promisedDate: "2026-02-27" }),
      project({ clientName: "Soon", promisedDate: "2026-03-08" }),
      project({ clientName: "Later", promisedDate: "2026-03-09" }),
      project({ clientName: "Done", promisedDate: "2026-03-02", deliveredDate: "2026-02-28" }),
    ];
    expect(findDeliveriesAtRisk(projects, TODAY).map((row) => [row.clientName, row.isLate])).toEqual([["Late", true], ["Soon", false]]);
  });

  it("counts open projects by their first unfinished stage", () => {
    const counts = countByStage([project({ approval: "waiting_approval" }), project({ editing: "in_progress" }), project({ delivery: "done" })]);
    expect(counts).toMatchObject({ approval: 1, editing: 1, delivery: 0 });
  });
});

const enquiry = (overrides: Partial<EnquiryRecord>): EnquiryRecord => ({
  name: "Lead", phone: null, askedDate: null, eventDate: null, status: "new", quoteAmount: null, followUpDate: null, ...overrides,
});

describe("enquiries", () => {
  const enquiries = [
    enquiry({ name: "NoQuote" }),
    enquiry({ name: "Quoted", status: "quoted", quoteAmount: 1_50_000_00, followUpDate: "2026-03-01" }),
    enquiry({ name: "Future", status: "quoted", quoteAmount: 1_00, followUpDate: "2026-03-02", eventDate: "2026-11-20" }),
    enquiry({ name: "Lost", status: "lost", followUpDate: "2026-02-01", eventDate: "2026-11-20" }),
    enquiry({ name: "NewWithCallback", followUpDate: "2026-02-20" }),
  ];

  it("lists open enquiries with no quote", () => {
    expect(findEnquiriesWithoutQuote(enquiries).map((row) => row.name)).toEqual(["NoQuote", "NewWithCallback"]);
  });

  it("lists quotes due for follow-up today or earlier, never closed ones", () => {
    expect(findQuoteFollowUps(enquiries, TODAY).map((row) => row.name)).toEqual(["Quoted"]);
  });

  it("lists enquiries for an event date", () => {
    expect(findEnquiriesForDate(enquiries, "2026-11-20").map((row) => row.name)).toEqual(["Future", "Lost"]);
  });
});
