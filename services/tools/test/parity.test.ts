import { TOOLS } from "@clicksy/studio-core";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { runInNewContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bundleForMac } from "../../../packages/studio-core/mac/build.mjs";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { LIVE_NONCE_HEADER } from "../src/tools-route";
import { EVAL_CASES, hasFigure } from "../eval/questions";
import { ACCESS_TOKEN, createFakeGoogle, FIXTURE_TABS, SPREADSHEET, TOOL_INPUTS, type FakeGoogle } from "./fake-google";
import { app, buildEnv, signIdToken } from "./helpers";

/**
 * The Mac answers Full Jarvis from its local copy through the studio-core bundle; the Worker answers every other mode.
 * Both must give byte-identical results. This runs the bundle in a bare V8 context (no TextEncoder, no Web Crypto,
 * like JavaScriptCore) and writes the cases the Mac's Swift parity test replays in real JavaScriptCore
 */
const NOW = "2026-03-01T04:30:00.000Z";
const NONCE = "0123456789abcdef0123456789abcdef";
export const PARITY_CASES_FILE = new URL("../../../apps/mac/build/parity-cases.json", import.meta.url).pathname;

type Core = { readPlan(text: string): string; loadCopy(text: string): string; runTool(text: string): Promise<string>; jarvisSession(text: string): Promise<string> };
type Reply = { ok: boolean; value?: Record<string, unknown>; code?: string };

const CASES: { name: string; input: Record<string, unknown> }[] = [];
for (const tool of TOOLS) CASES.push({ name: tool.name, input: TOOL_INPUTS[tool.name] ?? {} });
for (const evalCase of EVAL_CASES) {
  if (evalCase.expect !== "answer" || !evalCase.tools[0]) continue;
  const name = evalCase.tools[0];
  const input = evalCase.input ?? TOOL_INPUTS[name] ?? {};
  if (!CASES.some((known) => known.name === name && JSON.stringify(known.input) === JSON.stringify(input))) CASES.push({ name, input });
}

/**
 * Full Jarvis answers a one-tool question with a sentence built from the card (M10). For each T6 question that one
 * tool answers, the Mac test checks that sentence holds the figures the evaluation expects, matched as the evaluation
 * matches them: lower case, spaces and commas ignored, any one of a figure's accepted forms
 */
const FIGURE_CHECKS = EVAL_CASES.flatMap((evalCase) => {
  if (evalCase.expect !== "answer" || evalCase.turns || evalCase.injectEnquiry || !evalCase.tools[0]) return [];
  const name = evalCase.tools[0];
  return [{ id: evalCase.id, name, input: evalCase.input ?? TOOL_INPUTS[name] ?? {}, figures: evalCase.figures.map((figure) => (Array.isArray(figure) ? figure : [figure])) }];
});

let google: FakeGoogle;
let core: Core;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  google = await createFakeGoogle();
  vi.stubGlobal("fetch", google.fetch);
  const sandbox: Record<string, unknown> = {
    __clicksySha256Hex: (bytes: number[]) => createHash("sha256").update(Uint8Array.from(bytes)).digest("hex"),
  };
  runInNewContext(await bundleForMac(), sandbox);
  core = sandbox.ClicksyCore as Core;
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** What the Mac stores per spreadsheet: the mapped tabs and Google's batchGet reply for them */
function fixtureSpreadsheets() {
  const plan = JSON.parse(core.readPlan(google.mapping ?? "")) as Reply;
  const reads = (plan.value?.reads ?? []) as { spreadsheetId: string; tabs: string[] }[];
  return reads.map((read) => ({ spreadsheetId: read.spreadsheetId, tabs: read.tabs, batchGet: { valueRanges: read.tabs.map((tab) => ({ values: google.tabs.get(tab) ?? [] })) } }));
}

function loadFixtureCopy(): Reply {
  return JSON.parse(core.loadCopy(JSON.stringify({ profile: JSON.parse(google.mapping ?? "null"), spreadsheets: fixtureSpreadsheets() }))) as Reply;
}

