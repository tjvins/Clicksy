import { DEFAULT_BILLING_CONFIG } from "@phos/studio-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { ledgerFor, readBillingSettings } from "../src/billing/meter";
import type { Env } from "../src/env";
import { accountKey } from "../src/revocation";
import { ACCESS_TOKEN, createFakeGoogle, replyText, type FakeGoogle } from "./fake-google";
import { app, buildBilling, buildEnv, signIdToken, STUDIO_ID } from "./helpers";

const NOW = new Date("2026-03-01T04:30:00Z");
const MASTER_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

let google: FakeGoogle;
let pending: Promise<unknown>[];
let billing: ReturnType<typeof buildBilling>;
let env: Env;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  google = await createFakeGoogle();
  vi.stubGlobal("fetch", google.fetch);
  pending = [];
  billing = buildBilling();
  env = buildEnv({ GEMINI_API_KEY: "test-gemini-key", CONFIG_MASTER_KEY: MASTER_KEY, billing });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function call(method: string, path: string, body?: BodyInit, extraHeaders: Record<string, string> = {}) {
  const headers = { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN, "Content-Type": "application/json", ...extraHeaders };
  const ctx = { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException: () => undefined, props: {} };
  const res = await app.request(path, { method, headers, ...(body === undefined ? {} : { body }) }, env, ctx as never);
  await Promise.all(pending);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> & { error?: { code: string; message: string } } };
}

const ask = (question = "How many bookings this month?") => call("POST", "/v1/ask", JSON.stringify({ question }));
const usage = async () => (await call("GET", "/v1/billing/usage")).body as unknown as { plan: { kind: string; status: string }; isLimited: boolean; questions: { used: number; allowance: number }; drops: number; free: Record<string, number> };

/** Spends questions straight on the ledger, as earlier answers would have */
async function spend(questions: number) {
  const settings = await readBillingSettings(env);
  const ledger = await ledgerFor(env, STUDIO_ID);
  for (let i = 0; i < questions; i += 1) {
    const held = await ledger.hold(settings, { kind: "question" });
    if (!held.ok) throw new Error(`could not spend question ${i + 1}: ${held.refusal.message}`);
    await ledger.settleHold(settings, held.id, { kind: "question", tokens: { prompt: 0, cached: 0, output: 0 }, hasReadDocument: false });
  }
}

function events() {
  const storage = [...billing.ACCOUNTS.storages.values()][0];
  return [...(storage?.store.entries() ?? [])].filter(([key]) => key.startsWith("event:")).map(([, value]) => value as { type: string });
}

describe("metering /v1/ask", () => {
  it("starts a trial on first use and counts one answered question", async () => {
    google.gemini = [replyText("You have 3 bookings.")];
    expect((await ask()).status).toBe(200);
    expect(await usage()).toMatchObject({ plan: { kind: "trial", status: "trial" }, isLimited: true, questions: { used: 1, allowance: 20 } });
    expect(events().map((event) => event.type)).toEqual(["trial_started", "charge"]);
  });

  it("never charges a failed answer", async () => {
    google.geminiFailure = new Response(JSON.stringify({ error: { status: "INTERNAL" } }), { status: 500 });
    expect((await ask()).status).toBe(502);
    expect((await usage()).questions.used).toBe(0);
    expect(events().map((event) => event.type)).toEqual(["trial_started", "refund"]);
  });

  it("answers one of two parallel requests on the last question and refuses the other", async () => {
    await spend(19);
    google.gemini = [replyText("First."), replyText("Second.")];
    const results = await Promise.all([ask(), ask()]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 402]);
    expect(results.find((result) => result.status === 402)?.body.error).toMatchObject({ code: "PLAN_LIMIT", message: "Your 20 trial questions are used. Buy the yearly plan to keep going" });
    expect((await usage()).questions.used).toBe(20);
  });

  it("refuses before any AI call or sheet read once the trial has ended", async () => {
    vi.setSystemTime(new Date("2026-03-01T04:30:00Z"));
    await usage();
    vi.setSystemTime(new Date("2026-03-04T04:30:00Z"));
    const { status, body } = await ask();
    expect(status).toBe(402);
    expect(body.error?.code).toBe("PLAN_ENDED");
    expect(google.geminiRequests).toHaveLength(0);
  });
});

