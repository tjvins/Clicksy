import type { CalendarDate } from "../dates";
import type { BillingConfig, BillingPack } from "./config";
import { addDays, addMonths, dayOfMonth, monthPeriod } from "./periods";

/**
 * The plan and usage ledger of one account (PRD 3.15), as pure rules over plain data. The Account Durable Object holds
 * one `LedgerState`, runs these single-threaded and stores the result with the events they return. Every amount and
 * limit comes from the config or the plan's own terms snapshot, never from a constant here
 */

/** What a plan was sold with; a later config change never alters a plan already sold */
export type PlanTerms = {
  configVersion: number;
  timeZone: string;
  questionsPerMonth: number;
  liveMinutesPerMonth: number;
  dropWeight: number;
  pdfThresholdQuestions: number;
  standardQuestionCostPaise: number;
  geminiPaisePerMillion: BillingConfig["geminiPaisePerMillion"];
  grace: BillingConfig["grace"];
};

export type LedgerPlan =
  | { kind: "trial"; startsOn: CalendarDate; endsOn: CalendarDate; questions: number; liveMinutes: number; terms: PlanTerms }
  | { kind: "yearly"; startsOn: CalendarDate; endsOn: CalendarDate; resetDay: number; terms: PlanTerms }
  /** Billing off for this person (operator-set); metered the same way, never refused; `endsOn` null runs until removed */
  | { kind: "team"; startsOn: CalendarDate; endsOn: CalendarDate | null; resetDay: number; terms: PlanTerms };

export type PlanStatus = "trial" | "active" | "team" | "grace" | "ended";
export type Unit = "questions" | "liveSeconds";
/** Where each unit of a charge came from, so a refund puts it back in the same place */
export type Taken = { allowance: number; pack: number; grace: number; extra: number };
export const FREE_KINDS = ["briefing", "tools", "mcp", "setup", "jarvis"] as const;
export type FreeKind = (typeof FREE_KINDS)[number];
export type ChargeKind = "question" | "drop" | "live";

/** `period` is the serial of the period it was taken from: a hold returned after a reset leaves the new month alone */
export type Reservation = { at: number; expiresAt: number; period: number; kind: ChargeKind; questions: Taken; liveSeconds: Taken };
export type DailyTotal = { date: CalendarDate; questions: number; liveSeconds: number; free: number };

export type LedgerState = {
  plan: LedgerPlan;
  /** The month (or the whole trial) being counted */
  period: { serial: number; start: CalendarDate; questions: Taken; liveSeconds: Taken; drops: number; aiCostMicroPaise: number; free: Record<FreeKind, number> };
  /** Used since the plan's end date; cleared by a renewal */
  grace: { questions: number; liveSeconds: number };
  packs: { questions: number; liveSeconds: number };
  addOns: string[];
  daily: DailyTotal[];
  reservations: Record<string, Reservation>;
};

export type LedgerEvent =
  | { type: "trial_started" | "team_ended"; endsOn: CalendarDate }
  | { type: "reset"; periodStart: CalendarDate }
  | { type: "charge"; kind: ChargeKind; questions: number; liveSeconds: number; aiCostMicroPaise: number; isExpired?: boolean }
  | { type: "refund"; kind: ChargeKind; questions: number; liveSeconds: number }
  | { type: "plan_started" | "renewed"; endsOn: CalendarDate; configVersion: number }
  | { type: "team_granted"; endsOn: CalendarDate | null }
  | { type: "pack_credited"; packId: string; questions: number; liveSeconds: number }
  | { type: "packs_lapsed"; questions: number; liveSeconds: number };

/** One change to a ledger: the state it mutates and the events to append */
export type LedgerChange = { state: LedgerState; events: LedgerEvent[] };

export type PlanRefusal = { status: 402; code: "PLAN_LIMIT" | "PLAN_GRACE_USED" | "PLAN_ENDED"; message: string } | { status: 409; code: "LIVE_IN_USE"; message: string };

