import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { clearServerCopy, MAX_CELLS, readCopy, writeCopy } from "../src/server-copy";
import { ACCESS_TOKEN, createFakeGoogle, FIXTURE_TABS, type FakeGoogle } from "./fake-google";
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

async function call(tool: string, headers: Record<string, string> = {}) {
  const init = {
    method: "POST",
    headers: { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN, "Content-Type": "application/json", ...headers },
    body: "{}",
  };
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} };
  const res = await app.request(`/v1/tools/${tool}`, init, buildEnv(), ctx as never);
  return (await res.json()) as { result: Record<string, unknown> };
}

function payOneMore() {
  const payments = FIXTURE_TABS.find((tab) => tab.tab === "Payments")?.rows ?? [];
  google.tabs.set("Payments", [...payments.slice(0, -1), ["Rahul Verma", "BK-2", 1_60_000, "01/03/2026", "Paid"]]);
}

describe("server copy for Gemini modes and AI apps", () => {
  it("answers a second tool call in one question without reading Google again", async () => {
    await call("getPendingPayments");
    await call("getOverduePayments");
    expect(google.batchGetCount).toBe(1);
    expect(google.tokenInfoCount).toBe(1);
  });

  it("keeps the copy after 60 s only while Drive says the spreadsheet is unchanged", async () => {
    await call("getPendingPayments");
    vi.setSystemTime(new Date("2026-03-01T04:31:30Z"));
    await call("getPendingPayments");
    expect(google.batchGetCount).toBe(1);

    payOneMore();
    google.sheetModifiedTime = "2026-03-01T04:31:45.000Z";
    vi.setSystemTime(new Date("2026-03-01T04:33:00Z"));
    const { result } = await call("getPendingPayments");
    expect(google.batchGetCount).toBe(2);
    expect(result.totalOutstanding).toBe(60_000_00);
  });

  it("re-reads after 5 minutes even when Drive's time has not moved, since it can lag an edit", async () => {
    await call("getPendingPayments");
    payOneMore();
    vi.setSystemTime(new Date("2026-03-01T04:35:01Z"));
    const { result } = await call("getPendingPayments");
    expect(google.batchGetCount).toBe(2);
    expect(result.totalOutstanding).toBe(60_000_00);
  });

  it("reads Google at once when the owner pressed Reload", async () => {
    await call("getPendingPayments");
    payOneMore();
    const { result } = await call("getPendingPayments", { "Cache-Control": "no-cache" });
    expect(google.batchGetCount).toBe(2);
    expect(result.totalOutstanding).toBe(60_000_00);
  });

  it("uses a mapping the owner just re-confirmed on the very next call", async () => {
    await call("getPendingPayments");
    const profile = JSON.parse(google.mapping ?? "{}") as { sheets: { tab: string; entity: string }[] };
    google.mapping = JSON.stringify({ ...profile, sheets: profile.sheets.filter((sheet) => sheet.entity !== "Booking") });
    google.mappingModifiedTime = "2026-03-01T04:30:10.000Z";
    const { result } = await call("getPendingPayments");
    expect(result.kind).not.toBe("ok");
  });

  it("never serves one token's copy to another token", async () => {
    await call("getPendingPayments");
    const other = { [ACCESS_TOKEN_HEADER]: "ya29.another-token" };
    const init = { method: "POST", headers: { Authorization: `Bearer ${await signIdToken()}`, ...other }, body: "{}" };
    const res = await app.request("/v1/tools/getPendingPayments", init, buildEnv(), { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as never);
    expect(res.status).toBe(401);
  });

  it("checks the token's account on every call even when Google's answer is remembered", async () => {
    await call("getPendingPayments");
    const res = await app.request(
      "/v1/tools/getPendingPayments",
      { method: "POST", headers: { Authorization: `Bearer ${await signIdToken({ sub: "someone-else" })}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN }, body: "{}" },
      buildEnv(),
      { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as never,
    );
    expect(res.status).toBe(401);
    expect(google.tokenInfoCount).toBe(1);
  });
});

describe("server copy memory budget", () => {
  const entry = { value: "rows", version: "v1", readAt: 0, checkedAt: 0 };

  it("does not keep a read bigger than the whole budget", () => {
    clearServerCopy();
    writeCopy("huge", entry, MAX_CELLS + 1);
    expect(readCopy("huge")).toBeNull();
  });

  it("drops the oldest reads once the cells held pass the budget", () => {
    clearServerCopy();
    writeCopy("first", entry, MAX_CELLS / 2);
    writeCopy("second", entry, MAX_CELLS / 2);
    writeCopy("third", entry, 10);
    expect(readCopy("first")).toBeNull();
    expect(readCopy("second")).not.toBeNull();
    expect(readCopy("third")).not.toBeNull();
  });
});
