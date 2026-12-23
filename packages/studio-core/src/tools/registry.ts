import { z } from "zod";
import { addDays, type CalendarDate } from "../dates";
import { ENTITY_NAMES, type EntityName } from "../entities";
import { findEnquiriesWithoutQuote, findQuoteFollowUps } from "../rules/enquiries";
import { calculateBalances, calculateMonthlyCollections, findMilestonesDue, type BalancesResult, type BookingBalance } from "../rules/payments";
import { countByStage, findApprovalWaits, findDeliveriesAtRisk, findSelectionPending, listOpenProjects, listTrackedStages } from "../rules/pipeline";
import { linkToBooking, nameKey, noRecords, type BookingRecord, type RuleResult } from "../rules/records";
import { checkDateAvailability, findClashes, listActiveCrew, listCrew, listScheduledEvents, listUpcomingEvents } from "../rules/schedule";
import { STATUS_SETS } from "../statuses";
import { buildDailyBriefing } from "./briefing";
import { searchClients } from "./clients";
import { hasSchedule, type RemapNeeded, type StudioData } from "./data";
import { crewMessageInput, draftCrewMessage } from "./crew-messages";
import { draftInput, draftMessage } from "./drafts";
import { queryRowsInput, runGetSheetMap, runQueryRows } from "./query-rows";

export type ToolContext = { today: CalendarDate };
/** What a tool hands back: its result and any warnings about incomplete data, kept apart so callers can show both */
export type ToolOutput = { result: unknown; warnings: string[] };

type ToolDefinition<S extends z.ZodType> = {
  name: string;
  /** Written for the AI that chooses tools: what it answers, never how to calculate it */
  description: string;
  input: S;
  /** Mapped tabs this tool reads; only these are fetched from Google */
  entities: readonly EntityName[];
  /** Reads every picked tab with all its columns as written, not only mapped fields (M12) */
  readsAllTabs?: true;
  /** Only the phOS Mac app may call it: never listed or run over MCP (crew WhatsApp, PRD 3.18) */
  macOnly?: true;
  run: (data: StudioData, input: z.infer<S>, ctx: ToolContext) => ToolOutput;
};

export type Tool = ToolDefinition<z.ZodType>;

function defineTool<S extends z.ZodType>(tool: ToolDefinition<S>): Tool {
  return tool as unknown as Tool;
}

const calendarDate = z.iso.date();
const noInput = z.strictObject({});
const SCHEDULE: EntityName[] = ["Booking", "Event", "CrewAssignment", "Project"];
const MONEY: EntityName[] = ["Booking", "Payment", "PaymentMilestone"];

function ok(result: unknown, warnings: string[] = []): ToolOutput {
  return { result, warnings };
}

// Rule results carry their warnings inline; tools return them beside the result instead
function fromRule<T extends object>(rule: RuleResult<T>, shape: (value: { kind: "ok" } & T) => unknown): ToolOutput {
  if (rule.kind === "no_records") return ok(rule);
  const { warnings, ...rest } = rule;
  return ok(shape(rest as { kind: "ok" } & T), warnings);
}

function scheduleOf(data: StudioData) {
  return { bookings: data.bookings, events: data.events, crew: data.crew, projects: data.projects };
}

// calculateBalances lists live bookings in sheet order, so the position identifies the booking even without a ref
function balanceFor(data: StudioData, balances: BalancesResult, booking: BookingRecord): BookingBalance | null {
  if (balances.kind !== "ok") return null;
  const index = data.bookings.filter((row) => row.status !== "cancelled").indexOf(booking);
  return index === -1 ? null : (balances.bookings[index] ?? null);
}

function findBookings(data: StudioData, query: { bookingRef?: string | undefined; clientName?: string | undefined }): BookingRecord[] {
  if (query.bookingRef) {
    const ref = query.bookingRef.toLowerCase();
    const byRef = data.bookings.filter((booking) => booking.bookingRef?.toLowerCase() === ref);
    if (byRef.length > 0 || !query.clientName) return byRef;
  }
  const key = nameKey(query.clientName ?? "");
  return data.bookings.filter((booking) => nameKey(booking.clientName) === key);
}

