import { z } from "zod";
import { AppError } from "./errors";
import { writeLog } from "./log";

/** Text model for Hybrid and typed questions; S1 confirms the id and latency against the budget */
const MODEL = "gemini-3.8-flash";
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

/** Gemini's status word and message (model or setup problems, never studio data), capped for the log */
export async function readGeminiError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { status?: string; message?: string } } | null;
  return `${body?.error?.status ?? ""} ${body?.error?.message ?? ""}`.trim().slice(0, 200);
}

export type GeminiPart =
  | { text: string; thoughtSignature?: string }
  | { functionCall: { name: string; args?: Record<string, unknown> }; thoughtSignature?: string }
  | { functionResponse: { name: string; response: Record<string, unknown> } };
export type GeminiContent = { role: "user" | "model"; parts: GeminiPart[] };
export type FunctionDeclaration = { name: string; description: string; parametersJsonSchema: unknown };

const tokenCount = z.number().int().nonnegative().catch(0).default(0);
const usageMetadataSchema = z.object({
  promptTokenCount: tokenCount,
  cachedContentTokenCount: tokenCount,
  candidatesTokenCount: tokenCount,
  thoughtsTokenCount: tokenCount,
  toolUsePromptTokenCount: tokenCount,
});

const responseSchema = z.object({
  candidates: z
    .array(z.object({ content: z.object({ parts: z.array(z.looseObject({})).default([]) }).optional(), finishReason: z.string().optional() }))
    .default([]),
  usageMetadata: usageMetadataSchema.optional(),
});

/**
 * Gemini's own token counts, summed over every call made for one question or drop. Logged per question (the cost
 * per question measured in S3) and the basis for settling a charge (T12); never shown to the owner, who sees questions
 */
export class GeminiUsage {
  calls = 0;
  promptTokens = 0;
  cachedTokens = 0;
  outputTokens = 0;
  thoughtTokens = 0;

  add(metadata: z.infer<typeof usageMetadataSchema> | undefined): void {
    this.calls += 1;
    if (!metadata) return;
    this.promptTokens += metadata.promptTokenCount + metadata.toolUsePromptTokenCount;
    this.cachedTokens += metadata.cachedContentTokenCount;
    this.outputTokens += metadata.candidatesTokenCount;
    this.thoughtTokens += metadata.thoughtsTokenCount;
  }

  /** The counts a charge is settled from (T12); thinking is billed as output */
  tokens(): { prompt: number; cached: number; output: number } {
    return { prompt: this.promptTokens, cached: this.cachedTokens, output: this.outputTokens + this.thoughtTokens };
  }

  /** The log line's fields; counts only, never the question or answer. Named without "token", which the log redacts */
  toLog(): Record<string, number> {
    return { geminiCalls: this.calls, geminiPrompt: this.promptTokens, geminiCached: this.cachedTokens, geminiOutput: this.outputTokens, geminiThoughts: this.thoughtTokens };
  }
}

const SLOW = () => new AppError(503, "AI_BUSY", "The AI service is slow right now. Try again in a minute");

// A hung Gemini call must end before the Mac app's own wait does, so the owner gets this message, not "offline"
async function callGemini(init: RequestInit, signal: AbortSignal): Promise<Response> {
  try {
    return await fetch(ENDPOINT, { ...init, signal });
  } catch (error) {
    if (signal.aborted) {
      writeLog("warn", "gemini timed out", {});
      throw SLOW();
    }
    throw error;
  }
}

/**
 * One JSON answer shaped by `schema` (structured output). The caller validates it: the schema guides, it does not guarantee.
 * `skipThinking` is for plain extraction from a file: with thinking on, a detailed invitation photo ran past the read deadline
 */
export async function generateJson(apiKey: string, request: { system: string; text: string; schema: unknown; signal: AbortSignal; usage: GeminiUsage; file?: { mimeType: string; data: string }; skipThinking?: boolean }): Promise<unknown> {
  const parts = [...(request.file ? [{ inlineData: request.file }] : []), { text: request.text }];
  const res = await callGemini({
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseJsonSchema: request.schema,
        ...(request.skipThinking ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
      },
    }),
  }, request.signal);
  if (!res.ok) {
    writeLog("warn", "gemini refused", { geminiStatus: res.status, geminiError: await readGeminiError(res) });
    if (res.status === 429 || res.status === 503) throw new AppError(503, "AI_BUSY", "The AI service is busy. Try again in a minute");
    throw new AppError(502, "AI_UNAVAILABLE", "The AI service did not answer. Try again");
  }
  const parsed = responseSchema.safeParse(await res.json());
  request.usage.add(parsed.success ? parsed.data.usageMetadata : undefined);
  const answer = parsed.success ? (parsed.data.candidates[0]?.content?.parts ?? []) : [];
  const text = answer.flatMap((part) => (typeof part.text === "string" && part.thought !== true ? [part.text] : [])).join("");
  try {
    return JSON.parse(text);
  } catch {
    // A cut-off or non-JSON answer is the same failure for the caller as no answer
    writeLog("warn", "gemini returned no JSON", { finishReason: parsed.success ? (parsed.data.candidates[0]?.finishReason ?? "none") : "unparsed", length: text.length });
    throw new AppError(502, "AI_NO_ANSWER", "The AI service did not answer. Try again");
  }
}

/** One model turn. Parts are passed back to Gemini unchanged on the next turn, thought signatures included */
export async function generateContent(apiKey: string, request: { system: string; contents: GeminiContent[]; tools: FunctionDeclaration[]; signal: AbortSignal; usage: GeminiUsage }): Promise<GeminiContent> {
  const res = await callGemini({
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: request.contents,
      tools: [{ functionDeclarations: request.tools }],
      toolConfig: { functionCallingConfig: { mode: "AUTO" } },
      generationConfig: { temperature: 0, thinkingConfig: { thinkingBudget: 0 } },
    }),
  }, request.signal);
  if (!res.ok) {
    writeLog("warn", "gemini refused", { geminiStatus: res.status, geminiError: await readGeminiError(res) });
    if (res.status === 429 || res.status === 503) throw new AppError(503, "AI_BUSY", "The AI service is busy. Try again in a minute");
    throw new AppError(502, "AI_UNAVAILABLE", "The AI service did not answer. Try again");
  }
  const parsed = responseSchema.safeParse(await res.json());
  request.usage.add(parsed.success ? parsed.data.usageMetadata : undefined);
  const candidate = parsed.success ? parsed.data.candidates[0] : undefined;
  if (!candidate?.content) {
    writeLog("warn", "gemini returned no content", { finishReason: candidate?.finishReason ?? "none" });
    throw new AppError(502, "AI_NO_ANSWER", "phOS could not answer that. Try asking another way");
  }
  return { role: "model", parts: candidate.content.parts as GeminiPart[] };
}
