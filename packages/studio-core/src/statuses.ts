import { describeCell, failed, parsed, type Cell, type ParseResult } from "./sheet";

// Studio status words mapped to the canonical values business rules use; unknown words are rejected, never guessed
export const STATUS_SETS = {
  payment: {
    // A part payment is money that arrived (owner decision, S1 2026-12-16); the booking balance shows what is left
    received: ["received", "paid", "cleared", "done", "success", "successful", "credited", "completed", "partial", "partially paid", "part paid", "part payment"],
    pending: ["pending", "due", "unpaid", "awaiting", "not paid"],
    failed: ["failed", "bounced", "declined", "rejected"],
    reversed: ["reversed", "chargeback", "charge back", "charged back"],
    refunded: ["refunded", "refund"],
  },
  booking: {
    confirmed: ["confirmed", "booked", "active"],
    tentative: ["tentative", "hold", "on hold", "pencilled", "penciled", "blocked"],
    cancelled: ["cancelled", "canceled", "called off"],
    completed: ["completed", "done", "finished", "delivered"],
  },
  enquiry: {
    new: ["new", "open", "enquiry", "inquiry", "fresh"],
    quoted: ["quoted", "quote sent", "quotation sent"],
    following_up: ["follow up", "followup", "following up", "pending", "call back"],
    won: ["won", "booked", "converted", "confirmed"],
    lost: ["lost", "not interested", "cancelled", "canceled", "dropped"],
  },
  stage: {
    not_started: ["not started", "pending", "todo", "to do", "yet to start", "no"],
    in_progress: ["in progress", "ongoing", "wip", "started", "working", "running"],
    waiting_approval: ["waiting approval", "awaiting approval", "sent for approval", "with client", "waiting for approval"],
    done: ["done", "completed", "complete", "finished", "approved", "delivered", "yes"],
  },
  // A team member who left stays on the list, marked inactive, so phOS never messages them (M22)
  team: {
    active: ["active", "yes", "working", "current"],
    inactive: ["inactive", "left", "no", "not working", "former", "resigned", "stopped"],
  },
  task: {
    open: ["open", "pending", "todo", "to do", "not done", "in progress"],
    done: ["done", "completed", "complete", "closed", "finished"],
  },
} as const;

export type StatusSetName = keyof typeof STATUS_SETS;

export function normaliseStatusWord(word: string): string {
  return word.toLowerCase().replace(/[-_]+/g, " ").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
}

// Sheets checkbox cells arrive as booleans; they read as "yes" and "no". The owner's confirmed words (from the mapping)
// are checked first, so a studio's own vocabulary wins over the built-in one
export function parseStatus(cell: Cell, setName: StatusSetName, ownerWords: Readonly<Record<string, string>> = {}): ParseResult<string> {
  if (typeof cell === "boolean") return parseStatus(cell ? "yes" : "no", setName, ownerWords);
  if (typeof cell !== "string") return failed(`${describeCell(cell)} is not a ${setName} status`);
  const word = normaliseStatusWord(cell);
  const owned = Object.hasOwn(ownerWords, word) ? ownerWords[word] : undefined;
  if (owned !== undefined) return parsed(owned);
  const entry = Object.entries(STATUS_SETS[setName]).find(([, words]) => (words as readonly string[]).includes(word));
  if (entry) return parsed(entry[0]);
  const phrased = setName === "payment" ? undefined : meaningInPhrase(word, setName);
  return phrased ? parsed(phrased) : failed(`${describeCell(cell)} is not a known ${setName} status`);
}

// "Cancelled by client" or "booking confirmed" hold a known word; used only when every word found means the same thing.
// Never for payments, where a wrong reading moves money
function meaningInPhrase(phrase: string, setName: StatusSetName): string | undefined {
  const padded = ` ${phrase} `;
  const meanings = new Set(Object.entries(STATUS_SETS[setName])
    .filter(([, words]) => (words as readonly string[]).some((known) => padded.includes(` ${known} `)))
    .map(([meaning]) => meaning));
  return meanings.size === 1 ? [...meanings][0] : undefined;
}
