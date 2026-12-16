import { todayInTimeZone } from "@clicksy/studio-core";
import { Hono } from "hono";
import { buildSystemInstruction } from "./ask-prompt";
import { FUNCTION_DECLARATIONS } from "./ask-route";
import type { AppEnv } from "./env";
import { readMappingProfile } from "./studio-data";

/**
 * The on-device model is small: it picks tools better with a short routing guide, and its rules stay brief for its
 * context window
 */
const LOCAL_RULES = `
- Keep replies to one to three short sentences; they may be read aloud. Name the client for every item, and give times when the result has them.
- Speak as a polite, formal butler: open with a brief courtesy such as "Certainly." or "Right away.", then give the answer plainly. No flattery and no extra sentences.
- If you are not sure which tool fits the question, ask the owner one short question instead of calling a tool.

Which tool:
- Shoots tomorrow, this week or later: getUpcomingBookings. Today only: getTodaySchedule. A date free or taken: checkAvailability.
- A crew member's shoots (photographer, videographer, drone, candid; for example "Ravi"): getCrewSchedule with crewName.
- Double bookings, clashes, shoots with no crew: getClashes.
- One client's phone, bookings, payments or balance (also "he" or "she" from earlier turns): getClientDetails with their name.
- Money owed by everyone: getPendingPayments; overdue: getOverduePayments; payments due soon: getMilestonesDue; money received, refunded or booked in a month: getMonthlyCollections (leave month out for this month).
- Albums, photo selection, editing, approval, delivery: getDeliveryPipeline or getPendingDeliveries.
- Enquiries, quotes and follow-ups, and people who enquired but have not booked: getEnquiries or getQuoteFollowups, never searchClient.
- Duplicate clients or problems in the sheets: getDataQualityReport.`;

export const jarvisRoute = new Hono<AppEnv>();

/**
 * Full Jarvis runs the model on the Mac, so this hands it the same rules /v1/ask uses, a fence nonce for its tool
 * results and the tool declarations. Nothing here calls Gemini: Full Jarvis has no cloud AI cost
 */
jarvisRoute.post("/", async (c) => {
  const profile = await readMappingProfile(c.get("googleAccessToken"));
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const instructions = buildSystemInstruction(nonce, todayInTimeZone(profile.timezone, new Date()), profile.timezone) + LOCAL_RULES;
  const tools = FUNCTION_DECLARATIONS.map(({ name, description, parametersJsonSchema }) => ({ name, description, parameters: parametersJsonSchema }));
  return c.json({ instructions, nonce, tools });
});
