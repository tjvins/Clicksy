import type { CalendarDate } from "../dates";
import { linkToBooking, nameKey, type BookingRecord, type CrewCells, type CrewRecord, type EventRecord, type ProjectRecord } from "./records";

export type ScheduleData = { bookings: readonly BookingRecord[]; events: readonly EventRecord[]; crew: readonly CrewRecord[]; projects: readonly ProjectRecord[] };

export type ScheduledEvent = EventRecord & { bookingStatus: BookingRecord["status"]; bookingKey: string; crew: CrewRecord[] };

// Cancelled bookings never occupy a date. A booking with an event date but no Events rows still occupies that date.
// An event whose booking cannot be found keeps a null status and its own key
export function listScheduledEvents(data: ScheduleData): ScheduledEvent[] {
  const fromEvents = data.events.map((event) => {
    const link = linkToBooking(event, data.bookings);
    return { event, booking: link.kind === "linked" ? link.booking : null };
  });
  const linkedBookings = new Set(fromEvents.map((entry) => entry.booking));
  const fromBookings = data.bookings
    .filter((booking) => booking.eventDate !== null && !linkedBookings.has(booking))
    .map((booking) => ({ event: eventFromBooking(booking, booking.eventDate ?? ""), booking }));
  const fromJobs = jobShoots(data.projects, [...fromEvents, ...fromBookings], data.bookings);

  const events = [...fromEvents, ...fromBookings, ...fromJobs]
    .filter((entry) => entry.booking?.status !== "cancelled")
    .map(({ event, booking }) => ({
      ...event,
      bookingStatus: booking?.status ?? null,
      bookingKey: booking ? (booking.bookingRef ?? nameKey(booking.clientName)) : (event.bookingRef ?? nameKey(event.clientName)),
    }));
  const crew = listActiveCrew(data);
  return events.map((event) => ({ ...event, crew: crewFor(event, events, crew) }));
}

function eventFromBooking(booking: BookingRecord, date: CalendarDate): EventRecord {
  return { bookingRef: booking.bookingRef, clientName: booking.clientName, type: booking.eventType, date, start: booking.start, end: booking.end, venue: booking.venue };
}

// A job with a shoot date schedules that shoot, unless a booking or event row already puts the same client on that date
// The same shoot is recognised by client name or by its linked booking, so "Meera K" on BK-1002 is not a second shoot,
// and two job rows for one shoot (photo and video) give one. A job linked to a booking already on the schedule adds
// nothing even on another date: the booking or event row is the owner's record of when the shoot is
function jobShoots(projects: readonly ProjectRecord[], scheduled: readonly { event: EventRecord; booking: BookingRecord | null }[], bookings: readonly BookingRecord[]) {
  const taken = new Set<string>();
  const scheduledBookings = new Set(scheduled.flatMap(({ booking }) => (booking ? [booking] : [])));
  const take = (date: string, clientName: string, booking: BookingRecord | null) => {
    taken.add(`${date}|name:${nameKey(clientName)}`);
    if (booking) taken.add(`${date}|booking:${bookings.indexOf(booking)}`);
  };
  for (const { event, booking } of scheduled) take(event.date, event.clientName, booking);
  return projects.flatMap((job) => {
    if (job.shootDate === null) return [];
    const link = linkToBooking(job, bookings);
    const booking = link.kind === "linked" ? link.booking : null;
    if (booking !== null && scheduledBookings.has(booking)) return [];
    const isTaken = taken.has(`${job.shootDate}|name:${nameKey(job.clientName)}`) || (booking !== null && taken.has(`${job.shootDate}|booking:${bookings.indexOf(booking)}`));
    if (isTaken) return [];
    take(job.shootDate, job.clientName, booking);
    const event: EventRecord = { bookingRef: job.bookingRef, clientName: job.clientName, type: null, date: job.shootDate, start: null, end: null, venue: null };
    return [{ event, booking }];
  });
}

/**
 * Every crew assignment: crew sheet rows, plus the people named in a booking or shoot row's photographer, videographer
 * or crew column, so a studio that keeps no separate crew sheet still has crew. A person already on the crew sheet for
 * that shoot is not listed twice, and a cancelled booking names no crew
 */
export function listCrew(data: ScheduleData): CrewRecord[] {
  const fromRows = [
    ...data.bookings.flatMap((booking) => (booking.eventDate !== null && booking.status !== "cancelled" ? crewFromCells(booking, booking.eventDate, booking.clientName) : [])),
    ...data.events.flatMap((event) => crewFromCells(event, event.date, event.clientName)),
  ];
  const seen = new Set(data.crew.map(crewKey));
  return [
    ...data.crew,
    ...fromRows.filter((row) => {
      if (seen.has(crewKey(row))) return false;
      seen.add(crewKey(row));
      return true;
    }),
  ];
}

const CREW_ROLES = [["photographer", "photographer"], ["videographer", "videographer"], ["crewNames", null]] as const;

