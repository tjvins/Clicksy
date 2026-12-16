import { describeCell, failed, parsed, type Cell, type ParseResult } from "./sheet";

// Indian mobile numbers in E.164 (+91 and ten digits starting 6-9); landlines and foreign numbers are kept as written with a + prefix
export function parsePhone(cell: Cell): ParseResult<string> {
  const raw = typeof cell === "number" ? String(cell) : typeof cell === "string" ? cell : "";
  const hasPlus = raw.trim().startsWith("+");
  const digits = raw.replace(/\D/g, "");
  if (hasPlus && !digits.startsWith("91") && digits.length >= 8 && digits.length <= 15) return parsed(`+${digits}`);

  const national = digits.replace(/^(?:0091|91(?=\d{10}$)|0(?=\d{10}$))/, "");
  if (/^[6-9]\d{9}$/.test(national)) return parsed(`+91${national}`);
  return failed(`${describeCell(cell)} is not a phone number`);
}