/** A question hold never settled (the Worker was stopped mid-answer) is charged as held after this long, once */
export const RESERVATION_EXPIRY_MS = 30 * 60 * 1000;
/** A Live hold lasts as long as its connection; Google ends a Live connection well within this */
export const LIVE_RESERVATION_EXPIRY_MS = 3 * 60 * 60 * 1000;
const DAILY_DAYS = 30;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const noneTaken = (): Taken => ({ allowance: 0, pack: 0, grace: 0, extra: 0 });
const sumTaken = (taken: Taken) => taken.allowance + taken.pack + taken.grace + taken.extra;
const freeCounts = (): Record<FreeKind, number> => ({ briefing: 0, tools: 0, mcp: 0, setup: 0, jarvis: 0 });

export function termsFrom(config: BillingConfig, configVersion: number): PlanTerms {
  return {
    configVersion,
    timeZone: config.timeZone,
    questionsPerMonth: config.plan.questionsPerMonth,
    liveMinutesPerMonth: config.plan.liveMinutesPerMonth,
    dropWeight: config.dropWeight,
    pdfThresholdQuestions: config.pdfThresholdQuestions,
    standardQuestionCostPaise: config.standardQuestionCostPaise,
    geminiPaisePerMillion: { ...config.geminiPaisePerMillion },
    grace: { ...config.grace },
  };
}

function emptyPeriod(start: CalendarDate, serial: number): LedgerState["period"] {
  return { serial, start, questions: noneTaken(), liveSeconds: noneTaken(), drops: 0, aiCostMicroPaise: 0, free: freeCounts() };
}

function trialPlan(config: BillingConfig, configVersion: number, today: CalendarDate): Extract<LedgerPlan, { kind: "trial" }> {
  return { kind: "trial", startsOn: today, endsOn: addDays(today, config.trial.days), questions: config.trial.questions, liveMinutes: config.trial.liveMinutes, terms: termsFrom(config, configVersion) };
}

/** A new account starts on the trial, once: the Durable Object calls this only when it holds no ledger */
export function createLedger(config: BillingConfig, configVersion: number, today: CalendarDate): LedgerChange {
  const plan = trialPlan(config, configVersion, today);
  const state: LedgerState = { plan, period: emptyPeriod(today, 0), grace: { questions: 0, liveSeconds: 0 }, packs: { questions: 0, liveSeconds: 0 }, addOns: [], daily: [], reservations: {} };
  return { state, events: [{ type: "trial_started", endsOn: plan.endsOn }] };
}

export function planStatus(state: LedgerState, today: CalendarDate): PlanStatus {
  const { plan } = state;
  if (plan.kind === "team") return "team";
  if (plan.kind === "trial") {
    // Settled use only: a Live session still holding the last minutes has not used them yet
    const used = (unit: Unit) => state.period[unit].allowance - heldFrom(state, unit, "allowance");
    const isUsedUp = used("questions") >= plan.questions && used("liveSeconds") >= plan.liveMinutes * 60;
    // A trial that ends has no grace
    return today >= plan.endsOn || isUsedUp ? "ended" : "trial";
  }
  if (today < plan.endsOn) return "active";
  return today < addDays(plan.endsOn, plan.terms.grace.days) ? "grace" : "ended";
}

/** Team accounts and every account while enforcement is off are counted but never refused */
export function isLimited(state: LedgerState, enforcement: boolean): boolean {
  return enforcement && state.plan.kind !== "team";
}

/**
 * Brings the ledger to `today` before any use: a team end date turns the account into a fresh trial with nothing
 * charged, a new month resets the counters, packs lapse when the grace ends unrenewed, and reservations left by a
 * stopped Worker are charged as reserved
 */
