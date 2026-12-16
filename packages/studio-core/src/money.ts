import { describeCell, failed, parsed, type Cell, type ParseResult } from "./sheet";

const MULTIPLIERS: Record<string, number> = { "": 1, k: 1_000, l: 1_00_000, lac: 1_00_000, lakh: 1_00_000, lakhs: 1_00_000, cr: 1_00_00_000, crore: 1_00_00_000 };

const AMOUNT_TEXT = /^(-)?(\d+)(?:\.(\d+))?\s*(k|l|lac|lakh|lakhs|cr|crore)?$/;

// Amounts become integer paise. Text like "₹3,45,000", "Rs. 20,000/-", "3.5 lakh" and "(5,000)" for refunds is accepted
export function parseAmountToPaise(cell: Cell): ParseResult<number> {
  if (typeof cell === "number") return paiseFromNumber(cell);
  if (typeof cell !== "string") return failed(`${describeCell(cell)} is not an amount`);

  let text = cell.trim().toLowerCase();
  const isBracketed = /^\(.*\)$/.test(text);
  if (isBracketed) text = `-${text.slice(1, -1)}`;
  text = text.replace(/₹|inr|rs\.?|\/-|,|\s+(?=\d)/g, "").trim();

  const match = AMOUNT_TEXT.exec(text);
  if (!match) return failed(`${describeCell(cell)} is not an amount`);
  const [, minus, whole = "0", fraction = "", unit = ""] = match;
  const paiseScale = (MULTIPLIERS[unit] ?? 1) * 100;
  const fractionDenominator = 10 ** fraction.length;
  const fractionPaise = (Number(fraction || "0") * paiseScale) / fractionDenominator;
  if (!Number.isInteger(fractionPaise)) return failed(`${describeCell(cell)} has more precision than one paisa`);

  const paise = Number(whole) * paiseScale + fractionPaise;
  if (!Number.isSafeInteger(paise)) return failed(`${describeCell(cell)} is too large`);
  return parsed(minus ? -paise : paise);
}

function paiseFromNumber(rupees: number): ParseResult<number> {
  const paise = Math.round(rupees * 100);
  if (!Number.isSafeInteger(paise)) return failed(`${rupees} is not a usable amount`);
  // The tolerance absorbs binary float noise (1234.56 * 100 = 123455.99999999999), not real fractions of a paisa
  if (Math.abs(rupees * 100 - paise) > 1e-6) return failed(`${rupees} has more precision than one paisa`);
  return parsed(paise);
}