describe("metering drops", () => {
  it("counts a read drop as 2 questions", async () => {
    google.gemini = [replyText(JSON.stringify({ kind: "payment", clientName: "Meera Iyer", phone: null, events: [], amount: "₹ 20,000.00", paymentDate: "1 Mar 2026", method: "UPI", reference: null, unclear: [] }))];
    expect((await call("POST", "/v1/documents/read", PNG, { "Content-Type": "application/octet-stream" })).status).toBe(200);
    expect(await usage()).toMatchObject({ questions: { used: 2 }, drops: 1 });
  });

  it.each([
    ["an unreadable drop", JSON.stringify({ clientName: null }), 422],
    ["a drop the AI did not answer", "not json", 502],
  ])("gives back %s", async (_name, reply, expected) => {
    google.gemini = [replyText(reply)];
    expect((await call("POST", "/v1/documents/read", PNG, { "Content-Type": "application/octet-stream" })).status).toBe(expected);
    expect(await usage()).toMatchObject({ questions: { used: 0 }, drops: 0 });
  });
});

describe("plan access on free routes", () => {
  it("counts the briefing and sheet reads as free and refuses them after the trial", async () => {
    await call("POST", "/v1/tools/getDailyBriefing", "{}");
    await call("POST", "/v1/tools/getOverduePayments", "{}");
    expect((await usage()).free).toMatchObject({ briefing: 1, tools: 1 });
    vi.setSystemTime(new Date("2026-03-05T04:30:00Z"));
    const refused = await call("POST", "/v1/tools/getDailyBriefing", "{}");
    expect(refused.status).toBe(402);
    expect(refused.body.error?.code).toBe("PLAN_ENDED");
  });

  it("refuses Live with no minutes left before minting a Gemini token", async () => {
    vi.setSystemTime(new Date("2026-03-01T04:30:00Z"));
    await usage();
    vi.setSystemTime(new Date("2026-03-09T04:30:00Z"));
    const { status, body } = await call("GET", "/v1/live/socket", undefined, { Upgrade: "websocket" });
    expect(status).toBe(402);
    expect(body.error?.code).toBe("PLAN_ENDED");
    expect(google.geminiRequests).toHaveLength(0);
  });
});