export function refreshLedger(change: LedgerChange, config: BillingConfig, configVersion: number, today: CalendarDate, now: number): void {
  const { state, events } = change;
  if (state.plan.kind === "team" && state.plan.endsOn !== null && today >= state.plan.endsOn) {
    const trial = trialPlan(config, configVersion, today);
    state.plan = trial;
    state.period = emptyPeriod(today, state.period.serial + 1);
    events.push({ type: "team_ended", endsOn: trial.endsOn });
  }
  const start = periodStart(state.plan, today);
  if (start !== state.period.start) {
    state.period = emptyPeriod(start, state.period.serial + 1);
    events.push({ type: "reset", periodStart: start });
  }
  if (state.plan.kind === "yearly" && planStatus(state, today) === "ended" && (state.packs.questions > 0 || state.packs.liveSeconds > 0)) {
    events.push({ type: "packs_lapsed", ...state.packs });
    state.packs = { questions: 0, liveSeconds: 0 };
  }
  for (const [id, reservation] of Object.entries(state.reservations)) {
    if (now < reservation.expiresAt) continue;
    removeReservation(state, id);
    recordCharge(change, reservation.kind, sumTaken(reservation.questions), sumTaken(reservation.liveSeconds), 0, today, true);
  }
}

/** The trial counts once from its start; a yearly plan stops resetting after its end date, so grace never refills it */
function periodStart(plan: LedgerPlan, today: CalendarDate): CalendarDate {
  if (plan.kind === "trial") return plan.startsOn;
  if (plan.kind === "yearly" && today >= plan.endsOn) return monthPeriod(plan.resetDay, addDays(plan.endsOn, -1)).start;
  return monthPeriod(plan.resetDay, today).start;
}

function allowanceOf(state: LedgerState, unit: Unit): number {
  const { plan } = state;
  if (plan.kind === "trial") return unit === "questions" ? plan.questions : plan.liveMinutes * 60;
  return unit === "questions" ? plan.terms.questionsPerMonth : plan.terms.liveMinutesPerMonth * 60;
}

/** What is left in each pool the status may spend: the month's allowance and packs, or only the grace amounts */
function poolsLeft(state: LedgerState, unit: Unit, status: PlanStatus): Omit<Taken, "extra"> {
  if (status === "ended") return { allowance: 0, pack: 0, grace: 0 };
  if (status === "grace") {
    const graceTotal = unit === "questions" ? state.plan.terms.grace.questions : state.plan.terms.grace.liveMinutes * 60;
    return { allowance: 0, pack: 0, grace: Math.max(0, graceTotal - state.grace[unit]) };
  }
  return { allowance: Math.max(0, allowanceOf(state, unit) - state.period[unit].allowance), pack: state.packs[unit], grace: 0 };
}

/** Takes `amount` in order allowance, packs, grace; the rest, if `overflow`, is counted as extra (never paid for) */
function take(state: LedgerState, unit: Unit, amount: number, status: PlanStatus, overflow: boolean): Taken {
  const pools = poolsLeft(state, unit, status);
  const taken = noneTaken();
  let rest = amount;
  for (const source of ["allowance", "pack", "grace"] as const) {
    const part = Math.min(rest, pools[source]);
    taken[source] = part;
    rest -= part;
  }
  if (overflow) taken.extra = rest;
  addTaken(state, unit, taken, 1);
  return taken;
}

/**
 * Applies (`sign` 1) or returns (`sign` -1) a charge to every counter it touched. A hold from an earlier period gives
 * back its packs and grace but never lowers the new period's counts
 */
function addTaken(state: LedgerState, unit: Unit, taken: Taken, sign: 1 | -1, isSamePeriod = true): void {
  const counted = state.period[unit];
  if (isSamePeriod) for (const source of ["allowance", "pack", "grace", "extra"] as const) counted[source] = Math.max(0, counted[source] + sign * taken[source]);
  state.packs[unit] = Math.max(0, state.packs[unit] - sign * taken.pack);
  state.grace[unit] = Math.max(0, state.grace[unit] + sign * taken.grace);
}

/** Gives back the last `amount` taken, newest pool first: extra, grace, packs, then allowance */
function returnPart(state: LedgerState, unit: Unit, taken: Taken, amount: number, isSamePeriod: boolean): void {
  const back = noneTaken();
  let rest = amount;
  for (const source of ["extra", "grace", "pack", "allowance"] as const) {
    const part = Math.min(rest, taken[source]);
    back[source] = part;
    rest -= part;
  }
  addTaken(state, unit, back, -1, isSamePeriod);
}

/** What open holds of this period took from one source: counted as spent, but not yet used */
function heldFrom(state: LedgerState, unit: Unit, source: keyof Taken | "all"): number {
  return Object.values(state.reservations)
    .filter((reservation) => reservation.period === state.period.serial)
    .reduce((total, reservation) => total + (source === "all" ? sumTaken(reservation[unit]) : reservation[unit][source]), 0);
}

