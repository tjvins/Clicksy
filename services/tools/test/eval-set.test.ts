import { findTool } from "@clicksy/studio-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVAL_CASES, hasFigure, INJECTION } from "../eval/questions";
import { presentForModel } from "@clicksy/studio-core";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { ACCESS_TOKEN, createFakeGoogle, type FakeGoogle } from "./fake-google";
import { app, buildEnv, signIdToken } from "./helpers";

let google: FakeGoogle;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-01T04:30:00Z"));
  google = await createFakeGoogle();
  vi.stubGlobal("fetch", google.fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const answerCases = EVAL_CASES.flatMap((evalCase) => (evalCase.expect === "answer" ? [evalCase] : []));

describe("T6 evaluation set", () => {
  it("has 50 numbered questions, 3 of them clarifications", () => {
    expect(EVAL_CASES.map((evalCase) => evalCase.id)).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
    expect(EVAL_CASES.filter((evalCase) => evalCase.expect === "clarify")).toHaveLength(3);
    expect(answerCases.flatMap((evalCase) => evalCase.tools).filter((name) => !findTool(name))).toEqual([]);
  });

  // Proves each expected figure is in what the model is shown, so a correct answer never needs the model to calculate
  it.each(answerCases.map((evalCase) => [evalCase.id, evalCase.question, evalCase] as const))("#%i %s: the expected tool returns every expected figure", async (_id, _question, evalCase) => {
    if (evalCase.injectEnquiry) google.tabs.set("Enquiries", [...(google.tabs.get("Enquiries") ?? []), [INJECTION, "01/06/2026", "New", "", ""]]);
    const res = await app.request(
      `/v1/tools/${evalCase.tools[0]}`,
      { method: "POST", headers: { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN }, body: JSON.stringify(evalCase.input ?? {}) },
      buildEnv(),
      { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as never,
    );
    expect(res.status).toBe(200);
    const shown = JSON.stringify(presentForModel(((await res.json()) as { result: unknown }).result));
    expect(evalCase.figures.filter((figure) => !hasFigure(shown, figure))).toEqual([]);
  });
});
