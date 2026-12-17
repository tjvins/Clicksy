import { addDays, type CalendarDate } from "../dates";
import { calculateBalances, findMilestonesDue } from "../rules/payments";
import { findDeliveriesAtRisk } from "../rules/pipeline";
import { listScheduledEvents, type ScheduleData } from "../rules/schedule";
import { hasSchedule as hasScheduleData, type StudioData } from "./data";

const LOOKAHEAD_DAYS = 7;
const UPCOMING_SHOOT_DATES = 2;

/**
 * The morning briefing (PRD 3.8): every section is null when the sheets hold no records for it, so a missing tab
 * is never read out as "nothing due"
 */
export function buildDailyBriefing(data: StudioData, today: CalendarDate) {
  const lastDay = addDays(today, LOOKAHEAD_DAYS - 1);
  const hasSchedule = hasScheduleData(data);
  const schedule = { bookings: data.bookings, events: data.events, crew: data.crew, projects: data.projects };
  const balances = calculateBalances(data, today);
  const hasMoney = balances.kind === "ok";
  const hasMilestones = hasMoney && data.milestones.length > 0;
  const paymentsDue = hasMilestones ? findMilestonesDue(balances, today, lastDay) : null;
  const hasProjects = data.projects.length > 0;

  const result = {
    kind: "ok" as const,
    date: today,
    upcomingShoots: hasSchedule ? listNextShoots(schedule, today) : null,
    paymentsDueNext7Days: paymentsDue ? { totalDue: paymentsDue.reduce((sum, row) => sum + row.unpaid, 0), milestones: paymentsDue } : null,
    overdue: hasMoney ? { totalOverdue: balances.totalOverdue, unknownOverdueCount: balances.unknownOverdueCount, bookings: balances.bookings.filter((row) => (row.overdue ?? 0) > 0).sort((a, b) => (b.overdue ?? 0) - (a.overdue ?? 0)) } : null,
    deliveriesAtRisk: hasProjects ? findDeliveriesAtRisk(data.projects, today) : null,
  };
  return { result, warnings: hasMoney ? balances.warnings : [] };
}

// Every shoot on the next two dates that have one, today included, however far ahead those dates are. The date
// decides, not the status: a tentative shoot still needs planning, and a row copied from a finished booking can still
// say "Completed" though its date is ahead. Cancelled bookings never reach here (listScheduledEvents drops them)
function listNextShoots(schedule: ScheduleData, today: CalendarDate) {
  const events = listScheduledEvents(schedule)
    .filter((event) => event.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? "99:99").localeCompare(b.start ?? "99:99"));
  const dates = new Set([...new Set(events.map((event) => event.date))].slice(0, UPCOMING_SHOOT_DATES));
  return events.filter((event) => dates.has(event.date));
}
