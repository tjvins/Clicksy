import { TOOLS } from "@phos/studio-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { ACCESS_TOKEN, buildMappingProfile, createFakeGoogle, FIXTURE_TABS, SPREADSHEET, TOOL_INPUTS, type FakeGoogle } from "./fake-google";
import { app, buildEnv, signIdToken } from "./helpers";


let google: FakeGoogle;
let pending: Promise<unknown>[];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-01T04:30:00Z"));
  google = await createFakeGoogle();
  vi.stubGlobal("fetch", google.fetch);
  pending = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function call(path: string, body: unknown = {}, headers: Record<string, string> = {}) {
  const init = {
    method: "POST",
    headers: { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
  const ctx = { waitUntil: (promise: Promise<unknown>) => void pending.push(promise), passThroughOnException: () => undefined, props: {} };
  const res = await app.request(path, init, buildEnv(), ctx as never);
  await Promise.all(pending);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> & { result: Record<string, unknown> } };
}

describe("POST /v1/tools/:name against the fixture sheets", () => {
  it.each(TOOLS.map((tool) => tool.name))("%s answers with source, syncedAt and warnings", async (name) => {
    const input = TOOL_INPUTS[name] ?? {};
    const { status, body } = await call(`/v1/tools/${name}`, input);
    expect(status).toBe(200);
    expect(body.result.kind).not.toBe("no_records");
    expect(body).toMatchObject({ tool: name, syncedAt: "2026-03-01T04:30:00.000Z", warnings: expect.any(Array) });
    // The fixture studio keeps no team tab, as most studios do not (M22), so the team list has no source yet
    if (name !== "getTeam") expect((body.source as unknown[]).length).toBeGreaterThan(0);
  });

  it("computes balances from the sheet, ignoring the grand total row", async () => {
    const { body } = await call("/v1/tools/getPendingPayments");
    expect(body.result).toMatchObject({ totalOutstanding: 2_20_000_00, bookings: [{ bookingRef: "BK-2", balance: 1_60_000_00 }, { bookingRef: "BK-1", balance: 60_000_00 }] });
    expect(body.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^Row \d+ in Payments is left out: it looks like a totals row$/)]));
  });

  it("names sources and warnings by spreadsheet title, not the tab name", async () => {
    const profile = await buildMappingProfile();
    google.mapping = JSON.stringify({ ...profile, sheets: profile.sheets.map((tab) => ({ ...tab, spreadsheetTitle: "Studio 2026" })) });
    const { body } = await call("/v1/tools/getPendingPayments");
    expect(body.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^Row \d+ in Studio 2026 › Payments is left out/)]));
    expect(body.source).toEqual(expect.arrayContaining([{ spreadsheetId: SPREADSHEET, tab: "Payments", name: "Studio 2026 › Payments" }]));
  });

  it("reads other tabs apart, so one renamed since setup is reported and the rest still answer", async () => {
    const profile = await buildMappingProfile();
    const other = (tab: string) => ({ spreadsheetId: SPREADSHEET, tab, headerRow: 1, dateFormat: "DD/MM/YYYY" });
    google.tabs.set("Notes", [["Client", "Album status"], ["Meera Iyer", "Printing"], ["Rahul Verma", "Printing"]]);
    google.mapping = JSON.stringify({ ...profile, otherTabs: [other("Notes"), other("Old Notes")] });
    const missing = await call("/v1/tools/queryRows", { tab: "Old Notes" });
    expect(missing.status).toBe(200);
    expect(missing.body.result).toEqual({ kind: "unreadable", tab: "Old Notes", reason: "missing" });
    const notes = await call("/v1/tools/queryRows", { tab: "Notes", groupBy: "Album status" });
    expect(notes.body.result).toMatchObject({ kind: "ok", matchedCount: 2, groups: [{ value: "Printing", count: 2 }] });
    expect((await call("/v1/tools/getPendingPayments")).status).toBe(200);
  });

  it("returns an ambiguity listing both clients who share a name", async () => {
    const { body } = await call("/v1/tools/searchClient", { query: "Priya Sharma" });
    expect(body.result).toMatchObject({ kind: "ambiguous", matches: [{ phone: "+919876543210" }, { phone: "+919123456789" }] });
  });

  it("uses the studio time zone for today", async () => {
    vi.setSystemTime(new Date("2026-02-28T20:00:00Z"));
    const { body } = await call("/v1/tools/getTodaySchedule");
    expect(body.result).toMatchObject({ date: "2026-03-01", events: [{ venue: "Taj" }] });
  });

  it("stops a money answer when the payments headers changed", async () => {
    const payments = FIXTURE_TABS.find((tab) => tab.tab === "Payments")?.rows ?? [];
    google.tabs.set("Payments", [payments[0] ?? [], ["Client", "Booking ID", "Amount", "Paid On", "Status"], ...payments.slice(2)]);
    const { body } = await call("/v1/tools/getOverduePayments");
    expect(body.result).toMatchObject({ kind: "needs_remap", tabs: [{ tab: "Payments", missingHeaders: ["Client Name", "Amount Paid"] }] });
  });
});

