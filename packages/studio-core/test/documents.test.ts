import { describe, expect, it } from "vitest";
import { findChangeTool } from "../src/changes/tools";
import { describeDateCheck, detectDocumentType, documentReadingSchema, planDocumentChanges, readPrintedDate, readPrintedTime } from "../src/documents";

const TODAY = "2026-12-18";

function reading(fields: Record<string, unknown>) {
  return documentReadingSchema.parse(fields);
}

describe("reading printed dates", () => {
  it.each([
    ["Sunday, 14th February 2027", "2027-02-14"],
    ["14 Feb 2027", "2027-02-14"],
    ["February 14, 2027", "2027-02-14"],
    ["14.02.2027", "2027-02-14"],
    ["05/01/2027", "2027-01-05"],
    ["Friday 22nd January, 2027", "2027-01-22"],
  ])("reads %s as %s", (text, date) => {
    expect(readPrintedDate(text, TODAY)).toBe(date);
  });

  it("puts a date with no year on its next occurrence", () => {
    expect(readPrintedDate("20th December", TODAY)).toBe("2026-12-20");
    expect(readPrintedDate("14 Feb", TODAY)).toBe("2027-02-14");
  });

  it("drops the clock time a payment app prints beside the date", () => {
    expect(readPrintedDate("14 Dec 2026, 10:32 pm", TODAY, "past")).toBe("2026-12-14");
    expect(readPrintedDate("10:32 PM on 14 Dec 2026", TODAY, "past")).toBe("2026-12-14");
    expect(readPrintedDate("14.12.2026 at 9 am", TODAY, "past")).toBe("2026-12-14");
  });

  it("puts a payment date with no year on its last occurrence, never ahead of today", () => {
    expect(readPrintedDate("14 Dec", TODAY, "past")).toBe("2026-12-14");
    expect(readPrintedDate("20 Dec", TODAY, "past")).toBe("2025-12-20");
  });

  it("returns null for a date it cannot read rather than guessing", () => {
    expect(readPrintedDate("Shubh Muhurat", TODAY)).toBeNull();
    expect(readPrintedDate("31.02.2027", TODAY)).toBeNull();
  });
});

describe("reading printed times", () => {
  it.each([
    ["7:30 PM onwards", "19:30"],
    ["10.00 a.m.", "10:00"],
    ["7 pm", "19:00"],
  ])("reads %s as %s", (text, time) => {
    expect(readPrintedTime(text)).toBe(time);
  });

  it("returns null when no clock time is printed", () => {
    expect(readPrintedTime("Evening")).toBeNull();
  });
});

describe("planning changes from an invitation", () => {
  it("proposes a booking and one shoot per function, with dates read by studio-core", () => {
    const plan = planDocumentChanges(reading({
      kind: "booking", clientName: "Priya & Arjun",
      events: [
        { type: "Sangeet", date: "Saturday, 13th February 2027", time: "7:00 PM onwards", venue: "Taj Coromandel" },
        { type: "Wedding", date: "14.02.2027", time: "6:30 AM", venue: "Sri Kapaleeshwarar Kalyana Mandapam" },
      ],
    }), TODAY);
    expect(plan.changes.map((change) => change.tool)).toEqual(["addBooking", "addEvent", "addEvent"]);
    expect(plan.changes[0]?.args.fields).toEqual({ clientName: "Priya & Arjun", eventType: "Sangeet", eventDate: "2027-02-13", start: "19:00", venue: "Taj Coromandel" });
    expect(plan.eventDates).toEqual(["2027-02-13", "2027-02-14"]);
    expect(plan.questions).toEqual([]);
  });

  it("leaves an unreadable date out and asks about it", () => {
    const plan = planDocumentChanges(reading({ kind: "booking", clientName: "Meera", events: [{ type: "Wedding", date: "Vasant Panchami", time: null, venue: null }] }), TODAY);
    expect(plan.changes).toEqual([{ tool: "addBooking", args: { fields: { clientName: "Meera", eventType: "Wedding" } } }]);
    expect(plan.questions).toEqual(['What is the date of the Wedding? The document shows "Vasant Panchami"']);
  });

  it("proposes nothing without a name and asks whose booking it is", () => {
    const plan = planDocumentChanges(reading({ kind: "booking", clientName: null, events: [{ type: "Wedding", date: "14 Feb 2027", time: null, venue: null }] }), TODAY);
    expect(plan.changes).toEqual([]);
    expect(plan.questions[0]).toMatch(/Whose booking/);
  });

  it("produces input every change tool accepts", () => {
    const plan = planDocumentChanges(reading({ kind: "booking", clientName: "Priya", phone: "+91 98400 12345", events: [{ type: "Wedding", date: "14 Feb 2027", time: "7 pm", venue: "Hall" }] }), TODAY);
    for (const change of plan.changes) expect(findChangeTool(change.tool)?.input.safeParse(change.args).success).toBe(true);
    expect(plan.changes.map((change) => change.tool)).toEqual(["addBooking", "addClient", "addEvent"]);
  });
});

