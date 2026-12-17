import type { CalendarDate } from "../dates";
import { linkToBooking, noRecords, type BookingRecord, type MilestoneRecord, type PaymentRecord, type RuleResult } from "./records";

export type PaymentData = { bookings: readonly BookingRecord[]; payments: readonly PaymentRecord[]; milestones: readonly MilestoneRecord[] };

export type MilestoneState = { name: string; amount: number; dueDate: CalendarDate | null; unpaid: number };

export type BookingBalance = {
  bookingRef: string | null;
  clientName: string;
  packageValue: number | null;
  received: number;
  /** Discounts and write-offs: negative "received" rows. They lower the balance but are not money collected */
  adjustments: number;
  /** null when the package value is missing: unknown, never zero */
  balance: number | null;
  /** With no package value this is the unpaid milestones due before today, uncapped; null when what was paid is unknown */
  overdue: number | null;
  milestones: MilestoneState[];
};

export type BalancesResult = RuleResult<{ bookings: BookingBalance[]; totalOutstanding: number; totalOverdue: number; unknownBalanceCount: number; unknownOverdueCount: number }>;

/**
 * Money collected. Refunds always take money back; pending, failed and reversed rows never count. A blank status
 * is counted as received and reported, since studios often log only money that arrived. A negative received row
 * is an adjustment, not money, and is handled by adjustmentAmount
 */
export function countedAmount(payment: PaymentRecord): number {
  switch (payment.status) {
    case "received":
    case null:
      return Math.max(payment.amount, 0);
    case "refunded":
      return -Math.abs(payment.amount);
    case "pending":
    case "failed":
    case "reversed":
      return 0;
  }
}

/**
 * Balance per booking (blueprint 11.1, owner decision S1 2026-12-16): the owner's own figures on the booking row win.
 * A balance column is the balance; else a paid-so-far column is what was received; else successful payment rows are
 * summed. Overdue = unpaid milestones due before today (11.2)
 */
export function calculateBalances(data: PaymentData, today: CalendarDate): BalancesResult {
  if (data.bookings.length === 0) return noRecords("no booking records");
  const hasOwnerFigures = data.bookings.some((booking) => booking.amountPaid !== null || booking.balanceDue !== null);
  if (data.payments.length === 0 && !hasOwnerFigures) return noRecords("no payment records");
  const warnings = describePaymentGaps(data);
  const activeBookings = data.bookings.filter((booking) => booking.status !== "cancelled");
  const paymentsByBooking = groupByBooking(data.payments, data.bookings);
  const milestonesByBooking = groupByBooking(data.milestones, data.bookings);

  const mismatched: string[] = [];
  const unknownPaid: BookingRecord[] = [];
  const bookings = activeBookings.map((booking) => {
    const linked = paymentsByBooking.get(booking) ?? [];
    const fromPayments = linked.reduce((sum, payment) => sum + countedAmount(payment), 0);
    const owner = ownerFigures(booking, fromPayments);
    // With no payments sheet and no figures on the row, what was paid is unknown, never zero
    if (!owner && data.payments.length === 0) unknownPaid.push(booking);
    const received = owner?.received ?? fromPayments;
    const adjustments = owner ? 0 : linked.reduce((sum, payment) => sum + adjustmentAmount(payment), 0);
    if (owner && linked.length > 0 && fromPayments !== owner.received) mismatched.push(booking.bookingRef ?? booking.clientName);
    const balance = owner ? owner.balance : booking.packageValue === null || unknownPaid.includes(booking) ? null : booking.packageValue - received - adjustments;
    const milestones = allocateToMilestones(
      milestonesByBooking.get(booking) ?? [],
      received + adjustments,
    );
    const overdueUnpaid = milestones.filter((milestone) => milestone.dueDate !== null && milestone.dueDate < today).reduce((sum, milestone) => sum + milestone.unpaid, 0);
    const overdue = unknownPaid.includes(booking) ? null : balance === null ? overdueUnpaid : Math.max(Math.min(balance, overdueUnpaid), 0);
    return { bookingRef: booking.bookingRef, clientName: booking.clientName, packageValue: booking.packageValue, received, adjustments, balance, overdue, milestones };
  });

  if (mismatched.length > 0) warnings.push(`${mismatched.length} booking(s) show a different paid amount on the booking row than in the payments sheet; the booking row was used`);
  const unknownBalanceCount = bookings.filter((booking) => booking.balance === null).length;
  if (unknownPaid.length > 0) warnings.push(`${unknownPaid.length} booking(s) have no paid or balance figure and no payments sheet, so their balance is unknown`);
  const unpriced = unknownBalanceCount - unknownPaid.length;
  if (unpriced > 0) warnings.push(`${unpriced} booking(s) have no package value, so their balance is unknown`);
  return {
    kind: "ok",
    bookings,
    totalOutstanding: bookings.reduce((sum, booking) => sum + Math.max(booking.balance ?? 0, 0), 0),
    totalOverdue: bookings.reduce((sum, booking) => sum + (booking.overdue ?? 0), 0),
    unknownBalanceCount,
    // totalOverdue leaves these out, so it is a partial figure whenever this is above zero
    unknownOverdueCount: unknownPaid.length,
    warnings,
  };
}

export type MilestoneDue = MilestoneState & { bookingRef: string | null; clientName: string };