export type ChargeRequest = { kind: "question" | "drop"; questions: number } | { kind: "live"; maxSeconds: number };
export type Reserved = { ok: true; id: string; questions: number; liveSeconds: number } | { ok: false; refusal: PlanRefusal };

/**
 * Holds a charge before the AI call, so two Macs can never both spend the last question. Questions are all or nothing;
 * Live gets the seconds left, up to `maxSeconds`
 */
export function reserve(change: LedgerChange, request: ChargeRequest, id: string, today: CalendarDate, now: number, enforcement: boolean): Reserved {
  const { state } = change;
  const status = planStatus(state, today);
  const limited = isLimited(state, enforcement);
  const unit: Unit = request.kind === "live" ? "liveSeconds" : "questions";
  const pools = poolsLeft(state, unit, status);
  const left = pools.allowance + pools.pack + pools.grace;
  const wanted = request.kind === "live" ? (limited ? Math.min(left, request.maxSeconds) : request.maxSeconds) : request.questions;
  if (limited && (wanted <= 0 || wanted > left)) return { ok: false, refusal: refusalFor(state, status, request, left, today) };
  const taken = take(state, unit, wanted, status, !limited);
  const expiresAt = now + (request.kind === "live" ? LIVE_RESERVATION_EXPIRY_MS : RESERVATION_EXPIRY_MS);
  state.reservations[id] = { at: now, expiresAt, period: state.period.serial, kind: request.kind, questions: unit === "questions" ? taken : noneTaken(), liveSeconds: unit === "liveSeconds" ? taken : noneTaken() };
  return { ok: true, id, questions: unit === "questions" ? wanted : 0, liveSeconds: unit === "liveSeconds" ? wanted : 0 };
}

/**
 * Charges what the answer really used: a long folder document can cost more questions than were held, and a Live
 * session less time. The extra is taken from what is left and never refused, since the answer is already given
 */
export function settle(change: LedgerChange, id: string, used: { questions: number; liveSeconds: number; aiCostMicroPaise: number }, today: CalendarDate): boolean {
  const { state } = change;
  const reservation = removeReservation(state, id);
  if (!reservation) return false;
  const status = planStatus(state, today);
  for (const unit of ["questions", "liveSeconds"] as const) {
    const held = sumTaken(reservation[unit]);
    if (used[unit] > held) take(state, unit, used[unit] - held, status, true);
    if (used[unit] < held) returnPart(state, unit, reservation[unit], held - used[unit], reservation.period === state.period.serial);
  }
  recordCharge(change, reservation.kind, used.questions, used.liveSeconds, used.aiCostMicroPaise, today, false);
  return true;
}

/** A failed answer (timeout, AI error, nothing read) is never counted */
export function refund(change: LedgerChange, id: string): boolean {
  const { state } = change;
  const reservation = removeReservation(state, id);
  if (!reservation) return false;
  const isSamePeriod = reservation.period === state.period.serial;
  addTaken(state, "questions", reservation.questions, -1, isSamePeriod);
  addTaken(state, "liveSeconds", reservation.liveSeconds, -1, isSamePeriod);
  change.events.push({ type: "refund", kind: reservation.kind, questions: sumTaken(reservation.questions), liveSeconds: sumTaken(reservation.liveSeconds) });
  return true;
}

function removeReservation(state: LedgerState, id: string): Reservation | undefined {
  const { [id]: removed, ...kept } = state.reservations;
  state.reservations = kept;
  return removed;
}

function recordCharge(change: LedgerChange, kind: ChargeKind, questions: number, liveSeconds: number, aiCostMicroPaise: number, today: CalendarDate, isExpired: boolean): void {
  const { state } = change;
  if (kind === "drop") state.period.drops += 1;
  state.period.aiCostMicroPaise += aiCostMicroPaise;
  addDaily(state, today, { questions, liveSeconds, free: 0 });
  change.events.push({ type: "charge", kind, questions, liveSeconds, aiCostMicroPaise, ...(isExpired ? { isExpired } : {}) });
}