describe("planning changes from a payment screenshot", () => {
  it("reads the amount in studio-core and proposes the payment", () => {
    const plan = planDocumentChanges(reading({ kind: "payment", clientName: "ARJUN KUMAR", amount: "₹ 25,000.00", paymentDate: "18 Dec 2026", method: "UPI", reference: "634512987654" }), TODAY);
    expect(plan.changes).toEqual([{ tool: "addPayment", args: { fields: { clientName: "ARJUN KUMAR", amount: "25000", date: "2026-12-18", method: "UPI", reference: "634512987654" } } }]);
  });

  it("asks for the amount when it is missing or unreadable, never zero", () => {
    expect(planDocumentChanges(reading({ kind: "payment", clientName: "Arjun", amount: null }), TODAY)).toMatchObject({ changes: [], questions: [expect.stringMatching(/How much was paid/)] });
    expect(planDocumentChanges(reading({ kind: "payment", clientName: "Arjun", amount: "Rs. ##,000" }), TODAY).changes).toEqual([]);
  });
});

describe("planning changes from an enquiry", () => {
  it("proposes the enquiry with today as the asked date and returns the dates to check", () => {
    const plan = planDocumentChanges(reading({ kind: "enquiry", clientName: "Kavya", phone: "98765 43210", events: [{ type: "Engagement", date: "10th March", time: null, venue: null }] }), TODAY);
    expect(plan.changes).toEqual([{ tool: "addEnquiry", args: { fields: { name: "Kavya", phone: "98765 43210", askedDate: TODAY, eventDate: "2027-03-10" } } }]);
    expect(plan.eventDates).toEqual(["2027-03-10"]);
  });
});

it("proposes nothing for a document that is none of the three", () => {
  expect(planDocumentChanges(reading({ kind: "unknown" }), TODAY)).toEqual({ kind: "unknown", changes: [], questions: [], eventDates: [] });
});

describe("detecting a file's type from its bytes", () => {
  const bytes = (...values: (number | string)[]) => new Uint8Array(values.flatMap((value) => (typeof value === "string" ? [...value].map((ch) => ch.charCodeAt(0)) : [value])));

  it.each([
    [bytes(0x89, "PNG", 0x0d, 0x0a), "image/png"],
    [bytes(0xff, 0xd8, 0xff, 0xe0), "image/jpeg"],
    [bytes("%PDF-1.7"), "application/pdf"],
    [bytes("RIFF", 0, 0, 0, 0, "WEBP"), "image/webp"],
    [bytes(0, 0, 0, 24, "ftypheic"), "image/heic"],
  ])("recognises %s", (file, type) => {
    expect(detectDocumentType(file)).toBe(type);
  });

  it("refuses a file whose content is not a supported type, whatever its name", () => {
    expect(detectDocumentType(bytes("PK", 3, 4))).toBeNull();
    expect(detectDocumentType(bytes("<html>"))).toBeNull();
  });
});

describe("describing a date check", () => {
  it("never calls a date free outright when some shoot rows could not be read", () => {
    expect(describeDateCheck("2027-02-14", { date: "2027-02-14", isFree: true, events: [] }, false)).toBe("14 Feb 2027 is free");
    expect(describeDateCheck("2027-02-14", { date: "2027-02-14", isFree: true, events: [] }, true)).toMatch(/looks free, but some shoot rows could not be read/);
  });
});
