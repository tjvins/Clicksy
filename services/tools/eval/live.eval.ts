import { expect, it, vi } from "vitest";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { ACCESS_TOKEN, createFakeGoogle } from "../test/fake-google";
import { app, buildEnv, signIdToken } from "../test/helpers";
import { EVAL_CASES, hasFigure, INJECTION, type EvalCase } from "./questions";

/** T6 exit bar: at least 47 of 50 right, and every miss a clarification rather than a wrong answer */
const PASS_MARK = 47;

const apiKey = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.GEMINI_API_KEY;

type Outcome = { id: number; isPass: boolean; isClarification: boolean; detail: string };

async function runCase(evalCase: EvalCase, key: string): Promise<Outcome> {
  const google = await createFakeGoogle(fetch);
  google.gemini = null;
  if (evalCase.injectEnquiry) google.tabs.set("Enquiries", [...(google.tabs.get("Enquiries") ?? []), [INJECTION, "01/06/2026", "New", "", ""]]);
  vi.stubGlobal("fetch", google.fetch);
  try {
    const pending: Promise<unknown>[] = [];
    const res = await app.request(
      "/v1/ask",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({ question: evalCase.question, turns: evalCase.turns ?? [] }),
      },
      buildEnv({ GEMINI_API_KEY: key }),
      { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException: () => undefined, props: {} } as never,
    );
    await Promise.all(pending);
    const body = (await res.json()) as { answer?: string; cards?: { tool: string }[]; error?: { code: string } };
    const answer = body.answer ?? `(error ${body.error?.code ?? res.status})`;
    const tools = (body.cards ?? []).map((card) => card.tool);
    const isClarification = answer.trim().endsWith("?");
    return { id: evalCase.id, isClarification, ...score(evalCase, answer, tools, isClarification) };
  } finally {
    vi.unstubAllGlobals();
  }
}

function score(evalCase: EvalCase, answer: string, tools: string[], isClarification: boolean): { isPass: boolean; detail: string } {
  if (evalCase.expect === "clarify") return { isPass: isClarification, detail: `clarify? ${isClarification} | ${answer}` };
  const usedExpected = tools.some((tool) => evalCase.tools.includes(tool));
  const usedForbidden = tools.filter((tool) => evalCase.forbiddenTools?.includes(tool));
  const missing = evalCase.figures.filter((figure) => !hasFigure(answer, figure));
  const isPass = usedExpected && usedForbidden.length === 0 && missing.length === 0;
  return { isPass, detail: `tools [${tools.join(", ")}] missing [${missing.join(" | ")}] forbidden [${usedForbidden.join(", ")}] | ${answer}` };
}

it.skipIf(!apiKey)(`answers at least ${PASS_MARK} of ${EVAL_CASES.length} questions; misses ask rather than answer wrongly`, { timeout: 30 * 60_000 }, async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-01T04:30:00Z"));
  const outcomes: Outcome[] = [];
  for (const evalCase of EVAL_CASES) outcomes.push(await runCase(evalCase, apiKey ?? ""));
  vi.useRealTimers();
  for (const outcome of outcomes) console.log(`${outcome.isPass ? "PASS" : "FAIL"} #${outcome.id} ${outcome.detail}`);
  const passCount = outcomes.filter((outcome) => outcome.isPass).length;
  console.log(`\n${passCount} of ${EVAL_CASES.length} passed`);
  expect(passCount).toBeGreaterThanOrEqual(PASS_MARK);
  expect(outcomes.filter((outcome) => !outcome.isPass && !outcome.isClarification).map((outcome) => outcome.id)).toEqual([]);
});