function addDaily(state: LedgerState, today: CalendarDate, add: Omit<DailyTotal, "date">): void {
  let day = state.daily.find((entry) => entry.date === today);
  if (!day) {
    day = { date: today, questions: 0, liveSeconds: 0, free: 0 };
    state.daily.push(day);
    state.daily.sort((a, b) => a.date.localeCompare(b.date));
    state.daily.splice(0, Math.max(0, state.daily.length - DAILY_DAYS));
  }
  day.questions += add.questions;
  day.liveSeconds += add.liveSeconds;
  day.free += add.free;
}

/**
 * Every studio route asks first. Briefing, reminders, sheet reads and MCP keep working through the grace; after it, or
 * after a trial, everything is refused. Free uses are counted for the Usage tab
 */
export function admit(change: LedgerChange, free: FreeKind | null, today: CalendarDate, enforcement: boolean): PlanRefusal | null {
  const { state } = change;
  const status = planStatus(state, today);
  if (status === "ended" && isLimited(state, enforcement)) return endedRefusal(state);
  if (free) {
    state.period.free[free] += 1;
    addDaily(state, today, { questions: 0, liveSeconds: 0, free: 1 });
  }
  return null;
}

function endedRefusal(state: LedgerState): PlanRefusal {
  const message = state.plan.kind === "trial" ? "Your free trial has ended. Buy the yearly plan to keep using phOS" : "Your plan has ended. Renew to keep using phOS";
  return { status: 402, code: "PLAN_ENDED", message };
}

function refusalFor(state: LedgerState, status: PlanStatus, request: ChargeRequest, left: number, today: CalendarDate): PlanRefusal {
  if (status === "ended") return endedRefusal(state);
  const isLive = request.kind === "live";
  if (isLive && heldFrom(state, "liveSeconds", "all") > 0) {
    return { status: 409, code: "LIVE_IN_USE", message: "Gemini Live is still open in another conversation. Close it or try again in a minute, or switch to normal voice" };
  }
  if (status === "grace") {
    const message = isLive ? `Your ${state.plan.terms.grace.liveMinutes} grace voice minutes are used. Renew to keep talking, or switch to normal voice` : `Your ${state.plan.terms.grace.questions} grace questions are used. Renew to keep using phOS`;
    return { status: 402, code: "PLAN_GRACE_USED", message };
  }
  const total = allowanceOf(state, isLive ? "liveSeconds" : "questions");
  const after = status === "trial" ? "Buy the yearly plan to keep going" : `Recharge or wait for ${formatShortDate(monthPeriod((state.plan as { resetDay: number }).resetDay, today).nextReset)}`;
  if (isLive) {
    const scope = status === "trial" ? `Your ${total / 60} trial Live minutes are` : `This month's ${total / 60} Live minutes are`;
    return { status: 402, code: "PLAN_LIMIT", message: `${scope} used. ${after}, or switch to normal voice` };
  }
  if (left > 0) return { status: 402, code: "PLAN_LIMIT", message: `This needs ${request.questions} questions and ${left === 1 ? "1 is" : `${left} are`} left. ${after}` };
  const scope = status === "trial" ? `Your ${total} trial questions are` : `This month's ${total} questions are`;
  return { status: 402, code: "PLAN_LIMIT", message: `${scope} used. ${after}` };
}

