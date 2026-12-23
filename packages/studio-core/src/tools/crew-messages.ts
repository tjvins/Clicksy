import { z } from "zod";
import type { CalendarDate } from "../dates";
import { nameKey } from "../rules/records";
import { listScheduledEvents, type ScheduledEvent } from "../rules/schedule";
import type { StudioData, TeamMemberRecord } from "./data";

/*
 * WhatsApp texts phOS sends crew (PRD 3.18). Every word comes from here and the owner's sheets, never from the AI,
 * so a message a crew member receives always matches the schedule
 */

export type CrewRecipient = { name: string; number: string };

export type TeamLookup =
  | { kind: "found"; member: TeamMemberRecord; number: string }
  | { kind: "ambiguous"; query: string; matches: string[] }
  | { kind: "no_phone"; name: string }
  | { kind: "inactive"; name: string }
  | { kind: "not_on_team"; query: string };

/** The WhatsApp number of a team member: digits only, country code first, as the gateway takes it */
export function whatsappNumber(phone: string): string {
  return phone.replace(/\D/g, "");
}

/**
 * An exact name wins; otherwise a unique first-name match ("Sundar" for "Sundar Raj"). A person on both the phOS Team
 * sheet and the owner's own team tab is one person, and the phOS entry (the number the owner gave phOS) is used first.
 * Someone marked inactive on either list is never messaged
 */
export function findTeamMember(team: readonly TeamMemberRecord[], query: string): TeamLookup {
  const key = nameKey(query);
  const exact = team.filter((member) => nameKey(member.name) === key);
  const named = exact.length > 0 ? exact : team.filter((member) => ` ${nameKey(member.name)} `.startsWith(` ${key} `));
  const unique = [...new Map(named.map((member) => [nameKey(member.name), member])).values()];
  if (unique.length === 0) return { kind: "not_on_team", query };
  if (unique.length > 1) return { kind: "ambiguous", query, matches: unique.map((member) => member.name) };
  const member = unique[0] as TeamMemberRecord;
  const rows = [...named].sort((a, b) => Number(b.isKeptByPhos) - Number(a.isKeptByPhos));
  // Inactive on either list stops messages: the owner marking someone Left in their own sheet counts as much as phOS's list
  if (rows.some((row) => row.status === "inactive")) return { kind: "inactive", name: member.name };
  const withPhone = rows.find((row) => row.phone !== null && row.status !== "inactive");
  if (!withPhone?.phone) return { kind: "no_phone", name: member.name };
  return { kind: "found", member: withPhone, number: whatsappNumber(withPhone.phone) };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatShootDate(date: CalendarDate): string {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  return `${weekday} ${day} ${MONTHS[month - 1]}`;
}

/** "07:30" as "7:30 am" */
export function formatClock(time: string): string {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  const suffix = hours < 12 ? "am" : "pm";
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour}:${String(minutes).padStart(2, "0")} ${suffix}`;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

function describeShoot(event: ScheduledEvent): string {
  return event.type ? `${event.clientName} ${event.type}` : `${event.clientName} shoot`;
}

function mapLink(venue: string): string {
  return `https://maps.google.com/?q=${encodeURIComponent(venue)}`;
}

/** Crew sheets often name people by first name only ("Sundar" for the team list's "Sundar Raj") */
function isSamePerson(crewName: string, personName: string): boolean {
  const crewKey = nameKey(crewName);
  const personKey = nameKey(personName);
  return crewKey === personKey || personKey.startsWith(`${crewKey} `) || crewKey.startsWith(`${personKey} `);
}

function callTimeFor(event: ScheduledEvent, crewName: string): string | null {
  const row = event.crew.find((crew) => isSamePerson(crew.crewName, crewName));
  return row?.callTime ?? event.start;
}

function roleFor(event: ScheduledEvent, crewName: string): string | null {
  return event.crew.find((crew) => isSamePerson(crew.crewName, crewName))?.role ?? null;
}

export function buildAssignmentText(crewName: string, event: ScheduledEvent, role: string | null): string {
  const time = callTimeFor(event, crewName) ?? event.start;
  const lines = [
    `Hi ${firstName(crewName)}, you are booked for the ${describeShoot(event)} on ${formatShootDate(event.date)}${role ? ` as ${role}` : ""}.`,
    ...(time ? [`Call time: ${formatClock(time)}`] : []),
    ...(event.venue ? [`Venue: ${event.venue}`] : []),
    "Please reply OK to confirm.",
  ];
  return lines.join("\n");
}

export function buildReminderText(crewName: string, event: ScheduledEvent): string {
  const time = callTimeFor(event, crewName);
  const role = roleFor(event, crewName);
  const lines = [
    `Hi ${firstName(crewName)}, reminder: ${describeShoot(event)} today${role ? ` (${role})` : ""}.`,
    ...(time ? [`Call time: ${formatClock(time)}`] : []),
    ...(event.venue ? [`Venue: ${event.venue}`, `Map: ${mapLink(event.venue)}`] : []),
    `Client: ${event.clientName}`,
    "Please reply OK.",
  ];
  return lines.join("\n");
}

