import { buildJarvisSession, findGeneralWords, todayInTimeZone } from "@clicksy/studio-core";
import { Hono } from "hono";
import type { AppEnv } from "./env";
import { loadStudioData, readMappingProfile } from "./studio-data";

export const jarvisRoute = new Hono<AppEnv>();

/**
 * Full Jarvis runs the model on the Mac, so this hands it the same rules /v1/ask uses, a fence nonce for its tool
 * results and the tool declarations. Nothing here calls Gemini: Full Jarvis has no cloud AI cost
 */
jarvisRoute.post("/", async (c) => {
  const token = c.get("googleAccessToken");
  const profile = await readMappingProfile(token);
  // Every tab's headers, so the Mac can send a question about a column no named tool reads straight to Gemini
  const data = await loadStudioData(token, profile, [], undefined, true);
  const nonce = crypto.randomUUID().replace(/-/g, "");
  return c.json(buildJarvisSession(nonce, todayInTimeZone(profile.timezone, new Date()), profile.timezone, findGeneralWords(profile, data.tabs)));
});
