import { z } from "zod";
import { AppError } from "./errors";
import { writeLog } from "./log";

/** Text model for Hybrid and typed questions; S1 confirms the id and latency against the budget */
const MODEL = "gemini-2.5-flash";
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

export type GeminiPart =
  | { text: string; thoughtSignature?: string }
  | { functionCall: { name: string; args?: Record<string, unknown> }; thoughtSignature?: string }
  | { functionResponse: { name: string; response: Record<string, unknown> } };
export type GeminiContent = { role: "user" | "model"; parts: GeminiPart[] };
export type FunctionDeclaration = { name: string; description: string; parametersJsonSchema: unknown };

const responseSchema = z.object({
  candidates: z
    .array(z.object({ content: z.object({ parts: z.array(z.looseObject({})).default([]) }).optional(), finishReason: z.string().optional() }))
    .default([]),
});

/** One model turn. Parts are passed back to Gemini unchanged on the next turn, thought signatures included */
export async function generateContent(apiKey: string, request: { system: string; contents: GeminiContent[]; tools: FunctionDeclaration[] }): Promise<GeminiContent> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: request.contents,
      tools: [{ functionDeclarations: request.tools }],
      toolConfig: { functionCallingConfig: { mode: "AUTO" } },
      generationConfig: { temperature: 0, thinkingConfig: { thinkingBudget: 0 } },
    }),
  });
  if (!res.ok) {
    writeLog("warn", "gemini refused", { geminiStatus: res.status });
    if (res.status === 429 || res.status === 503) throw new AppError(503, "AI_BUSY", "The AI service is busy. Try again in a minute");
    throw new AppError(502, "AI_UNAVAILABLE", "The AI service did not answer. Try again");
  }
  const parsed = responseSchema.safeParse(await res.json());
  const candidate = parsed.success ? parsed.data.candidates[0] : undefined;
  if (!candidate?.content) {
    writeLog("warn", "gemini returned no content", { finishReason: candidate?.finishReason ?? "none" });
    throw new AppError(502, "AI_NO_ANSWER", "Clicksy could not answer that. Try asking another way");
  }
  return { role: "model", parts: candidate.content.parts as GeminiPart[] };
}
