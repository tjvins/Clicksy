import { CHANGE_TOOLS } from "@clicksy/studio-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { ACCESS_TOKEN, createFakeGoogle, type FakeGoogle } from "./fake-google";
import { app, buildEnv, signIdToken } from "./helpers";

const NOW = new Date("2026-03-01T04:30:00Z");

let google: FakeGoogle;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  google = await createFakeGoogle();
  vi.stubGlobal("fetch", google.fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function post(headers: Record<string, string>) {
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };
  const res = await app.request("/v1/jarvis/session", { method: "POST", headers }, buildEnv({ GEMINI_API_KEY: "test-gemini-key" }), ctx as never);
  return { status: res.status, body: (await res.json()) as { instructions?: string; nonce?: string; tools?: { name: string; parameters: unknown }[]; generalWords?: string[]; error?: { code: string } } };
}

async function signedIn() {
  return { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN };
}

describe("POST /v1/jarvis/session", () => {
  it("gives the on-device model the Clicksy rules, a fence nonce, the 19 named tools and the owner's general column words", async () => {
    const { status, body } = await post(await signedIn());
    expect(status).toBe(200);
    expect(body.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(body.instructions).toContain("Today is 2026-03-01 in Asia/Kolkata");
    expect(body.instructions).toContain(`<sheet-data-${String(body.nonce)}>`);
    expect(body.tools).toHaveLength(19);
    expect(body.generalWords).toEqual(expect.any(Array));
    expect(body.tools?.find((tool) => tool.name === "checkAvailability")?.parameters).toMatchObject({ required: ["date"] });
  });

  it("gives the on-device model no change tool and hands every change request to Gemini", async () => {
    const { body } = await post(await signedIn());
    expect(body.tools?.some((tool) => CHANGE_TOOLS.some((change) => change.name === tool.name))).toBe(false);
    expect(body.instructions).toContain("add, record, change, move or cancel anything, answer with exactly the word HANDOFF");
  });

  it("never calls Gemini, so Full Jarvis has no cloud AI cost", async () => {
    await post(await signedIn());
    expect(google.geminiRequests).toHaveLength(0);
  });

  it("refuses a caller without a Google sign-in", async () => {
    const { status, body } = await post({});
    expect(status).toBe(401);
    expect(body.error?.code).toBeDefined();
  });
});