function describeBooking(data: StudioData, booking: BookingRecord, balances: BalancesResult) {
  const bookingKey = booking.bookingRef ?? nameKey(booking.clientName);
  // Two ref-less bookings for one client share a key, so their shoots cannot be told apart
  const isKeyUnique = data.bookings.filter((row) => (row.bookingRef ?? nameKey(row.clientName)) === bookingKey).length === 1;
  const events = isKeyUnique ? listScheduledEvents(scheduleOf(data)).filter((event) => event.bookingKey === bookingKey) : null;
  const project = data.projects.find((row) => {
    const link = linkToBooking(row, data.bookings);
    return link.kind === "linked" && link.booking === booking;
  });
  return { booking, balance: balanceFor(data, balances, booking), events, project: project ?? null };
}

const getTodaySchedule = defineTool({
  name: "getTodaySchedule",
  description: "Today's shoots only, with time, venue, booking status and crew; for tomorrow or later use getUpcomingBookings",
  input: noInput,
  entities: SCHEDULE,
  run: (data, _input, { today }) => {
    if (!hasSchedule(data)) return ok(noRecords("no booking or event records"));
    const events = listScheduledEvents(scheduleOf(data))
      .filter((event) => event.date === today)
      .sort((a, b) => (a.start ?? "99:99").localeCompare(b.start ?? "99:99"));
    return ok({ kind: "ok", date: today, events });
  },
});

const getUpcomingBookings = defineTool({
  name: "getUpcomingBookings",
  description: "Shoots going ahead over the next N days counting today (default 7), in date and time order; tentative and cancelled bookings are left out",
  input: z.strictObject({ days: z.number().int().min(1).max(90).default(7) }),
  entities: SCHEDULE,
  run: (data, { days }, { today }) => {
    if (!hasSchedule(data)) return ok(noRecords("no booking or event records"));
    const to = addDays(today, days - 1);
    return ok({ kind: "ok", from: today, to, events: listUpcomingEvents(scheduleOf(data), today, to) });
  },
});

const getBookingDetails = defineTool({
  name: "getBookingDetails",
  description: "One booking by booking ref or client name: package value, balance, milestones, events and delivery progress",
  input: z
    .strictObject({ bookingRef: z.string().trim().min(1).max(100).optional(), clientName: z.string().trim().min(1).max(100).optional() })
    .refine((input) => input.bookingRef || input.clientName, "give a bookingRef or a clientName"),
  entities: [...SCHEDULE, "Payment", "PaymentMilestone", "Project"],
  run: (data, input, { today }) => {
    if (data.bookings.length === 0) return ok(noRecords("no booking records"));
    const matches = findBookings(data, input);
    if (matches.length === 0) return ok({ kind: "not_found", query: input });
    if (matches.length > 1) return ok({ kind: "ambiguous", query: input, matches });
    const balances = calculateBalances(data, today);
    const details = describeBooking(data, matches[0] as BookingRecord, balances);
    const warnings = balances.kind === "ok" ? [...balances.warnings] : [balances.reason];
    if (details.events === null) warnings.push("this client has more than one booking without a booking ref, so shoots cannot be matched to this booking");
    return ok({ kind: "found", ...details }, warnings);
  },
});

const checkAvailability = defineTool({
  name: "checkAvailability",
  description: "Whether a date is free for a new booking, and which shoots already hold it",
  input: z.strictObject({ date: calendarDate }),
  entities: SCHEDULE,
  run: (data, { date }) => {
    if (!hasSchedule(data)) return ok(noRecords("no booking or event records"));
    return ok({ kind: "ok", ...checkDateAvailability(scheduleOf(data), date) });
  },
});

const getCrewSchedule = defineTool({
  name: "getCrewSchedule",
  description: "Who works which shoot (photographer, videographer, other crew) for N days (default 7) from a date (default today), optionally for one crew member",
  input: z.strictObject({
    crewName: z.string().trim().min(1).max(100).optional(),
    from: calendarDate.optional(),
    days: z.number().int().min(1).max(31).default(7),
  }),
  entities: SCHEDULE,
  run: (data, input, { today }) => {
    if (listCrew(scheduleOf(data)).length === 0) return ok(noRecords("no crew records"));
    const from = input.from ?? today;
    const to = addDays(from, input.days - 1);
    const key = input.crewName ? nameKey(input.crewName) : null;
    const assignments = listActiveCrew(scheduleOf(data))
      .filter((row) => row.eventDate >= from && row.eventDate <= to && (key === null || nameKey(row.crewName) === key))
      .sort((a, b) => a.eventDate.localeCompare(b.eventDate) || (a.callTime ?? "99:99").localeCompare(b.callTime ?? "99:99"));
    return ok({ kind: "ok", from, to, crewName: input.crewName ?? null, assignments });
  },
});