// "Rohan, Karthik", "Rohan / Karthik" and "Rohan & Karthik" each name two people
function crewFromCells(cells: CrewCells, eventDate: CalendarDate, clientName: string): CrewRecord[] {
  return CREW_ROLES.flatMap(([field, role]) =>
    (cells[field] ?? "")
      .split(/\s*(?:[,;/+&\n]|\band\b)\s*/i)
      .map((name) => name.trim())
      .filter((name) => name !== "")
      .map((crewName) => ({ eventDate, clientName, crewName, role, callTime: null })),
  );
}

function crewKey(row: CrewRecord): string {
  return `${row.eventDate}|${nameKey(row.clientName ?? "")}|${nameKey(row.crewName)}`;
}

/** Crew assignments, minus those for a client whose only booking is cancelled */
export function listActiveCrew(data: ScheduleData): CrewRecord[] {
  return listCrew(data).filter((row) => {
    if (!row.clientName) return true;
    const link = linkToBooking({ bookingRef: null, clientName: row.clientName }, data.bookings);
    return !(link.kind === "linked" && link.booking.status === "cancelled");
  });
}

// Crew rows name the client; a crew row without one belongs to an event only when that date has a single event
function crewFor(event: EventRecord, events: readonly EventRecord[], crew: readonly CrewRecord[]): CrewRecord[] {
  const isOnlyEventThatDay = events.filter((other) => other.date === event.date).length === 1;
  return crew.filter((row) => row.eventDate === event.date && (row.clientName ? nameKey(row.clientName) === nameKey(event.clientName) : isOnlyEventThatDay));
}

/**
 * Shoots going ahead from `from` to `to` inclusive, in date and start order (blueprint 11.3): confirmed, or with no
 * status at all (a booking row with an empty status, or a shoot in an event or job sheet), since a row in the owner's
 * register is a shoot unless it says otherwise. Tentative and cancelled bookings are left out; a "completed" booking
 * dated ahead is still listed, since its date shows it has not happened (often a row copied from a finished booking)
 */
export function listUpcomingEvents(data: ScheduleData, from: CalendarDate, to: CalendarDate): ScheduledEvent[] {
  return listScheduledEvents(data)
    .filter((event) => event.date >= from && event.date <= to && event.bookingStatus !== "tentative")
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? "99:99").localeCompare(b.start ?? "99:99"));
}

export type DateAvailability = { date: CalendarDate; isFree: boolean; events: ScheduledEvent[] };

/** A date is free only when no confirmed, tentative or unlinked event sits on it */
export function checkDateAvailability(data: ScheduleData, date: CalendarDate): DateAvailability {
  const events = listScheduledEvents(data).filter((event) => event.date === date && event.bookingStatus !== "completed");
  return { date, isFree: events.length === 0, events };
}

export type CrewAvailability = { crewName: string; date: CalendarDate; isFree: boolean; assignments: CrewRecord[] };

export function checkCrewAvailability(data: ScheduleData, crewName: string, date: CalendarDate): CrewAvailability {
  const key = nameKey(crewName);
  const assignments = listActiveCrew(data).filter((row) => row.eventDate === date && nameKey(row.crewName) === key);
  return { crewName, date, isFree: assignments.length === 0, assignments };
}

export type Clash =
  | { kind: "booking"; date: CalendarDate; events: ScheduledEvent[] }
  | { kind: "crew"; date: CalendarDate; crewName: string; assignments: CrewRecord[] }
  | { kind: "no_crew"; date: CalendarDate; event: ScheduledEvent };

/** Two bookings on one date, one crew member on two shoots on one date, and shoots with no crew, from `from` on */
export function findClashes(data: ScheduleData, from: CalendarDate): Clash[] {
  const events = listScheduledEvents(data).filter((event) => event.date >= from && event.bookingStatus !== "completed");
  const bookingClashes = [...groupBy(events, (event) => event.date)]
    .filter(([, sameDay]) => new Set(sameDay.map((event) => event.bookingKey)).size > 1)
    .map(([date, sameDay]): Clash => ({ kind: "booking", date, events: sameDay }));

  const eventCountByDate = new Map([...groupBy(events, (event) => event.date)].map(([date, sameDay]) => [date, new Set(sameDay.map((event) => nameKey(event.clientName))).size]));
  const crewClashes = [...groupBy(listActiveCrew(data).filter((row) => row.eventDate >= from), (row) => `${row.eventDate}|${nameKey(row.crewName)}`)]
    .filter(([, rows]) => isCrewDoubleBooked(rows, eventCountByDate.get(rows[0]?.eventDate ?? "") ?? 0))
    .map(([, rows]): Clash => ({ kind: "crew", date: rows[0]?.eventDate ?? "", crewName: rows[0]?.crewName ?? "", assignments: rows }));

  const unstaffed = events.filter((event) => event.crew.length === 0).map((event): Clash => ({ kind: "no_crew", date: event.date, event }));
  return [...bookingClashes, ...crewClashes, ...unstaffed].sort((a, b) => a.date.localeCompare(b.date));
}

// Rows for two named clients clash. Rows with no client name clash only when that day has shoots for more than one client
function isCrewDoubleBooked(rows: readonly CrewRecord[], clientsThatDay: number): boolean {
  const namedClients = new Set(rows.flatMap((row) => (row.clientName ? [nameKey(row.clientName)] : [])));
  if (namedClients.size > 1) return true;
  return rows.some((row) => !row.clientName) && clientsThatDay > 1;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}
