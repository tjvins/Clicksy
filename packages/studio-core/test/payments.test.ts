import { describe, expect, it } from "vitest";
import { normaliseTab } from "../src/normalise";
import { calculateBalances, calculateMonthlyCollections, findMilestonesDue, type PaymentData } from "../src/rules/payments";
import { viewRecords, type BookingRecord, type MilestoneRecord, type PaymentRecord } from "../src/rules/records";
import { buildPaymentsTab, PAYMENTS_TAB } from "./fixtures/sample-sheets";

const TODAY = "2026-03-01";
const PAYMENT_FIELDS = ["clientName", "bookingRef", "amount", "date", "status"] as const;

function booking(overrides: Partial<BookingRecord>): BookingRecord {
  return { bookingRef: null, clientName: "Client", packageValue: null, amountPaid: null, balanceDue: null, status: "confirmed", eventType: null, eventDate: null, start: null, end: null, venue: null, ...overrides };
}
function payment(overrides: Partial<PaymentRecord>): PaymentRecord {
  return { clientName: "Client", bookingRef: null, amount: 0, date: "2026-01-10", status: "received", ...overrides };
}
function milestone(overrides: Partial<MilestoneRecord>): MilestoneRecord {
  return { clientName: "Client", bookingRef: null, name: "Advance", amount: 0, dueDate: null, ...overrides };
}
function balanceOf(data: PaymentData, today = TODAY) {
  const result = calculateBalances(data, today);
  if (result.kind !== "ok") throw new Error(`expected balances, got ${result.reason}`);
  return result;
}

const SAMPLE_BOOKINGS: BookingRecord[] = [
  booking({ bookingRef: "BK-101", clientName: "Priya & Arjun", packageValue: 3_00_000_00, eventDate: "2026-01-20" }),
  booking({ bookingRef: "BK-102", clientName: "Meera Iyer", packageValue: 1_00_000_00, eventDate: "2026-02-14" }),
  booking({ bookingRef: "BK-103", clientName: "Rahul Verma", packageValue: 2_50_000_00, eventDate: "2026-03-08" }),
  booking({ bookingRef: "BK-104", clientName: "Sana Khan", packageValue: 80_000_00, eventDate: "2026-03-20" }),
];

async function samplePayments(): Promise<PaymentRecord[]> {
  return viewRecords<PaymentRecord>(normaliseTab(PAYMENTS_TAB, await buildPaymentsTab()).records, PAYMENT_FIELDS);
}

describe("balances on the sample payments sheet", () => {
  it("matches the hand-checked balance for every booking to the paisa", async () => {
    const result = balanceOf({ bookings: SAMPLE_BOOKINGS, payments: await samplePayments(), milestones: [] });
    expect(result.bookings.map((row) => [row.bookingRef, row.received, row.balance])).toEqual([
      ["BK-101", 2_25_000_00, 75_000_00],
      ["BK-102", 50_000_00, 50_000_00],
      ["BK-103", 2_25_000_00, 25_000_00],
      ["BK-104", 0, 80_000_00],
    ]);
    expect(result.totalOutstanding).toBe(2_30_000_00);
  });

  it("warns that a blank-status row was counted as received", async () => {
    const result = balanceOf({ bookings: SAMPLE_BOOKINGS, payments: await samplePayments(), milestones: [] });
    expect(result.warnings).toContain("1 payment row(s) have no status and were counted as received");
  });
});