const getClashes = defineTool({
  name: "getClashes",
  description: "Double bookings, crew booked on two shoots in one day, and shoots with no crew, from a date (default today)",
  input: z.strictObject({ from: calendarDate.optional() }),
  entities: SCHEDULE,
  run: (data, input, { today }) => {
    if (!hasSchedule(data)) return ok(noRecords("no booking or event records"));
    const from = input.from ?? today;
    return ok({ kind: "ok", from, clashes: findClashes(scheduleOf(data), from) });
  },
});

const clientQuery = z.strictObject({ query: z.string().trim().min(2).max(100) });

const searchClient = defineTool({
  name: "searchClient",
  description: "Find who a client is and their phone, by name or phone; returns every match when more than one client fits. Not for bookings, money, albums, enquiries or quotes",
  input: clientQuery,
  entities: ["Client", "Booking"],
  run: (data, { query }) => {
    if (data.clients.length === 0 && data.bookings.length === 0) return ok(noRecords("no client or booking records"));
    return ok(searchClients(data, query));
  },
});

const getClientDetails = defineTool({
  name: "getClientDetails",
  description: "One client's contact details, bookings, balances and upcoming shoots, found by name or phone",
  input: clientQuery,
  entities: ["Client", ...SCHEDULE, "Payment", "PaymentMilestone", "Project"],
  run: (data, { query }, { today }) => {
    if (data.clients.length === 0 && data.bookings.length === 0) return ok(noRecords("no client or booking records"));
    const search = searchClients(data, query);
    if (search.kind !== "found") return ok(search);
    const key = nameKey(search.client.name);
    const balances = calculateBalances(data, today);
    const bookings = data.bookings.filter((booking) => nameKey(booking.clientName) === key).map((booking) => describeBooking(data, booking, balances));
    const warnings = balances.kind === "ok" ? [...balances.warnings] : [balances.reason];
    if (bookings.some((row) => row.events === null)) warnings.push("this client has more than one booking without a booking ref, so their shoots cannot be matched to a booking");
    const sharedName = data.clients.filter((client) => nameKey(client.name) === key).length;
    if (sharedName > 1) warnings.push(`${sharedName} clients share this name; bookings are matched by name, so they may belong to another of them`);
    return ok({ kind: "found", client: search.client, bookings }, warnings);
  },
});

const getPendingPayments = defineTool({
  name: "getPendingPayments",
  description: "Bookings with money still to collect, largest balance first, with the total outstanding; bookings with no package value are listed as unknown",
  input: noInput,
  entities: MONEY,
  run: (data, _input, { today }) =>
    fromRule(calculateBalances(data, today), (balances) => ({
      kind: "ok",
      totalOutstanding: balances.totalOutstanding,
      bookings: balances.bookings.filter((row) => row.balance !== null && row.balance > 0).sort((a, b) => (b.balance ?? 0) - (a.balance ?? 0)),
      unknownBalance: balances.bookings.filter((row) => row.balance === null),
    })),
});

const getOverduePayments = defineTool({
  name: "getOverduePayments",
  description: "Bookings with payment milestones past their due date and unpaid, with the total overdue",
  input: noInput,
  entities: MONEY,
  run: (data, _input, { today }) =>
    fromRule(calculateBalances(data, today), (balances) => ({
      kind: "ok",
      totalOverdue: balances.totalOverdue,
      unknownOverdueCount: balances.unknownOverdueCount,
      bookings: balances.bookings.filter((row) => (row.overdue ?? 0) > 0).sort((a, b) => (b.overdue ?? 0) - (a.overdue ?? 0)),
    })),
});

