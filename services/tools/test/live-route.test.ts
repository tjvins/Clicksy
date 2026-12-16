import { CHANGE_TOOLS } from "@clicksy/studio-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import type { Env } from "../src/env";
import { LIVE_MODEL, TOKEN_LIFETIME_MS } from "../src/live-route";
import { LIVE_NONCE_HEADER } from "../src/tools-route";
import { ACCESS_TOKEN, createFakeGoogle, type FakeGoogle } from "./fake-google";
import { app, buildEnv, signIdToken } from "./helpers";

const NOW = new Date("2026-03-01T04:30:00Z");
const LIVE_TOKEN = "auth_tokens/live-test-token";

let google: FakeGoogle;
let pending: Promise<unknown>[];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  google = await createFakeGoogle();
  google.gemini = [() => ({ name: LIVE_TOKEN })];
  vi.stubGlobal("fetch", google.fetch);
  pending = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function post(path: string, headers: Record<string, string>, env: Partial<Env> = { GEMINI_API_KEY: "test-gemini-key" }) {
  const ctx = { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException: () => undefined, props: {} };
  const res = await app.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers } }, buildEnv(env), ctx as never);
  await Promise.all(pending);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> & { error?: { code: string } } };
}

async function signedIn() {
  return { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN };
}

type TokenRequest = {
  uses: number;
  expireTime: string;
  newSessionExpireTime: string;
  bidiGenerateContentSetup: { setup?: unknown; model: string; systemInstruction: { parts: { text: string }[] }; tools: { functionDeclarations: unknown[] }[]; inputAudioTranscription?: object; outputAudioTranscription?: object };
};

describe("POST /v1/live/token", () => {
  it("returns a single-use Gemini token that expires within 10 minutes", async () => {
    const { status, body } = await post("/v1/live/token", await signedIn());
    expect(status).toBe(200);
    expect(body).toMatchObject({ token: LIVE_TOKEN, model: LIVE_MODEL });
    const request = google.geminiRequests[0] as unknown as TokenRequest;
    expect(request.uses).toBe(1);
    const lifetime = Date.parse(request.expireTime) - NOW.getTime();
    expect(lifetime).toBeGreaterThan(0);
    expect(lifetime).toBeLessThanOrEqual(10 * 60 * 1000);
    expect(TOKEN_LIFETIME_MS).toBeLessThanOrEqual(10 * 60 * 1000);
    expect(Date.parse(request.newSessionExpireTime)).toBeLessThan(Date.parse(request.expireTime));
    expect(body.expiresAt).toBe(request.expireTime);
  });

  it("locks the change tools and the Confirm-on-screen rule into the token", async () => {
    await post("/v1/live/token", await signedIn());
    const setup = (google.geminiRequests[0] as unknown as TokenRequest).bidiGenerateContentSetup;
    const names = (setup.tools[0]?.functionDeclarations as { name: string }[]).map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(CHANGE_TOOLS.map((tool) => tool.name)));
    expect(setup.systemInstruction.parts[0]?.text).toContain("Never say a change is saved");
  });

  it("locks the Clicksy prompt, the 21 tools, the change tools and both transcriptions into the token", async () => {
    const { body } = await post("/v1/live/token", await signedIn());
    const setup = (google.geminiRequests[0] as unknown as TokenRequest).bidiGenerateContentSetup;
    expect(setup.setup).toBeUndefined();
    expect(setup.model).toBe(`models/${LIVE_MODEL}`);
    expect(setup.tools[0]?.functionDeclarations).toHaveLength(21 + CHANGE_TOOLS.length);
    expect(setup.inputAudioTranscription).toEqual({});
    expect(setup.outputAudioTranscription).toEqual({});
    const system = setup.systemInstruction.parts[0]?.text ?? "";
    expect(system).toContain("Today is 2026-03-01 in Asia/Kolkata");
    expect(system).toContain(`<sheet-data-${String(body.nonce)}>`);
    expect(system).toContain("lakh");
  });

  it("never sends the Gemini key or the Google tokens back to the Mac", async () => {
    const { body } = await post("/v1/live/token", await signedIn());
    const text = JSON.stringify(body);
    expect(text).not.toContain("test-gemini-key");
    expect(text).not.toContain(ACCESS_TOKEN);
  });

  it("answers AI_UNAVAILABLE without a Gemini key", async () => {
    const { status, body } = await post("/v1/live/token", await signedIn(), {});
    expect(status).toBe(503);
    expect(body.error?.code).toBe("AI_UNAVAILABLE");
  });

  it("answers AI_BUSY when Gemini is rate limiting", async () => {
    google.geminiFailure = new Response("{}", { status: 429 });
    const { status, body } = await post("/v1/live/token", await signedIn());
    expect(status).toBe(503);
    expect(body.error?.code).toBe("AI_BUSY");
  });

  it("needs the Google access token, like every Drive-reading route", async () => {
    const { status, body } = await post("/v1/live/token", { Authorization: `Bearer ${await signIdToken()}` });
    expect(status).toBe(401);
    expect(body.error?.code).toBe("GOOGLE_ACCESS_MISSING");
  });
});

describe("a Live token at Clicksy routes", () => {
  for (const path of ["/v1/live/token", "/v1/ask", "/v1/tools/getPendingPayments", "/v1/mapping/suggest"]) {
    it(`is refused at ${path}`, async () => {
      const asIdToken = await post(path, { Authorization: `Bearer ${LIVE_TOKEN}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN });
      expect(asIdToken.status).toBe(401);
      expect(asIdToken.body.error?.code).toBe("UNAUTHENTICATED");
      const asAccessToken = await post(path, { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: LIVE_TOKEN });
      expect(asAccessToken.status).toBe(401);
    });
  }
});

describe("tool results for a Live session", () => {
  const nonce = "0123456789abcdef0123456789abcdef";

  it("adds the fenced rupee view for the model next to the paise result", async () => {
    const { status, body } = await post("/v1/tools/getPendingPayments", { ...(await signedIn()), [LIVE_NONCE_HEADER]: nonce });
    expect(status).toBe(200);
    expect(body.result).toMatchObject({ totalOutstanding: 2_20_000_00 });
    const modelResult = String(body.modelResult);
    expect(modelResult.startsWith(`<sheet-data-${nonce}>`)).toBe(true);
    expect(modelResult).toContain('"totalOutstanding":"₹2,20,000"');
    expect(modelResult).not.toContain("22000000");
  });

  it("leaves the plain tool response unchanged without a Live session", async () => {
    const { body } = await post("/v1/tools/getPendingPayments", await signedIn());
    expect(body.modelResult).toBeUndefined();
  });

  it("refuses a session id that could break the fence", async () => {
    const { status, body } = await post("/v1/tools/getPendingPayments", { ...(await signedIn()), [LIVE_NONCE_HEADER]: "x></sheet-data-" });
    expect(status).toBe(400);
    expect(body.error?.code).toBe("INVALID_INPUT");
  });
});