describe("activity log", () => {
  it("creates the activity sheet on first use and appends one row per call", async () => {
    await call("/v1/tools/getTodaySchedule");
    await call("/v1/tools/getPendingPayments");
    expect(google.createdCount).toBe(1);
    expect(google.appended).toHaveLength(3);
    expect(google.appended[0]).toEqual(["Time", "App", "Tool", "Result", "Correlation id", "Change"]);
    expect(google.appended[1]).toEqual(["2026-03-01T04:30:00.000Z", "Mac app", "getTodaySchedule", "ok", expect.stringMatching(/^[0-9a-f-]{36}$/)]);
    expect(google.appended[2]?.[2]).toBe("getPendingPayments");
  });

  it("logs a refused call with its error code", async () => {
    const { status } = await call("/v1/tools/checkAvailability", { date: "not a date" });
    expect(status).toBe(400);
    expect(google.appended.at(-1)?.slice(2, 4)).toEqual(["checkAvailability", "INVALID_INPUT"]);
  });

  it("does not fail the answer when the append fails", async () => {
    google.activityId = "missingSheet";
    const { status } = await call("/v1/tools/getTodaySchedule");
    expect(status).toBe(200);
  });
});

describe("review regressions", () => {
  it("logs an unknown tool call to the activity sheet without echoing the name", async () => {
    await call("/v1/tools/getOverduePayment");
    expect(google.appended.at(-1)?.slice(1, 4)).toEqual(["Mac app", "(unknown tool)", "TOOL_NOT_FOUND"]);
  });

  it("reports Google throttling as busy, not as a sheet to pick again", async () => {
    google.batchGetFailure = new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED", errors: [{ reason: "rateLimitExceeded" }] } }), { status: 403 });
    const { status, body } = await call("/v1/tools/getTodaySchedule");
    expect(status).toBe(503);
    expect(body).toMatchObject({ error: { code: "GOOGLE_BUSY" } });
  });

  it("reports a Sheets API switched off in the Cloud project as setup, not as a sheet to pick again", async () => {
    google.batchGetFailure = new Response(JSON.stringify({ error: { status: "PERMISSION_DENIED", details: [{ reason: "SERVICE_DISABLED" }] } }), { status: 403 });
    const { status, body } = await call("/v1/tools/getTodaySchedule");
    expect(status).toBe(503);
    expect(body).toMatchObject({ error: { code: "GOOGLE_API_DISABLED" } });
  });

  it("still reports a real permission refusal as a sheet to pick again", async () => {
    google.batchGetFailure = new Response(JSON.stringify({ error: { status: "PERMISSION_DENIED" } }), { status: 403 });
    expect((await call("/v1/tools/getTodaySchedule")).body).toMatchObject({ error: { code: "SHEET_NOT_ACCESSIBLE" } });
  });

  it("stops rather than under-count when a tab has more than 10,000 rows", async () => {
    const payments = FIXTURE_TABS.find((tab) => tab.tab === "Payments")?.rows ?? [];
    google.tabs.set("Payments", [...payments, ...Array.from({ length: 10_000 }, () => ["Rahul Verma", "BK-2", 1, "01/03/2026", "Paid"])]);
    const { status, body } = await call("/v1/tools/getPendingPayments");
    expect(status).toBe(422);
    expect(body).toMatchObject({ error: { code: "TAB_TOO_LARGE" } });
  });

  it("hashes a tab wider than 26 columns the same way in suggest and in tool reads", async () => {
    const wide = Array.from({ length: 30 }, (_, index) => `Extra ${index}`);
    google.tabs.set("Payments", [["Client Name", "Booking ID", "Amount Paid", "Paid On", "Status", ...wide], ["Meera Iyer", "BK-1", "40,000", "10/02/2026", "Received"]]);
    const suggest = await call("/v1/mapping/suggest", { spreadsheetIds: [SPREADSHEET] });
    const tabs = (suggest.body.spreadsheets as { tabs: { tab: string; headerRow: number; structureHash: string }[] }[])[0]?.tabs ?? [];
    const payments = tabs.find((tab) => tab.tab === "Payments");
    const profile = JSON.parse(google.mapping ?? "{}") as { sheets: { tab: string; headerRow: number; structureHash: string }[] };
    for (const sheet of profile.sheets) if (sheet.tab === "Payments") Object.assign(sheet, { headerRow: payments?.headerRow, structureHash: payments?.structureHash });
    google.mapping = JSON.stringify(profile);
    expect((await call("/v1/tools/getOverduePayments")).body.result.kind).toBe("ok");
  });

  it("is rate limited per studio", async () => {
    const init = { method: "POST", headers: { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN } };
    const env = buildEnv({ TOOLS_RATE_LIMITER: { limit: async () => ({ success: false }) } });
    expect((await app.request("/v1/tools/getTodaySchedule", init, env)).status).toBe(429);
  });
});