/** Unpaid milestone amounts due between `from` and `to` inclusive; milestones with no due date are never listed */
export function findMilestonesDue(balances: BalancesResult, from: CalendarDate, to: CalendarDate): MilestoneDue[] {
  if (balances.kind === "no_records") return [];
  return balances.bookings.flatMap((booking) =>
    booking.milestones
      .filter((milestone) => milestone.unpaid > 0 && milestone.dueDate !== null && milestone.dueDate >= from && milestone.dueDate <= to)
      .map((milestone) => ({ ...milestone, bookingRef: booking.bookingRef, clientName: booking.clientName })),
  );
}

export type MonthlyCollections = RuleResult<{
  month: string;
  received: number;
  refunded: number;
  net: number;
  /** Rows that moved money this month: received and refunded, never pending, failed or reversed */
  paymentCount: number;
  /** Unpaid milestone amounts due this month: expected, not received */
  expected: number;
  /** Package value of bookings with an event this month: booked, not received */
  bookedValue: number;
}>;

// Collections are recorded money only, kept apart from booked value and expected payments (blueprint 11.4)
export function calculateMonthlyCollections(data: PaymentData, month: string, today: CalendarDate): MonthlyCollections {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`month '${month}' is not YYYY-MM`);
  if (data.payments.length === 0) return noRecords("no payment records");
  const warnings = describePaymentGaps(data);
  const inMonth = data.payments.filter((payment) => payment.date?.startsWith(`${month}-`));
  const received = inMonth.filter((payment) => payment.status !== "refunded").reduce((sum, payment) => sum + countedAmount(payment), 0);
  const refunded = inMonth.filter((payment) => payment.status === "refunded").reduce((sum, payment) => sum + Math.abs(payment.amount), 0);
  const paymentCount = inMonth.filter((payment) => countedAmount(payment) !== 0).length;

  const balances = data.bookings.length > 0 ? calculateBalances(data, today) : noRecords("no booking records");
  const expected = findMilestonesDue(balances, `${month}-01`, `${month}-31`).reduce((sum, milestone) => sum + milestone.unpaid, 0);
  const monthBookings = data.bookings.filter((booking) => booking.status !== "cancelled" && booking.eventDate?.startsWith(`${month}-`));
  const bookedValue = monthBookings.reduce((sum, booking) => sum + (booking.packageValue ?? 0), 0);
  const unpricedCount = monthBookings.filter((booking) => booking.packageValue === null).length;
  if (unpricedCount > 0) warnings.push(`${unpricedCount} booking(s) this month have no package value and are left out of booked value`);

  return { kind: "ok", month, received, refunded, net: received - refunded, paymentCount, expected, bookedValue, warnings };
}

function adjustmentAmount(payment: PaymentRecord): number {
  return (payment.status === "received" || payment.status === null) && payment.amount < 0 ? -payment.amount : 0;
}

// Each row is linked once, so a large sheet costs rows x bookings, not rows x bookings squared
function groupByBooking<R extends { bookingRef: string | null; clientName: string }>(rows: readonly R[], bookings: readonly BookingRecord[]): Map<BookingRecord, R[]> {
  const groups = new Map<BookingRecord, R[]>();
  for (const row of rows) {
    const link = linkToBooking(row, bookings);
    if (link.kind === "linked") groups.set(link.booking, [...(groups.get(link.booking) ?? []), row]);
  }
  return groups;
}

// Received money pays the earliest-due milestone first; milestones with no due date come last
function allocateToMilestones(milestones: readonly MilestoneRecord[], received: number): MilestoneState[] {
  const ordered = [...milestones].sort((a, b) => (a.dueDate ?? "9999-12-31").localeCompare(b.dueDate ?? "9999-12-31"));
  let remaining = Math.max(received, 0);
  return ordered.map((milestone) => {
    const paid = Math.min(remaining, Math.max(milestone.amount, 0));
    remaining -= paid;
    return { name: milestone.name, amount: milestone.amount, dueDate: milestone.dueDate, unpaid: milestone.amount - paid };
  });
}

// The owner's balance column is the balance; a paid-so-far column gives it from the package value. Null: no owner figures.
// With only a balance column and no package value, received falls back to the payments sheet's sum (what is known)
function ownerFigures(booking: BookingRecord, fromPayments: number): { received: number; balance: number | null } | null {
  if (booking.balanceDue !== null) {
    const received = booking.amountPaid ?? (booking.packageValue === null ? fromPayments : booking.packageValue - booking.balanceDue);
    return { received, balance: booking.balanceDue };
  }
  if (booking.amountPaid === null) return null;
  return { received: booking.amountPaid, balance: booking.packageValue === null ? null : booking.packageValue - booking.amountPaid };
}

function describePaymentGaps(data: PaymentData): string[] {
  const warnings: string[] = [];
  const blankStatus = data.payments.filter((payment) => payment.status === null).length;
  if (blankStatus > 0) warnings.push(`${blankStatus} payment row(s) have no status and were counted as received`);
  const undated = data.payments.filter((payment) => payment.date === null && countedAmount(payment) !== 0).length;
  if (undated > 0) warnings.push(`${undated} counted payment row(s) have no date and are left out of monthly collections`);
  const linkKinds = data.payments.map((payment) => linkToBooking(payment, data.bookings).kind);
  const unlinked = linkKinds.filter((kind) => kind !== "linked");
  const ambiguous = unlinked.filter((kind) => kind === "ambiguous").length;
  if (ambiguous > 0) warnings.push(`${ambiguous} payment row(s) match more than one booking by name and need a booking ref`);
  if (unlinked.length - ambiguous > 0 && data.bookings.length > 0) warnings.push(`${unlinked.length - ambiguous} payment row(s) match no booking`);
  return warnings;
}
