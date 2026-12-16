import { describeCell, failed, parsed, type Cell, type ParseResult } from "./sheet";

// Studio status words mapped to the canonical values business rules use; unknown words are rejected, never guessed
export const STATUS_SETS = {
  payment: {
    received: ["received", "paid", "cleared", "done", "success", "successful", "credited", "completed"],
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
  task: {
    open: ["open", "pending", "todo", "to do", "not done", "in progress"],
    done: ["done", "completed", "complete", "closed", "finished"],
  },
} as const;

export type StatusSetName = keyof typeof STATUS_SETS;

export function normaliseStatusWord(word: string): string {
  return word.toLowerCase().replace(/[-_]+/g, " ").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
}

// Sheets checkbox cells arrive as booleans; they read as "yes" and "no"
export function parseStatus(cell: Cell, setName: StatusSetName): ParseResult<string> {
  if (typeof cell === "boolean") return parseStatus(cell ? "yes" : "no", setName);
  if (typeof cell !== "string") return failed(`${describeCell(cell)} is not a ${setName} status`);
  const word = normaliseStatusWord(cell);
  const entry = Object.entries(STATUS_SETS[setName]).find(([, words]) => (words as readonly string[]).includes(word));
  if (!entry) return failed(`${describeCell(cell)} is not a known ${setName} status`);
  return parsed(entry[0]);
}
