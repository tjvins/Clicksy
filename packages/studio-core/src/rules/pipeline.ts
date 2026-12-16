import { addDays, type CalendarDate } from "../dates";
import { noRecords, type ProjectRecord, type RuleResult } from "./records";

export const PIPELINE_STAGES = ["backup", "selection", "editing", "albumDesign", "approval", "printing", "delivery"] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const APPROVAL_WAIT_LIMIT_DAYS = 14;
export const DELIVERY_RISK_WINDOW_DAYS = 7;

export type ProjectProgress = ProjectRecord & {
  isDelivered: boolean;
  /** First tracked stage not marked done; null once every tracked stage is done */
  currentStage: PipelineStage | null;
};

/** Stages the studio tracks: a column that is unmapped or empty on every row says nothing about progress */
export function listTrackedStages(projects: readonly ProjectRecord[]): PipelineStage[] {
  return PIPELINE_STAGES.filter((stage) => projects.some((project) => project[stage] !== null));
}

export function listOpenProjects(projects: readonly ProjectRecord[]): ProjectProgress[] {
  const tracked = listTrackedStages(projects);
  return projects
    .map((project) => {
      const isDelivered = project.delivery === "done" || project.deliveredDate !== null;
      const currentStage = isDelivered ? null : (tracked.find((stage) => project[stage] !== "done") ?? null);
      return { ...project, isDelivered, currentStage };
    })
    .filter((project) => !project.isDelivered);
}

/** Open projects where the client has not sent their selection yet; no records when selection is not tracked */
export function findSelectionPending(projects: readonly ProjectRecord[]): RuleResult<{ projects: ProjectProgress[] }> {
  if (!listTrackedStages(projects).includes("selection")) return noRecords("no selection status recorded");
  return { kind: "ok", projects: listOpenProjects(projects).filter((project) => project.selection !== "done"), warnings: [] };
}

export type ApprovalWaits = {
  /** Waiting for approval since more than 14 days before today */
  overdue: (ProjectProgress & { waitingDays: number })[];
  /** Waiting for approval with no sent date, so the wait cannot be measured */
  unknownSince: ProjectProgress[];
};

export function findApprovalWaits(projects: readonly ProjectRecord[], today: CalendarDate): ApprovalWaits {
  const waiting = listOpenProjects(projects).filter((project) => project.approval === "waiting_approval");
  return {
    overdue: waiting
      .filter((project) => project.approvalSentDate !== null && project.approvalSentDate < addDays(today, -APPROVAL_WAIT_LIMIT_DAYS))
      .map((project) => ({ ...project, waitingDays: daysBetween(project.approvalSentDate ?? today, today) })),
    unknownSince: waiting.filter((project) => project.approvalSentDate === null),
  };
}

export type DeliveryRisk = ProjectProgress & { promisedDate: CalendarDate; isLate: boolean };

/** Undelivered projects promised within the next 7 days, plus those already past their promised date */
export function findDeliveriesAtRisk(projects: readonly ProjectRecord[], today: CalendarDate): DeliveryRisk[] {
  const horizon = addDays(today, DELIVERY_RISK_WINDOW_DAYS);
  return listOpenProjects(projects)
    .filter((project): project is DeliveryRisk => project.promisedDate !== null && project.promisedDate <= horizon)
    .map((project) => ({ ...project, isLate: project.promisedDate < today }))
    .sort((a, b) => a.promisedDate.localeCompare(b.promisedDate));
}

export function countByStage(projects: readonly ProjectRecord[]): Record<PipelineStage, number> {
  const counts = Object.fromEntries(PIPELINE_STAGES.map((stage) => [stage, 0])) as Record<PipelineStage, number>;
  for (const project of listOpenProjects(projects)) if (project.currentStage) counts[project.currentStage] += 1;
  return counts;
}

function daysBetween(from: CalendarDate, to: CalendarDate): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}
