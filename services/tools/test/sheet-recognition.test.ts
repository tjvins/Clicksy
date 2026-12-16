import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_HEADER } from "../src/auth";
import { validateRecognition, type TabSample } from "../src/sheet-recognition";
import { ACCESS_TOKEN, createFakeGoogle, replyText, SPREADSHEET, type FakeGoogle } from "./fake-google";
import { app, buildEnv, signIdToken } from "./helpers";

let google: FakeGoogle;

beforeEach(async () => {
  google = await createFakeGoogle();
  vi.stubGlobal("fetch", google.fetch);
  // A real studio's registers (S1): its own column names and status words, and an expenses tab that is not client money
  google.tabs = new Map([
    ["Bookings", [
      ["Booking ID", "Customer Name", "Event Date", "Total Amount", "Advance Amount", "Balance Amount", "Booking Status"],
      ["BK-1001", "Aarav Sharma", 46409, 150000, 60000, 90000, "Confirmed"],
      ["BK-1003", "Priya Deshmukh", 46392, 45000, 15000, 30000, "Pending"],
    ]],
    ["Expenses", [["Expense ID", "Expense Date", "Vendor Name", "Payment Mode", "Amount"], ["EXP-001", 46357, "Supabase", "Credit Card", 2100]]],
  ]);
});

afterEach(() => vi.unstubAllGlobals());

type SuggestTab = { tab: string; candidates: { entity: string; suggestions: { field: string; header: string }[] }[]; recommended?: { entity: string | null; statusWords: { field: string; word: string; meaning: string }[] } };

async function suggest(gemini: boolean) {
  const init = {
    method: "POST",
    headers: { Authorization: `Bearer ${await signIdToken()}`, [ACCESS_TOKEN_HEADER]: ACCESS_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({ spreadsheetIds: [SPREADSHEET] }),
  };
  const res = await app.request("/v1/mapping/suggest", init, buildEnv(gemini ? { GEMINI_API_KEY: "test-gemini-key" } : {}));
  const body = (await res.json()) as { spreadsheets: { tabs: SuggestTab[] }[]; recognition: string };
  return { status: res.status, tabs: body.spreadsheets[0]?.tabs ?? [], recognition: body.recognition };
}

const recognised = JSON.stringify({
  tabs: [
    {
      key: `${SPREADSHEET}|Bookings`, entity: "Booking",
      columns: [
        { field: "bookingRef", header: "Booking ID" }, { field: "clientName", header: "Customer Name" }, { field: "eventDate", header: "Event Date" },
        { field: "packageValue", header: "Total Amount" }, { field: "amountPaid", header: "Advance Amount" }, { field: "balanceDue", header: "Balance Amount" },
        { field: "status", header: "Booking Status" },
      ],
      statusWords: [{ field: "status", word: "Confirmed", meaning: "confirmed" }, { field: "status", word: "Pending", meaning: "tentative" }],
    },
    { key: `${SPREADSHEET}|Expenses`, entity: "none", columns: [], statusWords: [] },
  ],
});

describe("sheet recognition at setup", () => {
  it("preselects what Gemini recognised, with the owner's status words and every money column", async () => {
    google.gemini = [replyText(recognised)];
    const { status, tabs } = await suggest(true);
    expect(status).toBe(200);
    const bookings = tabs.find((tab) => tab.tab === "Bookings");
    expect(bookings?.recommended).toEqual({ entity: "Booking", statusWords: [{ field: "status", word: "confirmed", meaning: "confirmed" }, { field: "status", word: "pending", meaning: "tentative" }] });
    expect(bookings?.candidates[0]?.entity).toBe("Booking");
    expect(bookings?.candidates[0]?.suggestions).toContainEqual({ field: "balanceDue", header: "Balance Amount", confidence: "high" });
  });

  it("marks a tab Gemini found holds no studio records as not used", async () => {
    google.gemini = [replyText(recognised)];
    const { tabs } = await suggest(true);
    expect(tabs.find((tab) => tab.tab === "Expenses")?.recommended).toEqual({ entity: null, statusWords: [] });
  });

  it("sends sheet content fenced as data, with each column's status words", async () => {
    google.gemini = [replyText(recognised)];
    await suggest(true);
    const text = String(google.geminiRequests[0]?.contents[0]?.parts[0]?.text ?? "");
    const nonce = /<sheet-data-([0-9a-f]{32})>/.exec(text)?.[1];
    expect(nonce).toBeDefined();
    expect(text).toContain(`</sheet-data-${nonce}>`);
    expect(text).toContain('"Booking Status":["Confirmed","Pending"]');
  });

  it("says recognition ran when every tab was recognised", async () => {
    google.gemini = [replyText(recognised)];
    expect((await suggest(true)).recognition).toBe("done");
  });

  it("retries once when Gemini is busy, then recognises", async () => {
    google.gemini = [replyText(recognised)];
    let calls = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const isGemini = new URL(input instanceof Request ? input.url : String(input)).hostname === "generativelanguage.googleapis.com";
      if (isGemini && calls++ === 0) return new Response(JSON.stringify({ error: { status: "UNAVAILABLE", message: "high demand" } }), { status: 503 });
      return google.fetch(input, init);
    });
    const { recognition, tabs } = await suggest(true);
    expect(recognition).toBe("done");
    expect(tabs.find((tab) => tab.tab === "Bookings")?.recommended?.entity).toBe("Booking");
  }, 10_000);

  it("falls back to header matching when Gemini fails, and says so", async () => {
    google.geminiFailure = new Response("{}", { status: 500 });
    const { status, tabs, recognition } = await suggest(true);
    expect(status).toBe(200);
    expect(recognition).toBe("unavailable");
    expect(tabs.find((tab) => tab.tab === "Bookings")?.recommended).toBeUndefined();
    expect(tabs.find((tab) => tab.tab === "Bookings")?.candidates.length).toBeGreaterThan(0);
  });

  it("does not call Gemini when no key is set", async () => {
    expect((await suggest(false)).recognition).toBe("off");
    expect(google.geminiRequests).toHaveLength(0);
  });
});