const getMilestonesDue = defineTool({
  name: "getMilestonesDue",
  description: "Unpaid payment milestones falling due over the next N days counting today (default 30)",
  input: z.strictObject({ days: z.number().int().min(1).max(90).default(30) }),
  entities: MONEY,
  run: (data, { days }, { today }) => {
    const balances = calculateBalances(data, today);
    if (balances.kind === "no_records") return ok(balances);
    if (data.milestones.length === 0) return ok(noRecords("no payment milestone records"));
    const to = addDays(today, days - 1);
    const milestones = findMilestonesDue(balances, today, to);
    return ok({ kind: "ok", from: today, to, totalDue: milestones.reduce((sum, row) => sum + row.unpaid, 0), milestones }, balances.warnings);
  },
});

const getMonthlyCollections = defineTool({
  name: "getMonthlyCollections",
  description: "Money received and refunded in a month (default this month), kept apart from amounts expected and booked value",
  input: z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month must be YYYY-MM").optional() }),
  entities: MONEY,
  run: (data, input, { today }) => fromRule(calculateMonthlyCollections(data, input.month ?? today.slice(0, 7), today), (result) => result),
});

const getDeliveryPipeline = defineTool({
  name: "getDeliveryPipeline",
  description: "Undelivered projects with their current stage (backup to delivery) and a count per stage",
  input: noInput,
  entities: ["Project"],
  run: (data) => {
    if (data.projects.length === 0) return ok(noRecords("no project records"));
    return ok({ kind: "ok", trackedStages: listTrackedStages(data.projects), countByStage: countByStage(data.projects), projects: listOpenProjects(data.projects) });
  },
});

const getPendingDeliveries = defineTool({
  name: "getPendingDeliveries",
  description: "Deliveries late or due within 7 days, approvals waiting more than 14 days, and selections not yet received",
  input: noInput,
  entities: ["Project"],
  run: (data, _input, { today }) => {
    if (data.projects.length === 0) return ok(noRecords("no project records"));
    const selection = findSelectionPending(data.projects);
    return ok({
      kind: "ok",
      deliveriesAtRisk: findDeliveriesAtRisk(data.projects, today),
      approvalWaits: findApprovalWaits(data.projects, today),
      selectionPending: selection.kind === "ok" ? selection.projects : null,
    });
  },
});

const ENQUIRY_STATUSES = Object.keys(STATUS_SETS.enquiry) as [keyof typeof STATUS_SETS.enquiry, ...(keyof typeof STATUS_SETS.enquiry)[]];

const getEnquiries = defineTool({
  name: "getEnquiries",
  description: "Enquiries, optionally filtered by status or event date, and the open ones still waiting for a quote",
  input: z.strictObject({ status: z.enum(ENQUIRY_STATUSES).optional(), eventDate: calendarDate.optional() }),
  entities: ["Enquiry"],
  run: (data, input) => {
    if (data.enquiries.length === 0) return ok(noRecords("no enquiry records"));
    const enquiries = data.enquiries.filter((row) => (!input.status || row.status === input.status) && (!input.eventDate || row.eventDate === input.eventDate));
    return ok({ kind: "ok", enquiries, withoutQuote: findEnquiriesWithoutQuote(data.enquiries) });
  },
});

const getQuoteFollowups = defineTool({
  name: "getQuoteFollowups",
  description: "Quoted enquiries whose follow-up date is today or earlier, oldest first",
  input: noInput,
  entities: ["Enquiry"],
  run: (data, _input, { today }) => {
    if (data.enquiries.length === 0) return ok(noRecords("no enquiry records"));
    return ok({ kind: "ok", followUps: findQuoteFollowUps(data.enquiries, today) });
  },
});

const getDataQualityReport = defineTool({
  name: "getDataQualityReport",
  description: "Rows phOS could not read, possible duplicates, clients sharing a name, missing values and tabs that need remapping",
  input: noInput,
  entities: ENTITY_NAMES,
  run: (data) => {
    const rejectedRowCount = data.quality.reduce((sum, tab) => sum + tab.issues.filter((issue) => issue.kind === "rejected_row").length, 0);
    return ok({ kind: "ok", tabs: data.quality, needsRemap: data.remap, rejectedRowCount });
  },
});

const getDailyBriefing = defineTool({
  name: "getDailyBriefing",
  description: "Morning briefing: upcoming shoots (the next 2 dates with a shoot, tentative ones marked), payments due in 7 days, overdue money, deliveries near deadline",
  input: noInput,
  entities: [...SCHEDULE, "Payment", "PaymentMilestone", "Project", "Enquiry"],
  run: (data, _input, { today }) => {
    const { result, warnings } = buildDailyBriefing(data, today);
    return ok(result, warnings);
  },
});

