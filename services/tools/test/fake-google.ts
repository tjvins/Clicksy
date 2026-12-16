import { hashHeaderRow, type Cell, type EntityName } from "@clicksy/studio-core";
import { CLIENT_ID, STUDIO_ID } from "./helpers";

export const ACCESS_TOKEN = "ya29.test-access-token";
export const SPREADSHEET = "sheetStudio2026";

type FixtureTab = { tab: string; entity: EntityName; headerRow: number; columns: Record<string, string>; rows: Cell[][] };

// Staging fixture sheets: invented names and numbers. Today in these tests is 2026-03-01 in Asia/Kolkata
export const FIXTURE_TABS: FixtureTab[] = [
  {
    tab: "Clients", entity: "Client", headerRow: 1,
    columns: { name: "Customer Name", phone: "Mobile", externalRef: "Client Code" },
    rows: [["Customer Name", "Mobile", "Client Code"], ["Priya Sharma", "98765 43210", "C-1"], ["Priya Sharma", "+91 91234 56789", "C-2"], ["Meera Iyer", "09876501234", "C-3"]],
  },
  {
    tab: "Bookings", entity: "Booking", headerRow: 1,
    columns: { bookingRef: "Booking ID", clientName: "Client", packageValue: "Package", status: "Status", eventDate: "Event Date" },
    rows: [
      ["Booking ID", "Client", "Package", "Status", "Event Date"],
      ["BK-1", "Meera Iyer", "₹1,00,000", "Confirmed", "01/03/2026"],
      ["BK-2", "Rahul Verma", "2 lakh", "Booked", "05/03/2026"],
      ["BK-3", "Sana Khan", "", "Hold", "05/03/2026"],
    ],
  },
  {
    tab: "Payments", entity: "Payment", headerRow: 2,
    columns: { clientName: "Client Name", bookingRef: "Booking ID", amount: "Amount Paid", date: "Paid On", status: "Status" },
    rows: [
      ["Payments 2026", null, null, null, null],
      ["Client Name", "Booking ID", "Amount Paid", "Paid On", "Status"],
      ["Meera Iyer", "BK-1", "40,000", "10/02/2026", "Received"],
      ["Rahul Verma", "BK-2", 50000, "01/03/2026", "Paid"],
      ["Rahul Verma", "BK-2", "10,000", "01/03/2026", "Refunded"],
      ["Grand Total", null, 100000, null, null],
    ],
  },
  {
    tab: "Milestones", entity: "PaymentMilestone", headerRow: 1,
    columns: { clientName: "Client", bookingRef: "Booking ID", name: "Milestone", amount: "Amount", dueDate: "Due Date" },
    rows: [["Client", "Booking ID", "Milestone", "Amount", "Due Date"], ["Meera Iyer", "BK-1", "Advance", "50000", "01/02/2026"], ["Meera Iyer", "BK-1", "Delivery", "50000", "20/03/2026"]],
  },
  {
    tab: "Events", entity: "Event", headerRow: 1,
    columns: { bookingRef: "Booking ID", clientName: "Client", date: "Date", start: "Start", venue: "Venue" },
    rows: [["Booking ID", "Client", "Date", "Start", "Venue"], ["BK-1", "Meera Iyer", "01/03/2026", "10:00", "Taj"], ["BK-2", "Rahul Verma", "02/03/2026", "09:00", "Udaipur Palace"]],
  },
  {
    tab: "Crew", entity: "CrewAssignment", headerRow: 1,
    columns: { eventDate: "Date", clientName: "Client", crewName: "Crew", role: "Role" },
    rows: [["Date", "Client", "Crew", "Role"], ["01/03/2026", "Meera Iyer", "Ravi", "Photo"], ["05/03/2026", "Rahul Verma", "Ravi", "Photo"]],
  },
  {
    tab: "Projects", entity: "Project", headerRow: 1,
    columns: { clientName: "Client", bookingRef: "Booking ID", backup: "Backup", editing: "Editing", promisedDate: "Promised Date" },
    rows: [["Client", "Booking ID", "Backup", "Editing", "Promised Date"], ["Meera Iyer", "BK-1", "Done", "In progress", "04/03/2026"]],
  },
  {
    tab: "Enquiries", entity: "Enquiry", headerRow: 1,
    columns: { name: "Name", eventDate: "Event Date", status: "Status", quoteAmount: "Quote", followUpDate: "Follow Up" },
    rows: [["Name", "Event Date", "Status", "Quote", "Follow Up"], ["Kavya", "01/05/2026", "Quoted", "90000", "28/02/2026"], ["Anil", "01/05/2026", "New", "", ""]],
  },
];

/** Input for each tool that needs one, used when every tool is run over the fixture sheets */
export const TOOL_INPUTS: Record<string, Record<string, unknown>> = {
  checkAvailability: { date: "2026-03-05" },
  searchClient: { query: "Meera" },
  getClientDetails: { query: "Meera" },
  getBookingDetails: { bookingRef: "BK-1" },
  draftMessage: { purpose: "payment_reminder", clientName: "Meera Iyer" },
  queryRows: { tab: "Payments", groupBy: "Status" },
};

export async function buildMappingProfile(tabs = FIXTURE_TABS) {
  const sheets = await Promise.all(
    tabs.map(async (tab) => ({
      spreadsheetId: SPREADSHEET, tab: tab.tab, entity: tab.entity, headerRow: tab.headerRow, columns: tab.columns,
      dateFormat: "DD/MM/YYYY", currency: "INR", structureHash: await hashHeaderRow(tab.rows[tab.headerRow - 1] ?? []),
    })),
  );
  return { version: 1, sheets, timezone: "Asia/Kolkata" };
}

