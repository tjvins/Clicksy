import { describeCell, failed, parsed, type Cell, type ParseResult } from "./sheet";

export const DATE_FORMATS = ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

/** Calendar date as `YYYY-MM-DD`, with no time zone: the studio's local date */
export type CalendarDate = string;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SHEETS_EPOCH_UTC = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;
// 31 Dec 9999; larger serials are not dates (often a phone number in the wrong column)
const MAX_SERIAL = 2_958_465;

// Numeric dates follow the tab's declared format, except year-first ones; month-name dates ("5 Jan 2026", "05-Jan-26") are read in any tab
export function parseStudioDate(cell: Cell, format: DateFormat): ParseResult<CalendarDate> {
  if (typeof cell === "number") return dateFromSerial(cell);
  if (typeof cell !== "string") return failed(`${describeCell(cell)} is not a date`);
  const text = cell.trim().toLowerCase();

  const named = /^(\d{1,2})[\s\-/.]+([a-z]{3,9})[\s\-/.,]+(\d{2}|\d{4})$/.exec(text);
  if (named) {
    const [, day, monthName = "", year] = named;
    return buildDate(Number(year), MONTHS.indexOf(monthName.slice(0, 3)) + 1, Number(day), cell);
  }

  const parts = /^(\d{1,4})[/\-.](\d{1,2})[/\-.](\d{1,4})$/.exec(text);
  if (!parts) return failed(`${describeCell(cell)} is not a date in ${format}`);
  const [a, b, c] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  // A four-digit first part can only be a year, so a typed "2026-12-17" reads the same in any tab
  if (format === "YYYY-MM-DD" || (parts[1] ?? "").length === 4) return buildDate(a, b, c, cell);
  const declared = format === "MM/DD/YYYY" ? buildDate(c, a, b, cell) : buildDate(c, b, a, cell);
  if (declared.ok) return declared;
  // "12/17/2026" in a day-first tab has only one possible reading, so use it rather than drop the row. A date
  // with both parts 12 or under is never swapped: it follows the declared format, as before
  const swapped = format === "MM/DD/YYYY" ? buildDate(c, b, a, cell) : buildDate(c, a, b, cell);
  return swapped.ok ? swapped : declared;
}

function dateFromSerial(serial: number): ParseResult<CalendarDate> {
  if (!Number.isFinite(serial) || serial < 1 || serial > MAX_SERIAL) return failed(`${serial} is not a date`);
  return parsed(new Date(SHEETS_EPOCH_UTC + Math.floor(serial) * DAY_MS).toISOString().slice(0, 10));
}

function buildDate(rawYear: number, month: number, day: number, cell: Cell): ParseResult<CalendarDate> {
  const year = rawYear < 100 ? 2000 + rawYear : rawYear;
  const date = new Date(Date.UTC(year, month - 1, day));
  const isRealDate = month >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  if (!isRealDate || year < 1900) return failed(`${describeCell(cell)} is not a real calendar date`);
  return parsed(date.toISOString().slice(0, 10));
}

/** Time of day as `HH:MM` (24 hour) */
export function parseTimeOfDay(cell: Cell): ParseResult<string> {
  if (typeof cell === "number" && cell >= 0 && cell < 1) {
    const minutes = Math.min(Math.round(cell * 24 * 60), 24 * 60 - 1);
    return parsed(formatTime(Math.floor(minutes / 60), minutes % 60));
  }
  if (typeof cell !== "string") return failed(`${describeCell(cell)} is not a time`);
  const match = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/.exec(cell.trim().toLowerCase());
  if (!match) return failed(`${describeCell(cell)} is not a time`);
  const [, rawHour, rawMinute = "0", meridiem] = match;
  let hour = Number(rawHour);
  const minute = Number(rawMinute);
  if (meridiem && (hour < 1 || hour > 12)) return failed(`${describeCell(cell)} is not a time`);
  if (meridiem === "pm" && hour !== 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  if (!meridiem && match[2] === undefined) return failed(`${describeCell(cell)} needs minutes or am/pm`);
  if (hour > 23 || minute > 59) return failed(`${describeCell(cell)} is not a time`);
  return parsed(formatTime(hour, minute));
}

function formatTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** The calendar date at `now` in the studio's IANA time zone, so "today" never follows the server's clock zone */
export function todayInTimeZone(timeZone: string, now: Date): CalendarDate {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function addDays(date: CalendarDate, days: number): CalendarDate {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}
