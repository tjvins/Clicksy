import { TOOLS } from "@clicksy/studio-core";
import { Hono } from "hono";
import { z } from "zod";
import { appendActivityRows } from "./activity";
import type { AppEnv } from "./env";
import { AppError } from "./errors";

/** Answers the Mac worked out from its local copy; the row says so, apart from answers the service gave */
export const LOCAL_APP = "Mac app (on this Mac)";
export const MAX_ACTIVITY_ROWS = 100;

const TOOL_NAMES: [string, ...string[]] = ["(unknown tool)", ...TOOLS.map((tool) => tool.name)];

// Every field is checked against what the Mac can honestly send, so a row can never carry sheet text or a formula
const activityInput = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        time: z.iso.datetime({ offset: true }),
        tool: z.enum(TOOL_NAMES),
        result: z.string().regex(/^[A-Za-z_]{1,40}$/),
        correlationId: z.uuid(),
      }),
    )
    .min(1)
    .max(MAX_ACTIVITY_ROWS),
});

export const activityRoute = new Hono<AppEnv>();

/**
 * Activity rows for tool calls the Mac answered from its local copy, queued while offline and sent in order once
 * online. Appended before replying, so the Mac drops its queue only after Google has the rows
 */
activityRoute.post("/", async (c) => {
  const input = activityInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new AppError(400, "INVALID_INPUT", `Send 1 to ${MAX_ACTIVITY_ROWS} activity rows with a time, tool, result and correlation id`);
  const entries = input.data.rows.map((row) => ({ time: new Date(row.time), app: LOCAL_APP, tool: row.tool, result: row.result, correlationId: row.correlationId }));
  await appendActivityRows(c.get("googleAccessToken"), entries);
  return c.json({ appended: entries.length });
});
