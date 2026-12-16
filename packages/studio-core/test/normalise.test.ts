import { describe, expect, it } from "vitest";
import { hashHeaderRow } from "../src/structure";
import { normaliseTab } from "../src/normalise";
import { buildTabQuality } from "../src/quality";
import type { TabMapping } from "../src/mapping-profile";
import { CLIENTS_TAB, PAYMENTS_INVALID_ROWS, PAYMENTS_TAB, PAYMENTS_VALID_ROWS } from "./fixtures/sample-sheets";
import { buildPaymentsTab } from "./mapping.test";

async function buildClientsTab(): Promise<TabMapping> {
  return {
    spreadsheetId: "sheet-clients",
    tab: "Clients",
    entity: "Client",
    headerRow: 1,
    columns: { name: "Customer Name", phone: "Mobile", email: "Email ID", externalRef: "Client Code" },
    dateFormat: "DD/MM/YYYY",
    currency: "INR",
    structureHash: await hashHeaderRow(CLIENT_HEADERS),
  };
}

describe("normaliseTab on the sample payments sheet", () => {
  it("accepts every valid row and rejects only the invalid ones", async () => {
    const { records, rejected } = normaliseTab(PAYMENTS_TAB, await buildPaymentsTab());
    expect(records).toHaveLength(PAYMENTS_VALID_ROWS);
    expect(rejected.map((r) => r.row)).toEqual(PAYMENTS_INVALID_ROWS);
  });

  it("gives every rejected row a reason naming the field and value", async () => {
    const { rejected } = normaliseTab(PAYMENTS_TAB, await buildPaymentsTab());
    expect(rejected).toEqual([
      { row: 13, reasons: ["clientName is empty"] },
      { row: 14, reasons: ["amount: 'ten thousand' is not an amount"] },
      { row: 15, reasons: ["date: '31/02/2026' is not a real calendar date"] },
    ]);
  });

  it("normalises amounts to paise, dates to ISO and statuses to canonical words", async () => {
    const { records } = normaliseTab(PAYMENTS_TAB, await buildPaymentsTab());
    expect(records[0]).toEqual({
      row: 4,
      values: { clientName: "Priya & Arjun", bookingRef: "BK-101", amount: 15_000_000, date: "2026-01-05", method: "UPI", status: "received" },
    });
    expect(records[1]?.values).toMatchObject({ amount: 7_500_000, date: "2026-01-31" });
    expect(records[2]?.values.status).toBe("failed");
    expect(records[5]?.values).toMatchObject({ amount: -2_500_000, status: "refunded" });
  });

  it("keeps an empty status or date as null, not zero or a default", async () => {
    const { records } = normaliseTab(PAYMENTS_TAB, await buildPaymentsTab());
    const rahul = records.find((r) => r.row === 8);
    const sana = records.find((r) => r.row === 11);
    expect(rahul?.values.status).toBeNull();
    expect(sana?.values.date).toBeNull();
  });

  it("skips blank rows and keeps sheet row numbers", async () => {
    const { records } = normaliseTab(PAYMENTS_TAB, await buildPaymentsTab());
    expect(records.map((r) => r.row)).not.toContain(10);
    expect(records.map((r) => r.row)).toContain(11);
  });

  it("throws when a mapped header is missing, since the structure check must run first", async () => {
    const tab = await buildPaymentsTab();
    expect(() => normaliseTab(PAYMENTS_TAB, { ...tab, columns: { ...tab.columns, amount: "Amount" } })).toThrow(/Amount/);
  });
});

describe("buildTabQuality", () => {
  it("reports rejected rows, duplicates and missing values for payments", async () => {
    const tab = await buildPaymentsTab();
    const quality = buildTabQuality(tab, normaliseTab(PAYMENTS_TAB, tab));
    expect(quality.acceptedCount).toBe(PAYMENTS_VALID_ROWS);
    expect(quality.issues.filter((i) => i.kind === "rejected_row")).toHaveLength(3);
    expect(quality.issues).toContainEqual({ kind: "missing_values", field: "status", rows: [8] });
    expect(quality.issues).toContainEqual({ kind: "missing_values", field: "date", rows: [11, 12] });
  });

  it("does not flag duplicates when the key has a missing value", async () => {
    const tab = await buildPaymentsTab();
    const quality = buildTabQuality(tab, normaliseTab(PAYMENTS_TAB, tab));
    expect(quality.issues.filter((i) => i.kind === "possible_duplicate")).toEqual([]);
  });

  it("flags two payment rows identical in client, date and amount", async () => {
    const tab = await buildPaymentsTab();
    const rows = [...PAYMENTS_TAB.slice(0, 4), FIRST_PAYMENT_ROW];
    const quality = buildTabQuality(tab, normaliseTab(rows, tab));
    expect(quality.issues).toContainEqual({ kind: "possible_duplicate", fields: ["clientName", "date", "amount"], rows: [4, 5] });
  });

  it("flags two clients with the same name and different phones", async () => {
    const tab = await buildClientsTab();
    const normalised = normaliseTab(CLIENTS_TAB, tab);
    expect(normalised.rejected).toEqual([{ row: 6, reasons: ["email: 'sana@example' is not an email address"] }]);
    expect(buildTabQuality(tab, normalised).issues).toContainEqual({ kind: "same_name", name: "Priya Sharma", rows: [2, 3] });
  });
});
