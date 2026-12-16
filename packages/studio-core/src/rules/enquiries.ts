import type { CalendarDate } from "../dates";
import type { EnquiryRecord } from "./records";

const CLOSED_ENQUIRY: ReadonlySet<EnquiryRecord["status"]> = new Set(["won", "lost"]);

function isOpenEnquiry(enquiry: EnquiryRecord): boolean {
  return !CLOSED_ENQUIRY.has(enquiry.status);
}

/** Open enquiries with no quote amount and not marked quoted */
export function findEnquiriesWithoutQuote(enquiries: readonly EnquiryRecord[]): EnquiryRecord[] {
  return enquiries.filter((enquiry) => isOpenEnquiry(enquiry) && enquiry.quoteAmount === null && enquiry.status !== "quoted");
}

/** Open, quoted enquiries whose follow-up date is today or earlier */
export function findQuoteFollowUps(enquiries: readonly EnquiryRecord[], today: CalendarDate): EnquiryRecord[] {
  const isQuoted = (enquiry: EnquiryRecord) => enquiry.quoteAmount !== null || enquiry.status === "quoted" || enquiry.status === "following_up";
  return enquiries
    .filter((enquiry) => isOpenEnquiry(enquiry) && isQuoted(enquiry) && enquiry.followUpDate !== null && enquiry.followUpDate <= today)
    .sort((a, b) => (a.followUpDate ?? "").localeCompare(b.followUpDate ?? ""));
}

/** Every enquiry for that event date, closed ones included with their status, so "who asked about the 20th" is complete */
export function findEnquiriesForDate(enquiries: readonly EnquiryRecord[], date: CalendarDate): EnquiryRecord[] {
  return enquiries.filter((enquiry) => enquiry.eventDate === date);
}
