import { appendRows, createTaggedSpreadsheet, findTaggedSpreadsheet } from "./google";
import { writeLog } from "./log";

const ACTIVITY_NAME = "Clicksy Activity";
const ACTIVITY_ROLE = "activity";
const HEADER = ["Time", "App", "Tool", "Result", "Correlation id"];

export type ActivityEntry = { time: Date; app: string; tool: string; result: string; correlationId: string };

/**
 * Appends one row to the owner's activity sheet, creating it on first use. Two first calls at once can each create
 * a sheet; later calls always pick the oldest, so the spare stays empty (accepted)
 */
export async function appendActivity(token: string, entry: ActivityEntry): Promise<void> {
  const row = [entry.time.toISOString(), entry.app, entry.tool, entry.result, entry.correlationId];
  const existing = await findTaggedSpreadsheet(token, ACTIVITY_ROLE);
  if (existing) return appendRows(token, existing, [row]);
  const created = await createTaggedSpreadsheet(token, ACTIVITY_NAME, ACTIVITY_ROLE);
  await appendRows(token, created, [HEADER, row]);
}

/**
 * Runs after the response is sent so logging never slows an answer. A failed append has no user left to tell,
 * so it is logged at error level to alert
 */
export function scheduleActivity(ctx: { waitUntil(promise: Promise<unknown>): void }, token: string, entry: ActivityEntry): void {
  ctx.waitUntil(
    appendActivity(token, entry).catch((err: unknown) => {
      writeLog("error", "activity append failed", { correlationId: entry.correlationId, tool: entry.tool, error: err instanceof Error ? err.message : String(err) });
    }),
  );
}