/** A scripted Gemini turn: inspects the request the Worker sent and returns the model's reply body */
export type GeminiReply = (request: GeminiRequest) => unknown;
export type GeminiRequest = { systemInstruction: { parts: { text: string }[] }; contents: { role: string; parts: Record<string, unknown>[] }[]; tools: unknown[] };

export function replyText(text: string): GeminiReply {
  return () => ({ candidates: [{ content: { role: "model", parts: [{ text }] } }] });
}

export function replyCall(name: string, args: Record<string, unknown> = {}): GeminiReply {
  return () => ({ candidates: [{ content: { role: "model", parts: [{ functionCall: { name, args } }] } }] });
}

export type FakeGoogle = {
  tabs: Map<string, Cell[][]>;
  mapping: string | null;
  /** Drive's last-change time of the mapping file; a test that saves a new mapping bumps it */
  mappingModifiedTime: string;
  tokenSub: string;
  activityId: string | null;
  appended: string[][];
  createdCount: number;
  batchGetFailure: Response | null;
  /** Drive's last-change time of the fixture spreadsheet; a test that edits a tab bumps it as Google would */
  sheetModifiedTime: string;
  batchGetCount: number;
  tokenInfoCount: number;
  /** Scripted model turns, used in order. null forwards to the real Gemini API (live evaluation) */
  gemini: GeminiReply[] | null;
  geminiRequests: GeminiRequest[];
  geminiFailure: Response | null;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function unquote(range: string): string {
  return range.replace(/!.*$/, "").replace(/^'|'$/g, "").replace(/''/g, "'");
}

/** Stands in for the Drive, Sheets and tokeninfo endpoints at the network boundary */
export async function createFakeGoogle(realFetch: typeof fetch = fetch): Promise<FakeGoogle> {
  const fake: FakeGoogle = {
    tabs: new Map(FIXTURE_TABS.map((tab) => [tab.tab, tab.rows])),
    mapping: JSON.stringify(await buildMappingProfile()),
    mappingModifiedTime: "2026-02-01T10:00:00.000Z",
    tokenSub: STUDIO_ID,
    activityId: null,
    appended: [],
    createdCount: 0,
    batchGetFailure: null,
    sheetModifiedTime: "2026-02-28T10:00:00.000Z",
    batchGetCount: 0,
    tokenInfoCount: 0,
    gemini: [],
    geminiRequests: [],
    geminiFailure: null,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? "GET";
      if (url.hostname === "generativelanguage.googleapis.com") {
        const request = JSON.parse(String(init?.body)) as GeminiRequest;
        fake.geminiRequests.push(request);
        if (fake.geminiFailure) return fake.geminiFailure;
        if (fake.gemini === null) return realFetch(input, init);
        const reply = fake.gemini.shift();
        if (!reply) return json({ error: "no scripted Gemini reply left" }, 500);
        return json(reply(request));
      }
      if (url.hostname === "oauth2.googleapis.com") {
        const token = new URLSearchParams(String(init?.body)).get("access_token");
        if (token !== ACCESS_TOKEN) return json({ error: "invalid_token" }, 400);
        fake.tokenInfoCount += 1;
        const exp = String(Math.floor(Date.now() / 1000) + 3600);
        return json({ sub: fake.tokenSub, azp: CLIENT_ID, exp, scope: "openid https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata" });
      }
      const auth = new Headers(init?.headers).get("Authorization");
      if (auth !== `Bearer ${ACCESS_TOKEN}`) return json({}, 401);
      if (url.pathname === "/drive/v3/files" && method === "GET") {
        if (url.searchParams.get("spaces") === "appDataFolder") return json({ files: fake.mapping ? [{ id: "mapping-file", modifiedTime: fake.mappingModifiedTime }] : [] });
        return json({ files: fake.activityId ? [{ id: fake.activityId }] : [] });
      }
      if (url.pathname === `/drive/v3/files/${SPREADSHEET}` && url.searchParams.get("fields") === "modifiedTime") return json({ modifiedTime: fake.sheetModifiedTime });
      if (url.pathname === "/drive/v3/files/mapping-file") return new Response(fake.mapping ?? "", { status: fake.mapping ? 200 : 404 });
      if (url.pathname === "/drive/v3/files" && method === "POST") {
        fake.createdCount += 1;
        fake.activityId = "activitySheet01";
        return json({ id: fake.activityId });
      }
      if (url.pathname === `/v4/spreadsheets/${SPREADSHEET}/values:batchGet`) {
        if (fake.batchGetFailure) return fake.batchGetFailure;
        fake.batchGetCount += 1;
        const ranges = url.searchParams.getAll("ranges");
        // As Google does: one range naming a tab that does not exist fails the whole request
        if (ranges.some((range) => !fake.tabs.has(unquote(range)))) return json({ error: { code: 400, message: "Unable to parse range" } }, 400);
        return json({ valueRanges: ranges.map((range) => ({ values: (fake.tabs.get(unquote(range)) ?? []).slice(0, Number(range.split(":").at(-1))) })) });
      }
      if (url.pathname === `/v4/spreadsheets/${SPREADSHEET}`) {
        return json({ properties: { title: "Studio 2026" }, sheets: [...fake.tabs.keys()].map((title) => ({ properties: { title } })) });
      }
      if (fake.activityId && url.pathname === `/v4/spreadsheets/${fake.activityId}/values/A:E:append`) {
        fake.appended.push(...(JSON.parse(String(init?.body)) as { values: string[][] }).values);
        return json({});
      }
      return json({ error: `unexpected ${method} ${url.pathname}` }, 404);
    },
  };
  return fake;
}
