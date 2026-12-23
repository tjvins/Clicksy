import type { StatusSetName } from "./statuses";

export type FieldType = "text" | "money" | "date" | "time" | "phone" | "email" | { status: StatusSetName };

export type FieldSpec = { type: FieldType; required: boolean; synonyms: readonly string[] };

const text = (required: boolean, ...synonyms: string[]): FieldSpec => ({ type: "text", required, synonyms });
const money = (required: boolean, ...synonyms: string[]): FieldSpec => ({ type: "money", required, synonyms });
const date = (required: boolean, ...synonyms: string[]): FieldSpec => ({ type: "date", required, synonyms });
const time = (...synonyms: string[]): FieldSpec => ({ type: "time", required: false, synonyms });
const status = (set: StatusSetName, ...synonyms: string[]): FieldSpec => ({ type: { status: set }, required: false, synonyms });
const phone = (): FieldSpec => ({ type: "phone", required: false, synonyms: ["phone", "mobile", "contact", "contact number", "phone number", "mobile number", "whatsapp", "cell"] });
const email = (): FieldSpec => ({ type: "email", required: false, synonyms: ["email", "email id", "mail", "e mail"] });

const clientName = (required: boolean) => text(required, "client", "client name", "customer", "customer name", "name", "couple", "party name");
const bookingRef = () => text(false, "booking id", "booking ref", "booking no", "booking number", "ref", "reference id", "job id", "order id");
const stage = (...synonyms: string[]) => status("stage", ...synonyms);
// Who shoots it, named on the booking or shoot row itself; a cell may hold several names
const crewColumns = () => ({
  photographer: text(false, "photographer", "photographers", "lead photographer", "main photographer", "candid photographer"),
  videographer: text(false, "videographer", "videographers", "cinematographer", "video crew"),
  crewNames: text(false, "crew", "team", "staff", "assigned crew", "assigned to", "team members"),
});

// Entity fields from ARCHITECTURE section 3.2; synonyms are lowercase header words studios use
export const ENTITY_FIELDS = {
  Client: {
    name: clientName(true),
    phone: phone(),
    email: email(),
    externalRef: text(false, "client id", "customer id", "client code"),
  },
  Booking: {
    bookingRef: bookingRef(),
    clientName: clientName(true),
    packageValue: money(false, "package", "package value", "package amount", "total", "total amount", "deal value", "contract value", "price"),
    // The owner's own running figures on the booking row; when present they are the truth for that booking (S1 decision)
    amountPaid: money(false, "advance", "advance amount", "advance paid", "advance received", "total paid", "paid so far"),
    balanceDue: money(false, "balance", "balance amount", "balance due", "pending amount", "outstanding", "amount due"),
    status: status("booking", "status", "booking status"),
    eventType: text(false, "event", "event type", "function", "occasion", "type"),
    eventDate: date(false, "event date", "date", "shoot date", "function date", "wedding date"),
    // A booking register often holds the shoot's time and place too, so the booking alone schedules the shoot
    start: time("start", "start time", "from", "time"),
    end: time("end", "end time", "to"),
    venue: text(false, "venue", "location", "place", "hall"),
    ...crewColumns(),
  },
  Event: {
    bookingRef: bookingRef(),
    clientName: clientName(true),
    type: text(false, "event", "event type", "function", "occasion"),
    date: date(true, "date", "event date", "shoot date", "function date"),
    start: time("start", "start time", "from", "time"),
    end: time("end", "end time", "to"),
    venue: text(false, "venue", "location", "place", "hall"),
    ...crewColumns(),
  },
  // The studio's team list: who they are and the number phOS messages on WhatsApp (PRD 3.18)
  TeamMember: {
    name: text(true, "name", "team member", "crew", "crew name", "staff", "staff name", "member", "photographer"),
    phone: phone(),
    role: text(false, "role", "work", "duty", "position", "designation", "skill"),
    status: status("team", "status", "active", "working"),
  },
  CrewAssignment: {
    eventDate: date(true, "date", "event date", "shoot date"),
    clientName: clientName(false),
    crewName: text(true, "crew", "crew name", "photographer", "staff", "team member", "assigned to"),
    role: text(false, "role", "work", "duty", "position"),
    callTime: time("call time", "reporting time", "report at", "time"),
  },
  Payment: {
    clientName: clientName(true),
    bookingRef: bookingRef(),
    amount: money(true, "amount", "amount paid", "paid", "received", "payment", "amount received"),
    date: date(false, "date", "payment date", "paid on", "received on"),
    method: text(false, "method", "mode", "payment mode", "payment method", "via"),
    reference: text(false, "reference", "transaction id", "txn id", "utr", "cheque no", "upi ref"),
    status: status("payment", "status", "payment status"),
  },
  PaymentMilestone: {
    clientName: clientName(true),
    bookingRef: bookingRef(),
    name: text(true, "milestone", "instalment", "installment", "stage", "term"),
    amount: money(true, "amount", "due amount", "instalment amount", "installment amount"),
    dueDate: date(false, "due date", "due on", "due", "date"),
  },
  Project: {
    clientName: clientName(true),
    bookingRef: bookingRef(),
    // A job tracker often records the shoot date; such a job schedules the shoot when no booking row does
    shootDate: date(false, "shoot date", "event date", "function date"),
    backup: stage("backup", "data backup"),
    selection: stage("selection", "photo selection", "client selection"),
    editing: stage("editing", "edit", "photo editing", "video editing"),
    albumDesign: stage("album design", "album", "design"),
    approval: stage("approval", "client approval"),
    printing: stage("printing", "print", "album printing"),
    delivery: stage("delivery", "delivery status", "delivered"),
    approvalSentDate: date(false, "approval sent", "approval sent on", "sent for approval on", "approval date"),
    promisedDate: date(false, "promised date", "delivery date", "expected delivery", "due date", "deadline"),
    deliveredDate: date(false, "delivered date", "delivered on", "actual delivery"),
  },
  Enquiry: {
    name: clientName(true),
    phone: phone(),
    askedDate: date(false, "enquiry date", "inquiry date", "date", "received on", "lead date"),
    eventDate: date(false, "event date", "wedding date", "function date"),
    status: status("enquiry", "status", "lead status"),
    quoteAmount: money(false, "quote", "quote amount", "quoted", "quotation", "estimate"),
    followUpDate: date(false, "follow up", "follow up date", "next follow up", "call back date"),
  },
  Task: {
    title: text(true, "task", "title", "to do", "todo", "work", "description"),
    dueDate: date(false, "due date", "due", "deadline", "date"),
    status: status("task", "status"),
    clientName: clientName(false),
  },
} as const satisfies Record<string, Record<string, FieldSpec>>;

export type EntityName = keyof typeof ENTITY_FIELDS;
export const ENTITY_NAMES = Object.keys(ENTITY_FIELDS) as EntityName[];

export function getFieldSpecs(entity: EntityName): Record<string, FieldSpec> {
  return ENTITY_FIELDS[entity];
}
