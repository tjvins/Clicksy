import { addDays, type CalendarDate } from "../dates";

function splitDate(date: CalendarDate): [number, number, number] {
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  return [year, month, day];
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** `day` of the month `monthOffset` months after `year-month`, falling to the month's last day when it has fewer days */
function clampedDate(year: number, month: number, monthOffset: number, day: number): CalendarDate {
  const index = year * 12 + (month - 1) + monthOffset;
  const targetYear = Math.floor(index / 12);
  const targetMonth = (index % 12) + 1;
  const targetDay = Math.min(day, daysInMonth(targetYear, targetMonth));
  return `${targetYear}-${String(targetMonth).padStart(2, "0")}-${String(targetDay).padStart(2, "0")}`;
}

/** The same day `months` later; 31 Jan plus one month is 28 or 29 Feb */
export function addMonths(date: CalendarDate, months: number): CalendarDate {
  const [year, month, day] = splitDate(date);
  return clampedDate(year, month, months, day);
}

export function dayOfMonth(date: CalendarDate): number {
  return splitDate(date)[2];
}

/** The first day of the month counted from `resetDay` that holds `today`, and the day the next one starts */
export function monthPeriod(resetDay: number, today: CalendarDate): { start: CalendarDate; nextReset: CalendarDate } {
  const [year, month] = splitDate(today);
  const thisMonth = clampedDate(year, month, 0, resetDay);
  const start = today >= thisMonth ? thisMonth : clampedDate(year, month, -1, resetDay);
  const [startYear, startMonth] = splitDate(start);
  return { start, nextReset: clampedDate(startYear, startMonth, 1, resetDay) };
}

export { addDays };
