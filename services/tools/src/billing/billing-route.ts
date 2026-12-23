import { Hono } from "hono";
import type { AppEnv } from "../env";
import { ledgerFor, readBillingSettings } from "./meter";

export const billingRoute = new Hono<AppEnv>();

/** The Usage tab (M19): questions and Live time of the month, packs, free counts, 30 days; never tokens or cost */
billingRoute.get("/usage", async (c) => {
  const settings = await readBillingSettings(c.env);
  return c.json(await (await ledgerFor(c.env, c.get("studioId"))).readUsage(settings));
});
