import { z } from "zod";
import type { CalendarDate } from "../dates";
import { formatRupees } from "../money";
import { calculateBalances } from "../rules/payments";
import { listOpenProjects } from "../rules/pipeline";
import { nameKey, type EnquiryRecord } from "../rules/records";
import { listScheduledEvents } from "../rules/schedule";
import { searchClients, type ClientMatch } from "./clients";
import type { StudioData } from "./data";

export const DRAFT_PURPOSES = ["payment_reminder", "shoot_reminder", "selection_reminder", "approval_reminder", "quote_followup"] as const;
export type DraftPurpose = (typeof DRAFT_PURPOSES)[number];

export const draftInput = z.strictObject({ purpose: z.enum(DRAFT_PURPOSES), clientName: z.string().trim().min(2).max(100) });

type Recipient = { name: string; phone: string | null };
export type Draft =
  | { kind: "draft"; purpose: DraftPurpose; recipient: Recipient; text: string }
  | { kind: "nothing_to_send"; purpose: DraftPurpose; recipient: Recipient; reason: string }
  | { kind: "ambiguous"; query: string; matches: Recipient[] }
  | { kind: "not_found"; query: string };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatDate(date: CalendarDate): string {
  const [year, month, day] = date.split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/**
 * Copy-ready text the owner sends themselves (PRD 3.9); phOS never sends it. Figures come from the same rules as
 * the payment tools, so the AI only relays the text and never writes an amount itself
 */
export function draftMessage(data: StudioData, input: z.infer<typeof draftInput>, today: CalendarDate): Draft {
  if (input.purpose === "quote_followup") return draftQuoteFollowUp(data.enquiries, input.clientName);
  const search = searchClients(data, input.clientName);
  if (search.kind === "not_found") return search;
  if (search.kind === "ambiguous") return { kind: "ambiguous", query: search.query, matches: search.matches.map(toRecipient) };
  const recipient = toRecipient(search.client);
  const draft = DRAFTERS[input.purpose](data, recipient, today);
  return "text" in draft ? { kind: "draft", purpose: input.purpose, recipient, text: draft.text } : { kind: "nothing_to_send", purpose: input.purpose, recipient, reason: draft.reason };
}

function toRecipient(client: ClientMatch): Recipient {
  return { name: client.name, phone: client.phone };
}

type DraftText = { text: string } | { reason: string };

const DRAFTERS: Record<Exclude<DraftPurpose, "quote_followup">, (data: StudioData, recipient: Recipient, today: CalendarDate) => DraftText> = {
  payment_reminder: draftPaymentReminder,
  shoot_reminder: draftShootReminder,
  selection_reminder: (data, recipient) => {
    const waiting = openProjectsFor(data, recipient).some((project) => project.selection !== null && project.selection !== "done");
    if (!waiting) return { reason: "no open project is waiting for this client's photo selection" };
    return { text: `Hi ${firstName(recipient.name)}, hope you are well. Whenever you are ready, please send us your photo selection so we can start on your album. Thank you!` };
  },
  approval_reminder: (data, recipient) => {
    const waiting = openProjectsFor(data, recipient).some((project) => project.approval === "waiting_approval");
    if (!waiting) return { reason: "no open project is waiting for this client's approval" };
    return { text: `Hi ${firstName(recipient.name)}, hope you are well. Please take a look at the album design we shared and let us know if you approve it or would like any changes. Thank you!` };
  },
};

function draftPaymentReminder(data: StudioData, recipient: Recipient, today: CalendarDate): DraftText {
  const balances = calculateBalances(data, today);
  if (balances.kind !== "ok") return { reason: balances.reason };
  const key = nameKey(recipient.name);
  const rows = balances.bookings.filter((row) => nameKey(row.clientName) === key);
  if (rows.some((row) => row.balance === null)) return { reason: "a booking for this client has no package value, so the balance is unknown" };
  const pending = rows.reduce((sum, row) => sum + Math.max(row.balance ?? 0, 0), 0);
  if (pending === 0) return { reason: "this client has no balance to collect" };
  const overdue = rows.reduce((sum, row) => sum + (row.overdue ?? 0), 0);
  const refs = rows.filter((row) => (row.balance ?? 0) > 0).flatMap((row) => (row.bookingRef ? [row.bookingRef] : []));
  const booking = refs.length > 0 ? ` (${refs.join(", ")})` : "";
  const overdueLine = overdue > 0 ? ` Of this, ${formatRupees(overdue)} is past its due date.` : "";
  return { text: `Hi ${firstName(recipient.name)}, hope you are well. This is a gentle reminder that ${formatRupees(pending)} is pending for your booking${booking}.${overdueLine} Please let us know when we can expect the payment. Thank you!` };
}

function draftShootReminder(data: StudioData, recipient: Recipient, today: CalendarDate): DraftText {
  const key = nameKey(recipient.name);
  const next = listScheduledEvents(data)
    .filter((event) => event.date >= today && nameKey(event.clientName) === key && event.bookingStatus !== "completed")
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? "99:99").localeCompare(b.start ?? "99:99"))[0];
  if (!next) return { reason: "this client has no upcoming shoot" };
  const time = next.start ? ` at ${next.start}` : "";
  const venue = next.venue ? `, ${next.venue}` : "";
  return { text: `Hi ${firstName(recipient.name)}, a quick reminder about your shoot on ${formatDate(next.date)}${time}${venue}. We are looking forward to it. Please call us if anything changes.` };
}

function openProjectsFor(data: StudioData, recipient: Recipient) {
  const key = nameKey(recipient.name);
  return listOpenProjects(data.projects).filter((project) => nameKey(project.clientName) === key);
}

function draftQuoteFollowUp(enquiries: readonly EnquiryRecord[], query: string): Draft {
  const key = nameKey(query);
  const exact = enquiries.filter((row) => row.status === "quoted" && nameKey(row.name) === key);
  const matches = exact.length > 0 ? exact : enquiries.filter((row) => row.status === "quoted" && ` ${nameKey(row.name)} `.includes(` ${key}`));
  if (matches.length === 0) return { kind: "not_found", query };
  if (matches.length > 1) return { kind: "ambiguous", query, matches: matches.map((row) => ({ name: row.name, phone: row.phone })) };
  const enquiry = matches[0] as EnquiryRecord;
  const recipient = { name: enquiry.name, phone: enquiry.phone };
  const quote = enquiry.quoteAmount === null ? "our quote" : `our quote of ${formatRupees(enquiry.quoteAmount)}`;
  const event = enquiry.eventDate ? ` for your event on ${formatDate(enquiry.eventDate)}` : "";
  return { kind: "draft", purpose: "quote_followup", recipient, text: `Hi ${firstName(enquiry.name)}, following up on ${quote}${event}. Happy to answer any questions or adjust the package. Shall we block the date for you?` };
}
