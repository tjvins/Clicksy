import { buildJarvisSession, todayInTimeZone } from "@clicksy/studio-core";
import { Hono } from "hono";
import type { AppEnv } from "./env";
import { readMappingProfile } from "./studio-data";

export const jarvisRoute = new Hono<AppEnv>();

/**
 * Full Jarvis runs the model on the Mac, so this hands it the same rules /v1/ask uses, a fence nonce for its tool
 * results and the tool declarations. Nothing here calls Gemini: Full Jarvis has no cloud AI cost
 */
jarvisRoute.post("/", async (c) => {
  const profile = await readMappingProfile(c.get("googleAccessToken"));
  const nonce = crypto.randomUUID().replace(/-/g, "");
  return c.json(buildJarvisSession(nonce, todayInTimeZone(profile.timezone, new Date()), profile.timezone));
});