describe("access and errors", () => {
  it("needs the Google access token", async () => {
    const { status, body } = await call("/v1/tools/getTodaySchedule", {}, { [ACCESS_TOKEN_HEADER]: "" });
    expect(status).toBe(401);
    expect(body).toMatchObject({ error: { code: "GOOGLE_ACCESS_MISSING" } });
  });

  it("refuses an access token from another Google account", async () => {
    google.tokenSub = "someone-else";
    const { status, body } = await call("/v1/tools/getTodaySchedule");
    expect(status).toBe(401);
    expect(body).toMatchObject({ error: { code: "GOOGLE_TOKEN_INVALID" } });
    expect(google.appended).toHaveLength(0);
  });

  it("asks to finish setup when no mapping is saved", async () => {
    google.mapping = null;
    const { status, body } = await call("/v1/tools/getTodaySchedule");
    expect(status).toBe(409);
    expect(body).toMatchObject({ error: { code: "MAPPING_MISSING" } });
  });

  it("refuses a corrupt mapping file", async () => {
    google.mapping = "{ not json";
    expect((await call("/v1/tools/getTodaySchedule")).body).toMatchObject({ error: { code: "MAPPING_INVALID" } });
  });

  it("returns 404 for an unknown tool", async () => {
    expect((await call("/v1/tools/deleteEverything")).status).toBe(404);
  });

  it("rejects unknown input fields", async () => {
    const { status } = await call("/v1/tools/getPendingPayments", { studioId: "112233" });
    expect(status).toBe(400);
  });
});

