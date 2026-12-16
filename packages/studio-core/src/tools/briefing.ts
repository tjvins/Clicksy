import { addDays, type CalendarDate } from "../dates";
import { findQuoteFollowUps } from "../rules/enquiries";
import { calculateBalances, findMilestonesDue } from "../rules/payments";
import { findApprovalWaits, findDeliveriesAtRisk } from "../rules/pipeline";
import { findClashes, listScheduledEvents } from "../rules/schedule";
import type { StudioData } from "./data";

const LOOKAHEAD_DAYS = 7;

/**
 * The morning briefing (PRD 3.8): every section is null when the sheets hold no records for it, so a missing tab
 * is never read out as "nothing due"
 */
export function buildDailyBriefing(data: StudioData, today: CalendarDate) {
  const tomorrow = addDays(today, 1);
  const lastDay = addDays(today, LOOKAHEAD_DAYS - 1);
  const hasSchedule = data.bookings.length > 0 || data.events.length > 0;
  const schedule = { bookings: data.bookings, events: data.events, crew: data.crew };
  const events = hasSchedule ? listScheduledEvents(schedule).sort((a, b) => (a.start ?? "99:99").localeCompare(b.start ?? "99:99")) : null;
  const balances = calculateBalances(data, today);
  const hasMoney = balances.kind === "ok";
  const hasMilestones = hasMoney && data.milestones.length > 0;
  const paymentsDue = hasMilestones ? findMilestonesDue(balances, today, lastDay) : null;
  const hasProjects = data.projects.length > 0;

  const result = {
    kind: "ok" as const,
    date: today,
    todayShoots: events?.filter((event) => event.date === today) ?? null,
    tomorrowShoots: events?.filter((event) => event.date === tomorrow) ?? null,
    paymentsDueNext7Days: paymentsDue ? { totalDue: paymentsDue.reduce((sum, row) => sum + row.unpaid, 0), milestones: paymentsDue } : null,
    overdue: hasMoney ? { totalOverdue: balances.totalOverdue, bookings: balances.bookings.filter((row) => row.overdue > 0).sort((a, b) => b.overdue - a.overdue) } : null,
    approvalWaits: hasProjects ? findApprovalWaits(data.projects, today) : null,
    deliveriesAtRisk: hasProjects ? findDeliveriesAtRisk(data.projects, today) : null,
    clashesNext7Days: hasSchedule ? findClashes(schedule, today).filter((clash) => clash.date <= lastDay) : null,
    quoteFollowUps: data.enquiries.length > 0 ? findQuoteFollowUps(data.enquiries, today) : null,
  };
  return { result, warnings: hasMoney ? balances.warnings : [] };
}