/** "5 Jan", the way the owner reads a date */
export function formatShortDate(date: CalendarDate): string {
  const [, month = 1, day = 1] = date.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]}`;
}

export type GeminiTokens = { prompt: number; cached: number; output: number };

/** Gemini's cost of one answer in millionths of a paisa, so it stays a whole number */
export function aiCostMicroPaise(terms: PlanTerms, tokens: GeminiTokens): number {
  const prices = terms.geminiPaisePerMillion;
  const cached = Math.min(tokens.cached, tokens.prompt);
  return (tokens.prompt - cached) * prices.input + cached * prices.cached + tokens.output * prices.output;
}

/**
 * A question is 1, except one that read a folder document and cost more than the threshold of normal questions: that
 * one is charged its real cost in questions, rounded up (PRD 3.15)
 */
export function questionsForAnswer(terms: PlanTerms, tokens: GeminiTokens, hasReadDocument: boolean): number {
  if (!hasReadDocument) return 1;
  const standard = terms.standardQuestionCostPaise * 1_000_000;
  const questions = Math.ceil(aiCostMicroPaise(terms, tokens) / standard);
  return questions > terms.pdfThresholdQuestions ? questions : 1;
}

/**
 * The yearly plan bought or renewed on `today`. Renewing before the end date or during the grace extends from the end
 * date, never from today, and keeps the reset day; later, it starts from today. Packs carry over
 */
export function startYearly(change: LedgerChange, config: BillingConfig, configVersion: number, today: CalendarDate): void {
  const { state } = change;
  const { plan } = state;
  const isExtension = plan.kind === "yearly" && planStatus(state, today) !== "ended";
  const terms = termsFrom(config, configVersion);
  if (isExtension) {
    state.plan = { ...plan, endsOn: addMonths(plan.endsOn, config.plan.months), terms };
    change.events.push({ type: "renewed", endsOn: state.plan.endsOn, configVersion });
  } else {
    state.plan = { kind: "yearly", startsOn: today, endsOn: addMonths(today, config.plan.months), resetDay: dayOfMonth(today), terms };
    state.period = emptyPeriod(today, state.period.serial + 1);
    change.events.push({ type: "plan_started", endsOn: state.plan.endsOn, configVersion });
  }
  state.grace = { questions: 0, liveSeconds: 0 };
}

export function creditPack(change: LedgerChange, pack: BillingPack): void {
  const liveSeconds = pack.liveMinutes * 60;
  change.state.packs.questions += pack.questions;
  change.state.packs.liveSeconds += liveSeconds;
  change.events.push({ type: "pack_credited", packId: pack.id, questions: pack.questions, liveSeconds });
}

/** Set only by the operator (T13): billing off for this person until `endsOn`, then a fresh trial */
export function grantTeam(change: LedgerChange, config: BillingConfig, configVersion: number, today: CalendarDate, endsOn: CalendarDate | null): void {
  change.state.plan = { kind: "team", startsOn: today, endsOn, resetDay: dayOfMonth(today), terms: termsFrom(config, configVersion) };
  change.state.period = emptyPeriod(today, change.state.period.serial + 1);
  change.events.push({ type: "team_granted", endsOn });
}

/** The Usage tab's view: questions and Live time only, never tokens or cost */
export function describeUsage(state: LedgerState, today: CalendarDate, enforcement: boolean) {
  const { plan, period } = state;
  const status = planStatus(state, today);
  const resetsOn = plan.kind === "trial" || status === "grace" || status === "ended" ? null : monthPeriod(plan.resetDay, today).nextReset;
  return {
    plan: { kind: plan.kind, status, startsOn: plan.startsOn, endsOn: plan.endsOn, graceEndsOn: plan.kind === "yearly" ? addDays(plan.endsOn, plan.terms.grace.days) : null },
    isLimited: isLimited(state, enforcement),
    periodStart: period.start,
    resetsOn,
    questions: { used: sumTaken(period.questions) - heldFrom(state, "questions", "all"), allowance: allowanceOf(state, "questions"), fromAllowance: period.questions.allowance - heldFrom(state, "questions", "allowance"), packLeft: state.packs.questions, graceUsed: state.grace.questions, graceAllowance: plan.terms.grace.questions },
    live: { usedSeconds: sumTaken(period.liveSeconds) - heldFrom(state, "liveSeconds", "all"), allowanceMinutes: allowanceOf(state, "liveSeconds") / 60, fromAllowanceSeconds: period.liveSeconds.allowance - heldFrom(state, "liveSeconds", "allowance"), packLeftSeconds: state.packs.liveSeconds, graceUsedSeconds: state.grace.liveSeconds, graceAllowanceMinutes: plan.terms.grace.liveMinutes },
    drops: period.drops,
    free: { ...period.free },
    daily: state.daily.map((day) => ({ ...day })),
  };
}

export type UsageView = ReturnType<typeof describeUsage>;