async function askWorker(name: string, input: Record<string, unknown>) {
  const init = {
    method: "POST",
    headers: { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN, [LIVE_NONCE_HEADER]: NONCE, "Content-Type": "application/json" },
    body: JSON.stringify(input),
  };
  const res = await app.request(`/v1/tools/${name}`, init, buildEnv(), { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as never);
  const { syncedAt: _syncedAt, ...body } = (await res.json()) as Record<string, unknown>;
  return body;
}

describe("studio-core bundle for the Mac", () => {
  it("plans one batched read per spreadsheet with the Worker's ranges", () => {
    const plan = JSON.parse(core.readPlan(google.mapping ?? "")) as Reply;
    expect(plan.value).toEqual({ timezone: "Asia/Kolkata", reads: [{ spreadsheetId: SPREADSHEET, tabs: FIXTURE_TABS.map((tab) => tab.tab), ranges: FIXTURE_TABS.map((tab) => `'${tab.tab}'!1:10001`), isOptional: false }] });
  });

  it("refuses a mapping file that is not valid", () => {
    expect(JSON.parse(core.readPlan("{ not json"))).toMatchObject({ ok: false, code: "MAPPING_INVALID" });
  });

  it("gives every tool the Worker's exact result, sources, warnings and model text", async () => {
    expect(loadFixtureCopy()).toMatchObject({ ok: true });
    const expected = [];
    for (const { name, input } of CASES) {
      const worker = await askWorker(name, input);
      const mac = JSON.parse(await core.runTool(JSON.stringify({ name, input, now: NOW, nonce: NONCE }))) as Reply;
      expect(mac.ok, name).toBe(true);
      expect(JSON.stringify(mac.value), name).toBe(JSON.stringify(worker));
      expected.push({ name, input, expected: worker });
    }
    // Replayed in JavaScriptCore by apps/mac/Tests/ClicksyKitTests/LocalCopyTests.swift
    const spreadsheets = fixtureSpreadsheets().map(({ spreadsheetId, tabs, batchGet }) => ({ spreadsheetId, tabs, batchGet: JSON.stringify(batchGet) }));
    await mkdir(dirname(PARITY_CASES_FILE), { recursive: true });
    await writeFile(PARITY_CASES_FILE, JSON.stringify({ now: NOW, nonce: NONCE, mapping: google.mapping, spreadsheets, cases: expected, figureChecks: FIGURE_CHECKS }, null, 1));
  });

  it("checks figures the way the evaluation scores them", () => {
    expect(FIGURE_CHECKS.length).toBeGreaterThan(40);
    expect(hasFigure("Meera Iyer, at Taj, 1 Mar 2026, 10:00", ["10:00", "10am"])).toBe(true);
  });

  it("gives the on-device model the Worker's Jarvis session", async () => {
    const init = { method: "POST", headers: { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN }, body: "{}" };
    const res = await app.request("/v1/jarvis/session", init, buildEnv(), { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as never);
    const worker = (await res.json()) as { nonce: string };
    const mac = JSON.parse(await core.jarvisSession(JSON.stringify({ now: NOW, nonce: worker.nonce }))) as Reply;
    expect(JSON.stringify(mac.value)).toBe(JSON.stringify(worker));
  });

  it("refuses unknown tools, bad input and a bad session id the way the Worker does", async () => {
    const run = async (request: object) => JSON.parse(await core.runTool(JSON.stringify({ now: NOW, nonce: NONCE, input: {}, ...request }))) as Reply;
    expect(await run({ name: "dropTables" })).toMatchObject({ ok: false, code: "TOOL_NOT_FOUND" });
    expect(await run({ name: "checkAvailability", input: { date: "tomorrow" } })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
    expect(await run({ name: "getPendingPayments", nonce: "</sheet-data>" })).toMatchObject({ ok: false, code: "INVALID_INPUT" });
  });
});