describe("calculateBalances", () => {
  const priya = booking({ bookingRef: "BK-1", clientName: "Priya", packageValue: 1_00_000_00 });

  it("failed payment never reduces a balance", () => {
    const result = balanceOf({ bookings: [priya], payments: [payment({ bookingRef: "BK-1", amount: 40_000_00, status: "failed" })], milestones: [] });
    expect(result.bookings[0]?.balance).toBe(1_00_000_00);
  });

  it("reversed payment never reduces a balance", () => {
    const result = balanceOf({ bookings: [priya], payments: [payment({ bookingRef: "BK-1", amount: 40_000_00, status: "reversed" })], milestones: [] });
    expect(result.bookings[0]?.balance).toBe(1_00_000_00);
  });

  it("pending payment never reduces a balance", () => {
    const result = balanceOf({ bookings: [priya], payments: [payment({ bookingRef: "BK-1", amount: 40_000_00, status: "pending" })], milestones: [] });
    expect(result.bookings[0]?.balance).toBe(1_00_000_00);
  });

  it("refund adds back to the balance whether entered positive or negative", () => {
    const payments = [
      payment({ bookingRef: "BK-1", amount: 60_000_00 }),
      payment({ bookingRef: "BK-1", amount: 5_000_00, status: "refunded" }),
      payment({ bookingRef: "BK-1", amount: -5_000_00, status: "refunded" }),
    ];
    expect(balanceOf({ bookings: [priya], payments, milestones: [] }).bookings[0]?.balance).toBe(50_000_00);
  });

  it("negative received row is a discount: lowers the balance but is not money received", () => {
    const payments = [payment({ bookingRef: "BK-1", amount: 50_000_00 }), payment({ bookingRef: "BK-1", amount: -10_000_00 })];
    const row = balanceOf({ bookings: [priya], payments, milestones: [] }).bookings[0];
    expect([row?.received, row?.adjustments, row?.balance]).toEqual([50_000_00, 10_000_00, 40_000_00]);
    const month = calculateMonthlyCollections({ bookings: [priya], payments, milestones: [] }, "2026-01", TODAY);
    expect(month.kind === "ok" && month.received).toBe(50_000_00);
  });

  it("links by name to the live booking when the client also has a cancelled one", () => {
    const bookings = [booking({ bookingRef: "OLD", clientName: "Priya", packageValue: 9, status: "cancelled" }), priya];
    const result = balanceOf({ bookings, payments: [payment({ clientName: "Priya", amount: 30_000_00 })], milestones: [] });
    expect(result.bookings[0]?.balance).toBe(70_000_00);
  });

  it("missing payment records return no records, not zero", () => {
    expect(calculateBalances({ bookings: [priya], payments: [], milestones: [] }, TODAY)).toEqual({ kind: "no_records", reason: "no payment records" });
  });

  it("missing package value gives an unknown balance, not zero", () => {
    const result = balanceOf({ bookings: [booking({ bookingRef: "BK-9" })], payments: [payment({ bookingRef: "BK-9", amount: 100 })], milestones: [] });
    expect(result.bookings[0]?.balance).toBeNull();
    expect(result.unknownBalanceCount).toBe(1);
    expect(result.totalOutstanding).toBe(0);
  });

  it("cancelled bookings are left out", () => {
    const result = balanceOf({ bookings: [priya, booking({ bookingRef: "BK-2", packageValue: 500, status: "cancelled" })], payments: [payment({ bookingRef: "BK-1" })], milestones: [] });
    expect(result.bookings.map((row) => row.bookingRef)).toEqual(["BK-1"]);
  });

  it("links a payment with no booking ref by the client's name ignoring case and &", () => {
    const couple = booking({ bookingRef: "BK-5", clientName: "Priya & Arjun", packageValue: 1_000_00 });
    const result = balanceOf({ bookings: [couple], payments: [payment({ clientName: "priya and  arjun", amount: 400_00 })], milestones: [] });
    expect(result.bookings[0]?.balance).toBe(600_00);
  });

  it("does not guess when a name matches two bookings", () => {
    const bookings = [booking({ bookingRef: "A", clientName: "Priya", packageValue: 1_000_00 }), booking({ bookingRef: "B", clientName: "Priya", packageValue: 1_000_00 })];
    const result = balanceOf({ bookings, payments: [payment({ clientName: "Priya", amount: 500_00 })], milestones: [] });
    expect(result.bookings.map((row) => row.balance)).toEqual([1_000_00, 1_000_00]);
    expect(result.warnings).toContain("1 payment row(s) match more than one booking by name and need a booking ref");
  });
});

