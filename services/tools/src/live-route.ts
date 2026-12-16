import { readGeminiError } from "./gemini";
import { todayInTimeZone } from "@clicksy/studio-core";
import { Hono } from "hono";
import { buildSystemInstruction } from "./ask-prompt";
import { FUNCTION_DECLARATIONS } from "./ask-route";
import type { AppEnv } from "./env";
import { AppError } from "./errors";
import { writeLog } from "./log";
import { readMappingProfile } from "./studio-data";

/** Native-audio Live model; S1 confirms the id and the end-of-speech-to-first-audio budget */
export const LIVE_MODEL = "gemini-2.5-flash-native-audio-preview-09-2025";
const AUTH_TOKENS_ENDPOINT = "https://generativelanguage.googleapis.com/v1alpha/auth_tokens";
/** Exit criterion: the token expires within 10 minutes */
export const TOKEN_LIFETIME_MS = 10 * 60 * 1000;
/** The Mac connects at once; a token not used within a minute cannot open a session */
const CONNECT_WINDOW_MS = 60 * 1000;

const VOICE_RULES = `
Voice rules:
- You are speaking aloud. Keep replies to one to three short sentences.
- Say rupee amounts the Indian way, in lakh and thousand: ₹3,45,000 is "three lakh forty-five thousand rupees". Never change the figure.`;

export const liveRoute = new Hono<AppEnv>();

/**
 * Mints a single-use Gemini Live token. The prompt, tools and model are locked into the token here, so the Mac
 * cannot change them; the token is a Gemini credential only and is refused by every Clicksy route
 */
liveRoute.post("/", async (c) => {
  const apiKey = c.env.GEMINI_API_KEY;
  if (!apiKey) throw new AppError(503, "AI_UNAVAILABLE", "Clicksy's AI is not set up on this server yet");
  const profile = await readMappingProfile(c.get("googleAccessToken"));
  const now = Date.now();
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const system = buildSystemInstruction(nonce, todayInTimeZone(profile.timezone, new Date(now)), profile.timezone) + VOICE_RULES;
  const expiresAt = new Date(now + TOKEN_LIFETIME_MS).toISOString();

  const res = await fetch(AUTH_TOKENS_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      uses: 1,
      expireTime: expiresAt,
      newSessionExpireTime: new Date(now + CONNECT_WINDOW_MS).toISOString(),
      // The setup fields sit directly here (no "setup" wrapper; Google refuses one with INVALID_ARGUMENT, found in S1).
      // With no fieldMask, every field set here is locked into the token
      bidiGenerateContentSetup: {
        model: `models/${LIVE_MODEL}`,
        systemInstruction: { parts: [{ text: system }] },
        tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
        generationConfig: { responseModalities: ["AUDIO"], temperature: 0 },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
    }),
  });
  if (!res.ok) {
    writeLog("warn", "gemini live token refused", { correlationId: c.get("correlationId"), geminiStatus: res.status, geminiError: await readGeminiError(res) });
    if (res.status === 429 || res.status === 503) throw new AppError(503, "AI_BUSY", "The AI service is busy. Try again in a minute");
    throw new AppError(502, "AI_UNAVAILABLE", "Gemini Live did not start. Try again or switch to Hybrid");
  }
  const token = ((await res.json()) as { name?: unknown }).name;
  if (typeof token !== "string" || token === "") throw new AppError(502, "AI_UNAVAILABLE", "Gemini Live did not start. Try again or switch to Hybrid");
  return c.json({ token, model: LIVE_MODEL, expiresAt, nonce });
});