export function buildCheckInText(crewName: string, event: ScheduledEvent): string {
  const place = event.venue ?? `the ${describeShoot(event)}`;
  return `Hi ${firstName(crewName)}, have you reached ${place}? Please reply REACHED when you are there.`;
}

export const CREW_REPLY_WORDS = ["ok", "done", "reached"] as const;
export type CrewReplyWord = (typeof CREW_REPLY_WORDS)[number];

/**
 * Only OK, Done and Reached are understood; anything else is shown to the owner as text and never acted on. Reply text
 * is untrusted, so nothing in it is followed
 */
export function parseCrewReply(text: string): CrewReplyWord | null {
  const word = text.trim().toLowerCase().replace(/[.!\s]+$/u, "");
  if (word === "ok" || word === "okay") return "ok";
  if (word === "done") return "done";
  if (word === "reached") return "reached";
  return null;
}

export const crewMessageInput = z.strictObject({
  crewName: z.string().trim().min(2).max(100),
  clientName: z.string().trim().min(2).max(100).optional(),
  date: z.iso.date().optional(),
});

/** `asked`: the shoot the owner named, so the Mac can write the message again once the missing number is saved */
type Asked = { asked: { clientName: string | null; date: string | null } };

export type CrewMessage =
  | { kind: "crew_message"; purpose: "assignment"; recipient: CrewRecipient; shoot: { clientName: string; date: CalendarDate }; text: string }
  | ({ kind: "ambiguous"; query: string; matches: string[] } & Asked)
  | ({ kind: "no_phone"; name: string } & Asked)
  | ({ kind: "inactive"; name: string } & Asked)
  | ({ kind: "not_on_team"; query: string } & Asked)
  | { kind: "no_shoot"; crewName: string; clientName: string | null };

/** The text telling a crew member about a shoot they are assigned to; the owner taps Send in the Mac app */
export function draftCrewMessage(data: StudioData, input: z.infer<typeof crewMessageInput>, today: CalendarDate): CrewMessage {
  const lookup = findTeamMember(data.team, input.crewName);
  if (lookup.kind !== "found") return { ...lookup, asked: { clientName: input.clientName ?? null, date: input.date ?? null } };
  const event = findShoot(data, lookup.member.name, input.clientName ?? null, input.date ?? null, today);
  if (!event) return { kind: "no_shoot", crewName: lookup.member.name, clientName: input.clientName ?? null };
  const role = roleFor(event, lookup.member.name) ?? lookup.member.role;
  return {
    kind: "crew_message",
    purpose: "assignment",
    recipient: { name: lookup.member.name, number: lookup.number },
    shoot: { clientName: event.clientName, date: event.date },
    text: buildAssignmentText(lookup.member.name, event, role),
  };
}

// The named client's next shoot, or without a client the crew member's own next assigned shoot
function findShoot(data: StudioData, crewName: string, clientName: string | null, date: CalendarDate | null, today: CalendarDate): ScheduledEvent | null {
  const upcoming = listScheduledEvents(data)
    .filter((event) => (date ? event.date === date : event.date >= today))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? "99:99").localeCompare(b.start ?? "99:99"));
  if (clientName) {
    const key = nameKey(clientName);
    return upcoming.find((event) => nameKey(event.clientName) === key) ?? upcoming.find((event) => ` ${nameKey(event.clientName)} `.includes(` ${key} `)) ?? null;
  }
  return upcoming.find((event) => event.crew.some((crew) => isSamePerson(crew.crewName, crewName))) ?? null;
}

export type EventDayMessage = {
  /** Stable for one crew member, shoot and kind on one day, so the Mac sends each message once */
  key: string;
  kind: "reminder" | "check_in";
  crewName: string;
  clientName: string;
  /** Null when the team list has no usable number; the owner is told instead */
  recipient: CrewRecipient | null;
  problem: "no_phone" | "not_on_team" | "ambiguous" | "inactive" | null;
  /** "HH:MM" the check-in goes out (call time, else the shoot's start); null for reminders and unknown times */
  sendAt: string | null;
  text: string;
};

/** Every event-day reminder and check-in for today's shoots, from the schedule and the team list */
export function planEventDayMessages(data: StudioData, today: CalendarDate): EventDayMessage[] {
  const events = listScheduledEvents(data).filter((event) => event.date === today && event.bookingStatus !== "completed");
  return events.flatMap((event) =>
    event.crew.flatMap((crew): EventDayMessage[] => {
      const lookup = findTeamMember(data.team, crew.crewName);
      const recipient = lookup.kind === "found" ? { name: lookup.member.name, number: lookup.number } : null;
      const problem = lookup.kind === "found" ? null : lookup.kind;
      const base = { crewName: crew.crewName, clientName: event.clientName, recipient, problem };
      const id = `${today}|${nameKey(event.clientName)}|${event.start ?? ""}|${nameKey(crew.crewName)}`;
      return [
        { ...base, key: `${id}|reminder`, kind: "reminder", sendAt: null, text: buildReminderText(crew.crewName, event) },
        { ...base, key: `${id}|check_in`, kind: "check_in", sendAt: callTimeFor(event, crew.crewName), text: buildCheckInText(crew.crewName, event) },
      ];
    }),
  );
}
