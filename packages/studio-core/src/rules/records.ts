import type { CalendarDate } from "../dates";
import type { NormalisedRecord } from "../normalise";
import type { STATUS_SETS } from "../statuses";

type StatusOf<S extends keyof typeof STATUS_SETS> = keyof (typeof STATUS_SETS)[S];

/** Crew named on a booking or shoot row. Optional so rows built in code need not list them; read from a sheet they are always present */
export type CrewCells = { photographer?: string | null; videographer?: string | null; crewNames?: string | null };

// Typed views of normalised rows. Amounts are paise; null means the cell was empty, never zero
export type BookingRecord = {
  bookingRef: string | null;
  clientName: string;
  packageValue: number | null;
  /** The owner's own "advance / paid so far" figure on the booking row */
  amountPaid: number | null;
  /** The owner's own balance figure on the booking row */
  balanceDue: number | null;
  status: StatusOf<"booking"> | null;
  eventType: string | null;
  eventDate: CalendarDate | null;
  start: string | null;
  end: string | null;
  venue: string | null;
} & CrewCells;
export type PaymentRecord = {
  clientName: string;
  bookingRef: string | null;
  amount: number;
  date: CalendarDate | null;
  status: StatusOf<"payment"> | null;
};
export type MilestoneRecord = { clientName: string; bookingRef: string | null; name: string; amount: number; dueDate: CalendarDate | null };
export type EventRecord = {
  bookingRef: string | null;
  clientName: string;
  type: string | null;
  date: CalendarDate;
  start: string | null;
  end: string | null;
  venue: string | null;
} & CrewCells;
export type CrewRecord = { eventDate: CalendarDate; clientName: string | null; crewName: string; role: string | null; callTime: string | null };
export type StageStatus = StatusOf<"stage">;
export type ProjectRecord = {
  clientName: string;
  bookingRef: string | null;
  shootDate: CalendarDate | null;
  backup: StageStatus | null;
  selection: StageStatus | null;
  editing: StageStatus | null;
  albumDesign: StageStatus | null;
  approval: StageStatus | null;
  printing: StageStatus | null;
  delivery: StageStatus | null;
  approvalSentDate: CalendarDate | null;
  promisedDate: CalendarDate | null;
  deliveredDate: CalendarDate | null;
};
export type EnquiryRecord = {
  name: string;
  phone: string | null;
  askedDate: CalendarDate | null;
  eventDate: CalendarDate | null;
  status: StatusOf<"enquiry"> | null;
  quoteAmount: number | null;
  followUpDate: CalendarDate | null;
};

// normaliseTab guarantees each value matches its field spec, so this is a view, not a conversion.
// Fields the mapping left unmapped are absent and read as null
export function viewRecords<T>(records: readonly NormalisedRecord[], fields: readonly (keyof T & string)[]): T[] {
  return records.map((record) => Object.fromEntries(fields.map((field) => [field, record.values[field] ?? null])) as T);
}

/** Comparison key for client and crew names: case, spacing and "&"/"and" differences are ignored */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

export type BookingLink = { kind: "linked"; booking: BookingRecord } | { kind: "unlinked" } | { kind: "ambiguous"; bookings: BookingRecord[] };

// A row links by booking ref first; without one it links only when exactly one booking has that client name
export function linkToBooking(row: { bookingRef: string | null; clientName: string | null }, bookings: readonly BookingRecord[]): BookingLink {
  if (row.bookingRef) {
    const byRef = bookings.find((booking) => booking.bookingRef?.toLowerCase() === row.bookingRef?.toLowerCase());
    if (byRef) return { kind: "linked", booking: byRef };
  }
  if (!row.clientName) return { kind: "unlinked" };
  const key = nameKey(row.clientName);
  const sameName = bookings.filter((booking) => nameKey(booking.clientName) === key);
  // A client who cancelled and rebooked links to the live booking
  const active = sameName.filter((booking) => booking.status !== "cancelled");
  const byName = active.length > 0 ? active : sameName;
  if (byName.length === 1 && byName[0]) return { kind: "linked", booking: byName[0] };
  if (byName.length > 1) return { kind: "ambiguous", bookings: byName };
  return { kind: "unlinked" };
}

export type RuleResult<T> = ({ kind: "ok" } & T & { warnings: string[] }) | { kind: "no_records"; reason: string };

export function noRecords(reason: string): { kind: "no_records"; reason: string } {
  return { kind: "no_records", reason };
}