describe("POST /v1/mapping/suggest", () => {
  it("detects header rows and ranks entity suggestions per tab", async () => {
    const { status, body } = await call("/v1/mapping/suggest", { spreadsheetIds: [SPREADSHEET] });
    expect(status).toBe(200);
    const [sheet] = body.spreadsheets as { title: string; tabs: { tab: string; headerRow: number; structureHash: string; candidates: { entity: string }[] }[] }[];
    expect(sheet?.title).toBe("Studio 2026");
    const payments = sheet?.tabs.find((tab) => tab.tab === "Payments");
    expect(payments).toMatchObject({ headerRow: 2, structureHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(payments?.candidates[0]?.entity).toBe("Payment");
  });

  it("lists every field of a candidate entity with its required flag, for the mapping review", async () => {
    const { body } = await call("/v1/mapping/suggest", { spreadsheetIds: [SPREADSHEET] });
    const [sheet] = body.spreadsheets as { tabs: { tab: string; candidates: { entity: string; fields: { field: string; required: boolean; type: string }[] }[] }[] }[];
    const payment = sheet?.tabs.find((tab) => tab.tab === "Payments")?.candidates.find((candidate) => candidate.entity === "Payment");
    expect(payment?.fields).toContainEqual({ field: "amount", required: true, type: "money" });
    expect(payment?.fields).toContainEqual({ field: "status", required: false, type: "status", meanings: ["received", "pending", "failed", "reversed", "refunded"] });
  });

  it("refuses a file id that is not a Picker id", async () => {
    expect((await call("/v1/mapping/suggest", { spreadsheetIds: ["../../files"] })).status).toBe(400);
  });
});

describe("POST /v1/mapping/folder-sheets", () => {
  const SHEET = "application/vnd.google-apps.spreadsheet";
  const FOLDER = "application/vnd.google-apps.folder";
  const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const file = (id: string, name: string, mimeType: string, day: number) => ({ id, name, mimeType, modifiedTime: `2026-02-${String(day).padStart(2, "0")}T10:00:00.000Z` });

  it("lists sheets and Word documents in the folder and its subfolders, newest first, naming files it cannot read", async () => {
    google.folders.set("folderStudio01", { name: "Studio", children: [file("sheetBookings01", "Bookings", SHEET, 3), file("folder2026sub", "2026", FOLDER, 1), file("photoFile0001", "cover.jpg", "image/jpeg", 1), file("excelLedger01", "Ledger.xlsx", XLSX, 2), file("docPackages0001", "Packages.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 4), file("docOldQuote001", "Quote.doc", "application/msword", 1)] });
    google.folders.set("folder2026sub", { name: "2026", children: [file("sheetPayments1", "Payments", SHEET, 9)] });
    const { status, body } = await call("/v1/mapping/folder-sheets", { folderId: "folderStudio01" });
    expect(status).toBe(200);
    expect(body).toEqual({
      folder: { id: "folderStudio01", name: "Studio" },
      sheets: [{ id: "sheetPayments1", name: "Payments" }, { id: "sheetBookings01", name: "Bookings" }],
      documents: [{ id: "docPackages0001", name: "Packages.docx", kind: "word" }],
      skipped: [{ id: "excelLedger01", name: "Ledger.xlsx", reason: "not_google_sheet" }, { id: "docOldQuote001", name: "Quote.doc", reason: "old_word" }],
    });
  });

  it("returns every sheet in the folder, following Drive's pages, never crowded out by photos", async () => {
    const photos = Array.from({ length: 250 }, (_, i) => file(`photoNumber${String(i).padStart(4, "0")}`, `IMG_${i}.jpg`, "image/jpeg", 1));
    const sheets = Array.from({ length: 12 }, (_, i) => file(`sheetNumber${String(i).padStart(3, "0")}`, `Sheet ${i}`, SHEET, i + 1));
    google.folders.set("folderStudio01", { name: "Studio", children: [...photos, ...sheets] });
    const { body } = await call("/v1/mapping/folder-sheets", { folderId: "folderStudio01" });
    expect((body.sheets as { id: string }[]).map((sheet) => sheet.id)).toEqual(sheets.map((sheet) => sheet.id).reverse());
  });

  it("lists many subfolders in one Drive query per level, not one call each", async () => {
    const subfolders = Array.from({ length: 30 }, (_, i) => file(`folderShoot${String(i).padStart(3, "0")}`, `Shoot ${i}`, FOLDER, 1));
    google.folders.set("folderStudio01", { name: "Studio", children: subfolders });
    for (const folder of subfolders) google.folders.set(folder.id, { name: folder.name, children: [] });
    google.folders.set("folderShoot007", { name: "Shoot 7", children: [file("sheetShoot0007", "Shoot 7 crew", SHEET, 5)] });
    const { body } = await call("/v1/mapping/folder-sheets", { folderId: "folderStudio01" });
    expect(body.sheets).toEqual([{ id: "sheetShoot0007", name: "Shoot 7 crew" }]);
    // Level 1: 30 folders over 15 pages of two; level 2: one query for all 30 subfolders
    expect(google.folderListCount).toBe(16);
  });

  it("cuts a long name by characters, never splitting an emoji", async () => {
    const name = `${"a".repeat(199)}📸 shoot`;
    google.folders.set("folderStudio01", { name: "Studio", children: [file("docLongName001", name, "application/pdf", 1)] });
    const { body } = await call("/v1/mapping/folder-sheets", { folderId: "folderStudio01" });
    expect((body.documents as { name: string }[])[0]?.name).toBe(`${"a".repeat(199)}📸`);
  });

  it("refuses a file that is not a folder", async () => {
    const { status, body } = await call("/v1/mapping/folder-sheets", { folderId: SPREADSHEET });
    expect(status).toBe(422);
    expect(body.error).toMatchObject({ code: "NOT_A_FOLDER" });
  });

  it("refuses a folder id that is not a Drive id", async () => {
    expect((await call("/v1/mapping/folder-sheets", { folderId: "x' or name contains '" })).status).toBe(400);
  });

  it("refuses a Google token granted before folder reading (old scopes), so the owner reconnects", async () => {
    google.tokenScope = "openid https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata";
    const { status } = await call("/v1/mapping/folder-sheets", { folderId: "folderStudio01" });
    expect(status).toBe(401);
  });
});
