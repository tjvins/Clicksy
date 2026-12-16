import type { TabMapping } from "../../src/mapping-profile";
import type { Cell } from "../../src/sheet";
import { hashHeaderRow } from "../../src/structure";

// Sample studio sheets standing in for the pilot copies until D1. Names and numbers are invented
export const PAYMENT_HEADERS: Cell[] = ["Client Name", "Booking ID", "Amount Paid", "Paid On", "Mode", "Status"];
export const FIRST_PAYMENT_ROW: Cell[] = ["Priya & Arjun", "BK-101", "₹1,50,000", "05/01/2026", "UPI", "Received"];

export const PAYMENTS_TAB: Cell[][] = [
  ["Panda Studio - Payments 2026", null, null, null, null, null],
  [null, null, null, null, null, null],
  PAYMENT_HEADERS,
  FIRST_PAYMENT_ROW,
  ["Priya & Arjun", "BK-101", 75000, 46053, "Cash", "paid"],
  ["Meera Iyer", "BK-102", "Rs. 50,000/-", "12-Jan-26", "Cheque", "BOUNCED"],
  ["Meera Iyer", "BK-102", "50000", "15/01/2026", "NEFT", "Cleared"],
  ["Rahul Verma", "BK-103", "2.5 lakh", "1 Feb 2026", "UPI", ""],
  ["Rahul Verma", "BK-103", "(25,000)", "10/02/2026", "UPI", "Refunded"],
  [null, null, null, null, null, null],
  ["Sana Khan", "BK-104", "40k", "", "Cash", "Pending"],
  ["Sana Khan", "BK-104", "40k", "", "Cash", "Pending"],
  ["", "BK-105", "10,000", "20/02/2026", "UPI", "Paid"],
  ["Kavya Rao", "BK-106", "ten thousand", "21/02/2026", "UPI", "Paid"],
  ["Kavya Rao", "BK-106", "10000", "31/02/2026", "UPI", "Paid"],
];

export const PAYMENTS_VALID_ROWS = 8;
export const PAYMENTS_INVALID_ROWS = [13, 14, 15];

export const CLIENT_HEADERS: Cell[] = ["Customer Name", "Mobile", "Email ID", "Client Code"];

export const CLIENTS_TAB: Cell[][] = [
  CLIENT_HEADERS,
  ["Priya Sharma", "98765 43210", "priya@example.com", "C-1"],
  ["Priya Sharma", "+91 91234 56789", "", "C-2"],
  ["Meera Iyer", "09876501234", "MEERA@EXAMPLE.COM", "C-3"],
  ["Rahul Verma", 9123400000, null, "C-4"],
  ["Sana Khan", "", "sana@example", "C-5"],
];

export async function buildPaymentsTab(): Promise<TabMapping> {
  return {
    spreadsheetId: "sheet-payments",
    tab: "Payments",
    entity: "Payment",
    headerRow: 3,
    columns: { clientName: "Client Name", bookingRef: "Booking ID", amount: "Amount Paid", date: "Paid On", method: "Mode", status: "Status" },
    dateFormat: "DD/MM/YYYY",
    currency: "INR",
    structureHash: await hashHeaderRow(PAYMENT_HEADERS),
  };
}