const draftMessageTool = defineTool({
  name: "draftMessage",
  description: "Write a reminder or message for the owner to send a client (write, draft, remind): payment, shoot, photo selection or album approval reminder, or a quote follow-up. phOS never sends it",
  input: draftInput,
  entities: ["Client", ...SCHEDULE, "Payment", "PaymentMilestone", "Project", "Enquiry"],
  run: (data, input, { today }) => ok(draftMessage(data, input, today)),
});

const draftCrewMessageTool = defineTool({
  name: "draftCrewMessage",
  description: "Write the WhatsApp message telling a crew member about a shoot they are assigned to (assign, tell, inform, message the crew). Give the client when the owner names one. The owner reviews it and taps Send; call it after proposing the crew assignment when the owner assigns someone",
  input: crewMessageInput,
  entities: ["TeamMember", ...SCHEDULE],
  macOnly: true,
  run: (data, input, { today }) => ok(draftCrewMessage(data, input, today)),
});

// The Settings Team card (M22): everyone on the phOS Team sheet and the owner's own team tabs, phOS entries first
const getTeam = defineTool({
  name: "getTeam",
  description: "The studio's team list: each crew member's name, WhatsApp number, role and whether they are active",
  input: noInput,
  entities: ["TeamMember"],
  macOnly: true,
  run: (data) => {
    const members = [...data.team].sort((a, b) => Number(b.isKeptByPhos) - Number(a.isKeptByPhos) || a.name.localeCompare(b.name));
    return ok({ kind: "ok", members });
  },
});

const getSheetMap = defineTool({
  name: "getSheetMap",
  description: "Lists every tab phOS reads with its column headers, the kind of each column (date, money, status and so on) and example values. Call it before queryRows when you do not know the tab and column names",
  input: noInput,
  entities: [],
  readsAllTabs: true,
  run: (data) => runGetSheetMap(data),
});

const queryRows = defineTool({
  name: "queryRows",
  description: "Any question about the owner's sheets that the named tools do not cover: rows of one tab filtered by any column as the owner wrote it (a Status of Completed or In progress, an Expected delivery date in a range, an empty column), with the count, optional counts per value of a column, and an optional total of a money column. Use the tab and column names from the sheet map",
  input: queryRowsInput,
  entities: [],
  readsAllTabs: true,
  run: (data, input) => runQueryRows(data, input),
});

/** MVP read-only tools (ARCHITECTURE section 4.1) */
export const TOOLS: readonly Tool[] = [
  getTodaySchedule,
  getUpcomingBookings,
  getBookingDetails,
  checkAvailability,
  getCrewSchedule,
  getClashes,
  searchClient,
  getClientDetails,
  getPendingPayments,
  getOverduePayments,
  getMilestonesDue,
  getMonthlyCollections,
  getDeliveryPipeline,
  getPendingDeliveries,
  getEnquiries,
  getQuoteFollowups,
  getDailyBriefing,
  draftMessageTool,
  draftCrewMessageTool,
  getTeam,
  getDataQualityReport,
  getSheetMap,
  queryRows,
];

/** What Claude and ChatGPT may see and call */
export const MCP_TOOLS: readonly Tool[] = TOOLS.filter((tool) => tool.macOnly !== true);

export function findTool(name: string): Tool | null {
  return TOOLS.find((tool) => tool.name === name) ?? null;
}

export type ToolRun = { result: unknown; warnings: string[]; remap: RemapNeeded[] };

/**
 * Runs a tool on validated input. A tab the tool needs whose headers changed stops the answer, since a partial
 * read could under-count money; the data-quality report still runs so the owner can see what to fix
 */
export function runTool(tool: Tool, data: StudioData, input: unknown, ctx: ToolContext): ToolRun {
  const remap = data.remap.filter((tab) => tool.entities.includes(tab.entity));
  if (remap.length > 0 && tool.name !== "getDataQualityReport") {
    return { result: { kind: "needs_remap", tabs: remap }, warnings: [], remap };
  }
  const output = tool.run(data, input, ctx);
  return { ...output, remap };
}