describe("ledger failures (review findings)", () => {
  it("gives back the held Live minutes when the session never opens, so a retry is not refused", async () => {
    google.gemini = [() => ({ name: "auth_tokens/live" }), () => ({ name: "auth_tokens/live" })];
    // Node has no WebSockets: the fake Google socket never upgrades, so each open ends in AI_UNAVAILABLE after the hold
    expect((await call("GET", "/v1/live/socket", undefined, { Upgrade: "websocket" })).body.error?.code).toBe("AI_UNAVAILABLE");
    expect((await call("GET", "/v1/live/socket", undefined, { Upgrade: "websocket" })).body.error?.code).toBe("AI_UNAVAILABLE");
    expect(events().map((event) => event.type)).toEqual(["trial_started", "refund", "refund"]);
  });

  it("still gives the owner the answer when the ledger cannot settle it", async () => {
    const ledger = billing.ACCOUNTS.get(billing.ACCOUNTS.idFromName(await accountKey(STUDIO_ID)));
    await ledger.readUsage(await readBillingSettings(env));
    const object = billing.ACCOUNTS.objects.get(await accountKey(STUDIO_ID));
    vi.spyOn(object as unknown as { settleHold: () => Promise<void> }, "settleHold").mockRejectedValue(new Error("ledger restarted"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    google.gemini = [replyText("You have 3 bookings.")];
    const { status, body } = await ask();
    expect(status).toBe(200);
    expect(body.answer).toBe("You have 3 bookings.");
  });
});

describe("unlimited accounts", () => {
  it("a team account answers past its allowance and every question is counted", async () => {
    await (await ledgerFor(env, STUDIO_ID)).grantTeamPlan(await readBillingSettings(env), null);
    await spend(80);
    google.gemini = [replyText("Answered.")];
    expect((await ask()).status).toBe(200);
    expect(await usage()).toMatchObject({ plan: { kind: "team" }, isLimited: false, questions: { used: 81 } });
  });

  it("with enforcement off an account answers past its allowance and every question is counted", async () => {
    const store = billing.BILLING_CONFIG.get(billing.BILLING_CONFIG.idFromName("global"));
    await store.saveConfig({ ...DEFAULT_BILLING_CONFIG, enforcement: false }, { operator: "test", ip: "" });
    await spend(25);
    google.gemini = [replyText("Answered.")];
    expect((await ask()).status).toBe(200);
    expect(await usage()).toMatchObject({ plan: { kind: "trial" }, isLimited: false, questions: { used: 26 } });
  });
});

describe("billing config store", () => {
  it("applies a config change to a new plan while a sold plan keeps its terms", async () => {
    const store = billing.BILLING_CONFIG.get(billing.BILLING_CONFIG.idFromName("global"));
    const sold = await ledgerFor(env, STUDIO_ID);
    await sold.creditYearly(await readBillingSettings(env));
    const saved = await store.saveConfig({ ...DEFAULT_BILLING_CONFIG, plan: { ...DEFAULT_BILLING_CONFIG.plan, questionsPerMonth: 50 } }, { operator: "test", ip: "" });
    expect(saved.version).toBe(2);
    const later = await ledgerFor(env, "another-account-sub");
    await later.creditYearly(saved);
    expect((await sold.readUsage(saved)).questions.allowance).toBe(75);
    expect((await later.readUsage(saved)).questions.allowance).toBe(50);
  });

  it("refuses a ₹0 plan and keeps the current version", async () => {
    const store = billing.BILLING_CONFIG.get(billing.BILLING_CONFIG.idFromName("global"));
    await expect(store.saveConfig({ ...DEFAULT_BILLING_CONFIG, plan: { ...DEFAULT_BILLING_CONFIG.plan, pricePaise: 0 } }, { operator: "test", ip: "" })).rejects.toThrow();
    expect((await store.readCurrent()).version).toBe(1);
  });

  it("seals the Razorpay keys so storage never holds them in the clear", async () => {
    const store = billing.BILLING_CONFIG.get(billing.BILLING_CONFIG.idFromName("global"));
    const keys = { keyId: "rzp_live_AbCdEf123456", keySecret: "secret-value-123", webhookSecret: "webhook-value-456" };
    await store.setRazorpayKeys(keys, { operator: "test", ip: "" });
    const stored = JSON.stringify([...(billing.BILLING_CONFIG.storages.get("global")?.store.values() ?? [])]);
    expect(stored).not.toContain("secret-value-123");
    expect(stored).not.toContain("webhook-value-456");
    expect(await store.readRazorpayKeys()).toEqual(keys);
  });
});

describe("account isolation", () => {
  it("names the ledger by the hashed verified sub and ignores any account named in the request", async () => {
    await call("GET", "/v1/billing/usage?account=someone-else&studioId=someone-else");
    expect([...billing.ACCOUNTS.objects.keys()]).toEqual([await accountKey(STUDIO_ID)]);
  });

  it("shows the owner questions and minutes, never tokens or cost", async () => {
    const { status, body } = await call("GET", "/v1/billing/usage");
    expect(status).toBe(200);
    expect(JSON.stringify(body).toLowerCase()).not.toMatch(/token|cost|paise/);
  });
});