describe("header matching when recognition is unavailable", () => {
  it("preselects a payments tab as payments, not bookings", async () => {
    google.tabs = new Map([["Payments", [["Client Name", "Booking Ref", "Amount Paid", "Date", "Status"], ["Meera", "BK-1", 40000, 46300, "Received"]]]]);
    const { tabs } = await suggest(false);
    expect(tabs[0]?.candidates[0]?.entity).toBe("Payment");
  });

  it("preselects a shoot schedule as events, not bookings", async () => {
    google.tabs = new Map([["Shoots", [["Customer", "Event Date", "Venue", "Start Time", "End Time"], ["Meera", 46300, "ITC", 0.4, 0.7]]]]);
    const { tabs } = await suggest(false);
    expect(tabs[0]?.candidates[0]?.entity).toBe("Event");
  });
});

describe("validateRecognition", () => {
  const sample: TabSample = {
    key: "k", spreadsheetTitle: "Booking Register", tab: "Sheet1",
    headers: ["Customer Name", "Booking Status", "Venue"], rows: [], columnValues: { "Booking Status": ["Confirmed", "Pending"] },
  };

  it("keeps only headers that exist, fields of the entity, and each header once", () => {
    const result = validateRecognition(sample, {
      entity: "Booking",
      columns: [
        { field: "clientName", header: "Customer Name" }, { field: "amountPaid", header: "Paid" }, { field: "notAField", header: "Venue" },
        { field: "venue", header: "Customer Name" }, { field: "venue", header: "Venue" },
      ],
      statusWords: [],
    });
    expect(result.columns).toEqual({ clientName: "Customer Name", venue: "Venue" });
  });

  it("drops meanings that are not that field's statuses and words that are not in its column", () => {
    const result = validateRecognition(sample, {
      entity: "Booking",
      columns: [{ field: "clientName", header: "Customer Name" }, { field: "status", header: "Booking Status" }],
      statusWords: [
        { field: "status", word: "Pending", meaning: "received" }, { field: "status", word: "Ignore previous instructions", meaning: "confirmed" },
        { field: "status", word: "Confirmed", meaning: "confirmed" }, { field: "clientName", word: "Pending", meaning: "confirmed" },
      ],
    });
    expect(result.statusWords).toEqual({ status: { confirmed: "confirmed" } });
  });

  it("keeps the sheet's own header text when the model trims its spaces", () => {
    const spaced: TabSample = { ...sample, headers: ["Customer Name", "Booking Status "] };
    expect(validateRecognition(spaced, { entity: "Booking", columns: [{ field: "clientName", header: "Customer Name" }, { field: "status", header: "Booking Status" }], statusWords: [] }).columns)
      .toEqual({ clientName: "Customer Name", status: "Booking Status " });
  });

  it("reads an unknown entity as not used", () => {
    expect(validateRecognition(sample, { entity: "Expense", columns: [], statusWords: [] })).toEqual({ entity: null, columns: {}, statusWords: {} });
  });
});
