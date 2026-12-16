import { appendRows, createTaggedSpreadsheet, findTaggedSpreadsheet, readRange, writeCells } from "./google";
import { writeLog } from "./log";

const ACTIVITY_NAME = "Clicksy Activity";
const ACTIVITY_ROLE = "activity";
const HEADER = ["Time", "App", "Tool", "Result", "Correlation id", "Change"];

/** `change`: what an applied change wrote (action, tab, row, each field before to after); empty for reads */
export type ActivityEntry = { time: Date; app: string; tool: string; result: string; correlationId: string; change?: string };

/**
 * Appends one row to the owner's activity sheet, creating it on first use. Two first calls at once can each create
 * a sheet; later calls always pick the oldest, so the spare stays empty (accepted)
 */
export async function appendActivity(token: string, entry: ActivityEntry): Promise<void> {
  return appendActivityRows(token, [entry]);
}

/** Rows in the given order, in one append, so a batch queued offline lands together and in sequence */
export async function appendActivityRows(token: string, entries: readonly ActivityEntry[]): Promise<void> {
  const rows = entries.map((entry) => [entry.time.toISOString(), entry.app, entry.tool, entry.result, entry.correlationId, ...(entry.change ? [entry.change] : [])]);
  const existing = await findTaggedSpreadsheet(token, ACTIVITY_ROLE);
  if (existing) return appendRows(token, existing, rows);
  const created = await createTaggedSpreadsheet(token, ACTIVITY_NAME, ACTIVITY_ROLE);
  await appendRows(token, created, [HEADER, ...rows]);
}

/** The first row for this correlation id (a change's proposal id) whose Result is one of `results`, or null */
export async function findActivityResult(token: string, correlationId: string, results: ReadonlySet<string>): Promise<{ result: string; change: string } | null> {
  const existing = await findTaggedSpreadsheet(token, ACTIVITY_ROLE);
  if (!existing) return null;
  const rows = await readRange(token, existing, "D:F");
  const row = rows.find((cells) => cells[1] === correlationId && results.has(String(cells[0])));
  return row ? { result: String(row[0] ?? ""), change: String(row[2] ?? "") } : null;
}

/**
 * A change row, appended before the reply so a second Confirm finds it. A sheet made before T9 gets its Change header
 */
export async function appendChangeActivity(token: string, entry: ActivityEntry): Promise<void> {
  const existing = await findTaggedSpreadsheet(token, ACTIVITY_ROLE);
  if (existing) {
    const [header = []] = await readRange(token, existing, "F1");
    if (header[0] !== "Change") await writeCells(token, existing, [{ range: "F1", value: "Change" }]);
  }
  await appendActivity(token, entry);
}

type WaitUntil = { waitUntil(promise: Promise<unknown>): void };

// One question can call several tools; their rows are appended one after another so the first call alone creates the sheet
const lastAppend = new WeakMap<WaitUntil, Promise<void>>();

/**
 * Runs after the response is sent so logging never slows an answer. A failed append has no user left to tell,
 * so it is logged at error level to alert
 */
export function scheduleActivity(ctx: WaitUntil, token: string, entry: ActivityEntry): void {
  const append = (lastAppend.get(ctx) ?? Promise.resolve()).then(() =>
    appendActivity(token, entry).catch((err: unknown) => {
      writeLog("error", "activity append failed", { correlationId: entry.correlationId, tool: entry.tool, error: err instanceof Error ? err.message : String(err) });
    }),
  );
  lastAppend.set(ctx, append);
  ctx.waitUntil(append);
}