describe("overdue", () => {
  it("with no payments sheet, a booking with no paid figure has unknown overdue, not its past-due instalments", () => {
    const known = booking({ bookingRef: "BK-1", clientName: "Priya", packageValue: 1_00_000_00, amountPaid: 1_00_000_00 });
    const unknown = booking({ bookingRef: "BK-2", clientName: "Meera", packageValue: 50_000_00 });
    const due = milestone({ bookingRef: "BK-2", clientName: "Meera", name: "Advance", amount: 20_000_00, dueDate: "2026-01-01" });
    const result = balanceOf({ bookings: [known, unknown], payments: [], milestones: [due] });
    expect(result.bookings.find((row) => row.bookingRef === "BK-2")?.overdue).toBeNull();
    expect(result.totalOverdue).toBe(0);
    expect(result.unknownOverdueCount).toBe(1);
  });

  const priya = booking({ bookingRef: "BK-1", clientName: "Priya", packageValue: 1_00_000_00 });
  const advance = milestone({ bookingRef: "BK-1", name: "Advance", amount: 30_000_00, dueDate: "2026-01-01" });
  const eventDay = milestone({ bookingRef: "BK-1", name: "Event day", amount: 40_000_00, dueDate: "2026-02-28" });
  const delivery = milestone({ bookingRef: "BK-1", name: "Delivery", amount: 30_000_00, dueDate: "2026-04-15" });

  it("payment with no due date is never overdue", () => {
    const result = balanceOf({ bookings: [priya], payments: [payment({ bookingRef: "BK-1", amount: 100 })], milestones: [milestone({ bookingRef: "BK-1", amount: 1_00_000_00 })] });
    expect(result.bookings[0]?.overdue).toBe(0);
  });

  it("booking with no milestones is never overdue", () => {
    expect(balanceOf({ bookings: [priya], payments: [payment({ bookingRef: "BK-1", amount: 100 })], milestones: [] }).totalOverdue).toBe(0);
  });

  it("counts only unpaid milestones due before today, paying the earliest first", () => {
    const result = balanceOf({ bookings: [priya], payments: [payment({ bookingRef: "BK-1", amount: 50_000_00 })], milestones: [delivery, eventDay, advance] });
    expect(result.bookings[0]?.overdue).toBe(20_000_00);
  });

  it("a milestone due today is not yet overdue", () => {
    const result = balanceOf({ bookings: [priya], payments: [payment({ bookingRef: "BK-1", amount: 30_000_00 })], milestones: [advance, eventDay] }, "2026-02-28");
    expect(result.bookings[0]?.overdue).toBe(0);
  });

  it("with no package value still reports overdue milestones instead of zero", () => {
    const unpriced = booking({ bookingRef: "BK-1", clientName: "Priya" });
    const result = balanceOf({ bookings: [unpriced], payments: [payment({ bookingRef: "BK-1", amount: 5_000_00 })], milestones: [advance] });
    expect(result.bookings[0]?.overdue).toBe(25_000_00);
  });

  it("is never more than the balance", () => {
    const smaller = booking({ bookingRef: "BK-1", clientName: "Priya", packageValue: 10_000_00 });
    const result = balanceOf({ bookings: [smaller], payments: [payment({ bookingRef: "BK-1", amount: 1 })], milestones: [advance] });
    expect(result.bookings[0]?.overdue).toBe(10_000_00 - 1);
  });

  it("lists milestones due in a window with their unpaid part", () => {
    const result = calculateBalances({ bookings: [priya], payments: [payment({ bookingRef: "BK-1", amount: 50_000_00 })], milestones: [advance, eventDay, delivery] }, TODAY);
    expect(findMilestonesDue(result, "2026-02-01", "2026-04-30").map((row) => [row.name, row.unpaid])).toEqual([
      ["Event day", 20_000_00],
      ["Delivery", 30_000_00],
    ]);
  });
});

describe("calculateMonthlyCollections", () => {
  const priya = booking({ bookingRef: "BK-1", clientName: "Priya", packageValue: 1_00_000_00, eventDate: "2026-02-14" });

  it("counts payments on the last day of the month and not the first day of the next", () => {
    const payments = [payment({ bookingRef: "BK-1", amount: 100, date: "2026-01-31" }), payment({ bookingRef: "BK-1", amount: 999, date: "2026-02-01" })];
    const result = calculateMonthlyCollections({ bookings: [priya], payments, milestones: [] }, "2026-01", TODAY);
    expect(result.kind === "ok" && result.received).toBe(100);
  });

  it("keeps received, booked and expected apart", () => {
    const payments = [
      payment({ bookingRef: "BK-1", amount: 30_000_00, date: "2026-02-03" }),
      payment({ bookingRef: "BK-1", amount: 5_000_00, date: "2026-02-10", status: "refunded" }),
      payment({ bookingRef: "BK-1", amount: 20_000_00, date: "2026-02-11", status: "failed" }),
    ];
    const milestones = [milestone({ bookingRef: "BK-1", amount: 60_000_00, dueDate: "2026-02-20" })];
    const result = calculateMonthlyCollections({ bookings: [priya], payments, milestones }, "2026-02", TODAY);
    expect(result).toMatchObject({ kind: "ok", received: 30_000_00, refunded: 5_000_00, net: 25_000_00, paymentCount: 2, expected: 35_000_00, bookedValue: 1_00_000_00 });
  });

  it("handles a leap-year February end", () => {
    const result = calculateMonthlyCollections({ bookings: [priya], payments: [payment({ amount: 7, date: "2028-02-29", bookingRef: "BK-1" })], milestones: [] }, "2028-02", TODAY);
    expect(result.kind === "ok" && result.received).toBe(7);
  });

  it("returns no records when there are no payments at all", () => {
    expect(calculateMonthlyCollections({ bookings: [priya], payments: [], milestones: [] }, "2026-02", TODAY).kind).toBe("no_records");
  });

  it("rejects a malformed month", () => {
    expect(() => calculateMonthlyCollections({ bookings: [], payments: [payment({})], milestones: [] }, "Feb", TODAY)).toThrow("month 'Feb' is not YYYY-MM");
  });
});
