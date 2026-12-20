import { describe, expect, it } from "vitest";
import { detectHeaderRow, suggestMapping } from "../src/headers";
import { mappingProfileSchema, tabLabel } from "../src/mapping-profile";
import { checkStructure, hashHeaderRow } from "../src/structure";
import { buildPaymentsTab, CLIENT_HEADERS, PAYMENT_HEADERS, PAYMENTS_TAB } from "./fixtures/sample-sheets";

describe("header detection", () => {
  it("skips a title row and blank row to find the headers", () => {
    expect(detectHeaderRow(PAYMENTS_TAB)).toBe(3);
  });

  it("returns null when no row looks like headers", () => {
    expect(detectHeaderRow([[1, 2, 3], ["₹100", "200"]])).toBeNull();
  });
});

describe("suggestMapping", () => {
  it("maps every payment column from studio wording", () => {
    const { suggestions, missingRequired } = suggestMapping("Payment", PAYMENT_HEADERS);
    expect(Object.fromEntries(suggestions.map((s) => [s.field, s.header]))).toEqual({
      clientName: "Client Name",
      bookingRef: "Booking ID",
      amount: "Amount Paid",
      date: "Paid On",
      method: "Mode",
      status: "Status",
    });
    expect(missingRequired).toEqual([]);
  });

  it("maps client columns and reports missing required fields", () => {
    expect(suggestMapping("Client", CLIENT_HEADERS).missingRequired).toEqual([]);
    expect(suggestMapping("Payment", ["Notes", "Remarks"]).missingRequired).toEqual(["clientName", "amount"]);
  });

  it("uses one header for at most one field", () => {
    const headers = suggestMapping("Payment", ["Name", "Amount", "Date"]).suggestions.map((s) => s.header);
    expect(new Set(headers).size).toBe(headers.length);
  });

  it("marks partial matches as medium confidence", () => {
    const amount = suggestMapping("Payment", ["Client", "Total Amount Received (₹)"]).suggestions.find((s) => s.field === "amount");
    expect(amount?.confidence).toBe("medium");
  });
});

describe("mapping profile", () => {
  it("accepts a valid profile", async () => {
    const profile = { version: 1, sheets: [await buildPaymentsTab()], timezone: "Asia/Kolkata" };
    expect(mappingProfileSchema.safeParse(profile).success).toBe(true);
  });

  it("accepts the folder's documents and refuses a document id that is not a Drive id", async () => {
    const base = { version: 1, sheets: [await buildPaymentsTab()], timezone: "Asia/Kolkata" };
    expect(mappingProfileSchema.safeParse({ ...base, documents: [{ id: "docPackages0001", name: "Packages.docx", kind: "word" }] }).success).toBe(true);
    expect(mappingProfileSchema.safeParse({ ...base, documents: [{ id: "../files", name: "x", kind: "word" }] }).success).toBe(false);
  });

  it("rejects an unknown time zone, so today is never computed from it", async () => {
    const profile = { version: 1, sheets: [await buildPaymentsTab()], timezone: "Mars/Olympus" };
    expect(mappingProfileSchema.safeParse(profile).success).toBe(false);
  });

  it("rejects a column named after a built-in object property", async () => {
    const tab = { ...(await buildPaymentsTab()), columns: { clientName: "Client Name", amount: "Amount Paid", constructor: "Mode" } };
    expect(mappingProfileSchema.safeParse({ version: 1, sheets: [tab], timezone: "Asia/Kolkata" }).success).toBe(false);
  });

  it("rejects a profile missing a required column or naming an unknown field", async () => {
    const tab = await buildPaymentsTab();
    const missingAmount = { ...tab, columns: { clientName: "Client Name" } };
    const unknownField = { ...tab, columns: { ...tab.columns, discount: "Discount" } };
    for (const sheet of [missingAmount, unknownField]) {
      expect(mappingProfileSchema.safeParse({ version: 1, sheets: [sheet], timezone: "Asia/Kolkata" }).success).toBe(false);
    }
  });
});

describe("structure check", () => {
  it("passes when the headers are unchanged, ignoring case and spacing", async () => {
    const tab = await buildPaymentsTab();
    const restyled = PAYMENT_HEADERS.map((header) => `  ${String(header).toUpperCase()} `);
    expect(await checkStructure(tab, restyled)).toEqual({ status: "ok" });
  });

  it("renaming a header changes the hash and asks for a remap naming the lost header", async () => {
    const tab = await buildPaymentsTab();
    const renamed = PAYMENT_HEADERS.map((header) => (header === "Amount Paid" ? "Amount" : header));
    expect(await hashHeaderRow(renamed)).not.toBe(tab.structureHash);
    expect(await checkStructure(tab, renamed)).toEqual({ status: "needs_remap", missingHeaders: ["Amount Paid"], duplicateHeaders: [] });
  });

  it("an added column also asks for a remap", async () => {
    const tab = await buildPaymentsTab();
    expect(await checkStructure(tab, [...PAYMENT_HEADERS, "GST"])).toEqual({ status: "needs_remap", missingHeaders: [], duplicateHeaders: [] });
  });

  it("asks for a remap when a mapped header appears twice, even with an unchanged hash", async () => {
    const doubled = [...PAYMENT_HEADERS, "Paid On"];
    const tab = { ...(await buildPaymentsTab()), structureHash: await hashHeaderRow(doubled) };
    expect(await checkStructure(tab, doubled)).toEqual({ status: "needs_remap", missingHeaders: [], duplicateHeaders: ["Paid On"] });
  });

  it("renaming a non-Latin header changes the hash", async () => {
    expect(await hashHeaderRow(["राशि", "दिनांक"])).not.toBe(await hashHeaderRow(["दिनांक", "राशि"]));
  });
});


describe("tab labels", () => {
  it("names a tab by its spreadsheet, since tab names are often just Sheet1", async () => {
    const payments = { ...(await buildPaymentsTab()), spreadsheetId: "s-1", spreadsheetTitle: "Payment Register", tab: "Sheet1" };
    const bookings = { ...payments, spreadsheetId: "s-2", spreadsheetTitle: "Booking Register" };
    expect(tabLabel(payments, [payments, bookings])).toBe("Payment Register");
    expect(tabLabel(bookings, [payments, bookings])).toBe("Booking Register");
  });

  it("adds the tab name when one spreadsheet has several mapped tabs", async () => {
    const payments = { ...(await buildPaymentsTab()), spreadsheetId: "s-1", spreadsheetTitle: "Studio 2026", tab: "Payments" };
    const clients = { ...payments, tab: "Clients" };
    expect(tabLabel(payments, [payments, clients])).toBe("Studio 2026 › Payments");
  });

  it("falls back to the tab name for a mapping saved before titles were stored", async () => {
    const payments = { ...(await buildPaymentsTab()), tab: "Sheet1" };
    expect(tabLabel(payments, [payments])).toBe("Sheet1");
    expect(mappingProfileSchema.safeParse({ version: 1, sheets: [payments], timezone: "Asia/Kolkata" }).success).toBe(true);
  });
});
