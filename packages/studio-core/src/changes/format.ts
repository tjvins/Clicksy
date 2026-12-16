import { parseStudioDate, parseTimeOfDay, type CalendarDate, type DateFormat } from "../dates";
import { formatRupees, parseAmountToPaise } from "../money";
import { parsePhone } from "../phones";
import { isBlank, type Cell } from "../sheet";
import { parseStatus, STATUS_SETS, type StatusSetName } from "../statuses";

/** What is sent to the sheet for one cell, as typed by the owner (Sheets "user entered" input) */
export type WriteValue = string | number;

const SHEETS_EPOCH_UTC = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// Every text value gets a leading apostrophe: Sheets' user-entered input would otherwise run "=..." as a formula or turn
// "16 Dec", "05/01/2027", "TRUE" or "1e5" into a date, boolean or number by the spreadsheet's locale. With it, Sheets
// stores the text exactly as given and shows it without the apostrophe
export function writeAsText(text: string): string {
  return `'${text}`;
}

// The latest filled cells show how the owner writes now; a cap keeps a long register within the Worker's CPU budget
const STYLE_SAMPLE = 200;

/** The most common key among the column's latest filled cells, first seen winning a tie; null when no cell gives one */
function majority<T>(cells: readonly Cell[], keyOf: (cell: Cell) => T | null): T | null {
  const counts = new Map<string, { key: T; count: number }>();
  for (const cell of cells.filter((entry) => !isBlank(entry)).slice(-STYLE_SAMPLE)) {
    const key = keyOf(cell);
    if (key === null) continue;
    const id = JSON.stringify(key);
    const entry = counts.get(id) ?? { key, count: 0 };
    entry.count += 1;
    counts.set(id, entry);
  }
  let best: { key: T; count: number } | null = null;
  for (const entry of counts.values()) if (!best || entry.count > best.count) best = entry;
  return best?.key ?? null;
}

// Money ------------------------------------------------------------------------------------------------------------

type MoneyStyle = { kind: "number" } | { kind: "text"; prefix: string; grouped: boolean; suffix: string };

function moneyStyleOf(cell: Cell): MoneyStyle | null {
  if (typeof cell === "number") return { kind: "number" };
  if (typeof cell !== "string" || !parseAmountToPaise(cell).ok) return null;
  const text = cell.trim();
  const prefix = /^(₹\s?|rs\.?\s?|inr\s?)/i.exec(text)?.[0] ?? "";
  const suffix = /\/-$/.test(text) ? "/-" : "";
  return { kind: "text", prefix, grouped: text.includes(","), suffix };
}

/** Rupees as the column already writes them: a plain number, or text such as "₹3,45,000" or "Rs. 20000/-" */
export function writeMoney(paise: number, column: readonly Cell[]): WriteValue {
  const style = majority(column, moneyStyleOf) ?? { kind: "number" };
  if (style.kind === "number") return paise / 100;
  const grouped = formatRupees(paise).replace("₹", "");
  return writeAsText(`${style.prefix}${style.grouped ? grouped : grouped.replace(/,/g, "")}${style.suffix}`);
}

// Dates ------------------------------------------------------------------------------------------------------------

type DateStyle =
  | { kind: "serial" }
  | { kind: "text"; order: "DMY" | "MDY" | "YMD"; separator: string; padDay: boolean; month: "pad" | "num" | "Mon" | "MON" | "mon" | "Month"; longYear: boolean };

const ORDERS = ["DMY", "MDY", "YMD"] as const;
const SEPARATORS = ["/", "-", ".", " "];
const MONTH_FORMS = ["pad", "num", "Mon", "MON", "mon", "Month"] as const;

function formatDate(date: CalendarDate, style: Extract<DateStyle, { kind: "text" }>): string {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  const dayText = style.padDay ? String(day).padStart(2, "0") : String(day);
  const monthText = {
    pad: String(month).padStart(2, "0"),
    num: String(month),
    Mon: MONTH_NAMES[month - 1] ?? "",
    MON: (MONTH_NAMES[month - 1] ?? "").toUpperCase(),
    mon: (MONTH_NAMES[month - 1] ?? "").toLowerCase(),
    Month: FULL_MONTH_NAMES[month - 1] ?? "",
  }[style.month];
  const yearText = style.longYear ? String(year) : String(year % 100).padStart(2, "0");
  const parts = style.order === "DMY" ? [dayText, monthText, yearText] : style.order === "MDY" ? [monthText, dayText, yearText] : [yearText, monthText, dayText];
  return parts.join(style.separator);
}

// Every text style that writes this cell back exactly; month names only day first, the only order the reader accepts
function dateStyleOf(cell: Cell, dateFormat: DateFormat): DateStyle | null {
  if (typeof cell === "number") return parseStudioDate(cell, dateFormat).ok ? { kind: "serial" } : null;
  if (typeof cell !== "string") return null;
  const date = parseStudioDate(cell, dateFormat);
  if (!date.ok) return null;
  const text = cell.trim();
  for (const order of ORDERS) {
    for (const separator of SEPARATORS) {
      for (const month of MONTH_FORMS) {
        if (month !== "pad" && month !== "num" && order !== "DMY") continue;
        for (const padDay of [true, false]) {
          for (const longYear of [true, false]) {
            const style = { kind: "text", order, separator, padDay, month, longYear } as const;
            if (formatDate(date.value, style) === text) return style;
          }
        }
      }
    }
  }
  return null;
}

function defaultDateStyle(dateFormat: DateFormat): DateStyle {
  if (dateFormat === "YYYY-MM-DD") return { kind: "text", order: "YMD", separator: "-", padDay: true, month: "pad", longYear: true };
  return { kind: "text", order: dateFormat === "MM/DD/YYYY" ? "MDY" : "DMY", separator: "/", padDay: true, month: "pad", longYear: true };
}

/** A date in the column's majority written form; a column of real date cells gets a date serial */
export function writeDate(date: CalendarDate, column: readonly Cell[], dateFormat: DateFormat): WriteValue {
  const style = majority(column, (cell) => dateStyleOf(cell, dateFormat)) ?? defaultDateStyle(dateFormat);
  if (style.kind === "serial") return Math.round((Date.parse(`${date}T00:00:00Z`) - SHEETS_EPOCH_UTC) / DAY_MS);
  // A two-digit year reads back as 20xx, so other years keep all four digits
  const year = Number(date.slice(0, 4));
  const safeStyle = !style.longYear && (year < 2000 || year > 2099) ? { ...style, longYear: true } : style;
  const text = formatDate(date, safeStyle);
  const readBack = parseStudioDate(text, dateFormat);
  if (!readBack.ok || readBack.value !== date) throw new Error(`date ${date} written as '${text}' does not read back in ${dateFormat}`);
  return writeAsText(text);
}

/** A date as the owner reads it on the confirmation screen, in the tab's own order */
export function showDate(date: CalendarDate, dateFormat: DateFormat): string {
  const style = defaultDateStyle(dateFormat);
  return style.kind === "text" ? formatDate(date, style) : date;
}

// Times, phones, statuses ------------------------------------------------------------------------------------------

/** "HH:MM" as the column writes times: a day fraction for real time cells, "4:30 PM" or "16:30" for text */
export function writeTime(time: string, column: readonly Cell[]): WriteValue {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  const style = majority(column, (cell) => {
    if (typeof cell === "number" && parseTimeOfDay(cell).ok) return "fraction";
    if (typeof cell !== "string" || !parseTimeOfDay(cell).ok) return null;
    if (/pm|am/.test(cell)) return "ampm-lower";
    return /PM|AM/i.test(cell) ? "ampm" : "24h";
  }) ?? "24h";
  if (style === "fraction") return (hour * 60 + minute) / (24 * 60);
  const minuteText = String(minute).padStart(2, "0");
  if (style === "24h") return writeAsText(`${String(hour).padStart(2, "0")}:${minuteText}`);
  const meridiem = hour < 12 ? "AM" : "PM";
  return writeAsText(`${hour % 12 === 0 ? 12 : hour % 12}:${minuteText} ${style === "ampm-lower" ? meridiem.toLowerCase() : meridiem}`);
}

/** An E.164 phone as the column writes phones: ten digits for an Indian mobile when the column holds them so, else "+91..." as text */
export function writePhone(phone: string, column: readonly Cell[]): WriteValue {
  const national = phone.startsWith("+91") ? phone.slice(3) : null;
  const style = majority(column, (cell) => {
    if (!parsePhone(cell).ok) return null;
    if (typeof cell === "number") return "number";
    return /^\d{10}$/.test(cell as string) ? "digits" : "international";
  }) ?? "international";
  if (national !== null && style === "number") return Number(national);
  if (national !== null && style === "digits") return writeAsText(national);
  return writeAsText(phone);
}

/**
 * The owner's own word for a status meaning: the way the column already writes it ("Pending", not "tentative"),
 * else a word confirmed in the mapping, else the first built-in word, capitalised like the column
 */
export function writeStatus(meaning: string, setName: StatusSetName, column: readonly Cell[], ownerWords: Readonly<Record<string, string>> = {}): string {
  const written = majority(column, (cell) => {
    if (typeof cell !== "string") return null;
    const read = parseStatus(cell, setName, ownerWords);
    return read.ok && read.value === meaning ? cell.trim() : null;
  });
  if (written !== null) return writeAsText(written);
  const owned = Object.entries(ownerWords).find(([, value]) => value === meaning)?.[0];
  const builtIn = (STATUS_SETS[setName] as Record<string, readonly string[]>)[meaning]?.[0];
  const word = owned ?? builtIn;
  if (word === undefined) throw new Error(`${meaning} is not a ${setName} status`);
  const isCapitalised = majority(column, (cell) => (typeof cell === "string" ? /^[A-Z]/.test(cell.trim()) : null)) ?? true;
  return writeAsText(isCapitalised ? word.charAt(0).toUpperCase() + word.slice(1) : word);
}
