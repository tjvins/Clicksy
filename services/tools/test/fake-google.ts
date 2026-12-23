import { hashHeaderRow, type Cell, type EntityName } from "@phos/studio-core";
import { CLIENT_ID, STUDIO_ID } from "./helpers";

export const ACCESS_TOKEN = "ya29.test-access-token";
export const SPREADSHEET = "sheetStudio2026";
export const ALL_SCOPES = "openid https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets";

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
  draftCrewMessage: { crewName: "Ravi", clientName: "Rahul Verma" },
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
  /** Scopes the access token carries, as tokeninfo reports them */
  tokenScope: string;
  /** Drive folder tree: folder id -> its name and children, as `files.list` with "in parents" returns them */
  folders: Map<string, { name: string; children: { id: string; name: string; mimeType: string; modifiedTime: string }[] }>;
  folderListCount: number;
  /** Folder documents by id: their bytes (or a Google Doc's exported text), Drive type and last change */
  documents: Map<string, { bytes: Uint8Array; mimeType: string; modifiedTime: string }>;
  documentDownloads: number;
  activityId: string | null;
  /** The phOS Team sheet (M22): its id once created, and the rows of its one tab "Sheet1" */
  teamId: string | null;
  teamRows: Cell[][];
  teamCreatedCount: number;
  /** Ids of Team sheets the owner trashed */
  trashed: Set<string>;
  appended: string[][];
  /** Rows of the Activity sheet as written so far (header included), read back by apply's double-tap check */
  activityRows: string[][];
  /** FORMULA rendering per tab, where it differs from the values */
  formulas: Map<string, Cell[][]>;
  /** Every Sheets write call (cell updates and row inserts), in order */
  writes: { kind: "cells" | "insertRow"; spreadsheetId: string; detail: unknown }[];
  /** Runs before each cell write is stored, so a test can make Google store something else */
  storeCell: (value: Cell) => Cell;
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
  /** Gemini Live socket URLs the Worker opened; Node has no WebSockets, so each gets a plain reply with none */
  liveSockets: URL[];
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function unquote(range: string): string {
  return range.replace(/!.*$/, "").replace(/^'|'$/g, "").replace(/''/g, "'");
}

function columnNumber(letters: string): number {
  return [...letters].reduce((total, letter) => total * 26 + (letter.charCodeAt(0) - 64), 0) - 1;
}

/** "'Tab'!1:10001" (rows up to), "'Tab'!7:7" (one row) or "'Tab'!C7" (one cell), as the Worker asks for them */
function readFakeRange(rows: Cell[][], range: string): Cell[][] {
  const reference = range.replace(/^.*!/, "");
  const span = /^(\d+):(\d+)$/.exec(reference);
  if (!span) return rows;
  const [, from = "1", to = "1"] = span;
  return rows.slice(Number(from) - 1, Number(to));
}

function writeFakeCell(rows: Cell[][], range: string, value: Cell): void {
  const [, letters = "A", row = "1"] = /([A-Z]+)(\d+)$/.exec(range) ?? [];
  const index = Number(row) - 1;
  while (rows.length <= index) rows.push([]);
  const cells = rows[index] ?? [];
  cells[columnNumber(letters)] = value;
  rows[index] = cells;
}

/** Stands in for the Drive, Sheets and tokeninfo endpoints at the network boundary */
export async function createFakeGoogle(realFetch: typeof fetch = fetch): Promise<FakeGoogle> {
  const fake: FakeGoogle = {
    tabs: new Map(FIXTURE_TABS.map((tab) => [tab.tab, tab.rows.map((row) => [...row])])),
    mapping: JSON.stringify(await buildMappingProfile()),
    mappingModifiedTime: "2026-02-01T10:00:00.000Z",
    tokenSub: STUDIO_ID,
    tokenScope: ALL_SCOPES,
    folders: new Map(),
    folderListCount: 0,
    documents: new Map(),
    documentDownloads: 0,
    activityId: null,
    teamId: null,
    teamRows: [],
    teamCreatedCount: 0,
    trashed: new Set(),
    appended: [],
    activityRows: [],
    formulas: new Map(),
    writes: [],
    storeCell: (value) => (typeof value === "string" && value.startsWith("'") ? value.slice(1) : value),
    createdCount: 0,
    batchGetFailure: null,
    sheetModifiedTime: "2026-02-28T10:00:00.000Z",
    batchGetCount: 0,
    tokenInfoCount: 0,
    gemini: [],
    geminiRequests: [],
    geminiFailure: null,
    liveSockets: [],
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? "GET";
      if (url.hostname === "generativelanguage.googleapis.com" && url.pathname.startsWith("/ws/")) {
        fake.liveSockets.push(url);
        return new Response(null, { status: 200 });
      }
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
        return json({ sub: fake.tokenSub, azp: CLIENT_ID, exp, scope: fake.tokenScope });
      }
      const auth = new Headers(init?.headers).get("Authorization");
      if (auth !== `Bearer ${ACCESS_TOKEN}`) return json({}, 401);
      if (url.pathname === "/drive/v3/files" && method === "GET") {
        const q = url.searchParams.get("q") ?? "";
        const parents = [...q.matchAll(/'([A-Za-z0-9_-]+)' in parents/g)].map((match) => match[1] ?? "");
        if (parents.length > 0) {
          fake.folderListCount += 1;
          const kinds = [...q.matchAll(/mimeType = '([^']+)'/g)].map((match) => match[1]);
          const files = parents.flatMap((parent) => fake.folders.get(parent)?.children ?? []).filter((file) => kinds.includes(file.mimeType));
          // Two files a page, so a test sees the Worker follow nextPageToken
          const offset = Number(url.searchParams.get("pageToken") ?? "0");
          const next = offset + 2 < files.length ? String(offset + 2) : undefined;
          return json({ files: files.slice(offset, offset + 2), ...(next ? { nextPageToken: next } : {}) });
        }
        if (url.searchParams.get("spaces") === "appDataFolder") return json({ files: fake.mapping ? [{ id: "mapping-file", modifiedTime: fake.mappingModifiedTime }] : [] });
        if (q.includes("value='team'")) return json({ files: fake.teamId ? [{ id: fake.teamId }] : [] });
        return json({ files: fake.activityId ? [{ id: fake.activityId }] : [] });
      }
      if (url.pathname === `/drive/v3/files/${SPREADSHEET}` && url.searchParams.get("fields") === "modifiedTime") return json({ modifiedTime: fake.sheetModifiedTime });
      const exported = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)\/export$/.exec(url.pathname)?.[1];
      if (exported) {
        const doc = fake.documents.get(exported);
        if (!doc || doc.mimeType !== "application/vnd.google-apps.document") return json({ error: { code: 404 } }, 404);
        fake.documentDownloads += 1;
        return new Response(doc.bytes);
      }
      const fileId = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(url.pathname)?.[1];
      const document = fileId ? fake.documents.get(fileId) : undefined;
      if (document && url.searchParams.get("fields") === "size,modifiedTime") {
        return json({ modifiedTime: document.modifiedTime, ...(document.mimeType.startsWith("application/vnd.google-apps") ? {} : { size: String(document.bytes.length) }) });
      }
      if (document && url.searchParams.get("alt") === "media") {
        fake.documentDownloads += 1;
        return new Response(document.bytes);
      }
      if (fileId && url.searchParams.get("fields") === "name,mimeType") {
        const folder = fake.folders.get(fileId);
        if (folder) return json({ name: folder.name, mimeType: "application/vnd.google-apps.folder" });
        if (fileId === SPREADSHEET) return json({ name: "Studio 2026", mimeType: "application/vnd.google-apps.spreadsheet" });
        return json({ error: { code: 404, message: "File not found" } }, 404);
      }
      if (url.pathname === "/drive/v3/files/mapping-file") return new Response(fake.mapping ?? "", { status: fake.mapping ? 200 : 404 });
      const trashCheck = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(url.pathname)?.[1];
      if (trashCheck && url.searchParams.get("fields") === "trashed") {
        if (trashCheck !== fake.teamId && !fake.trashed.has(trashCheck)) return json({ error: { code: 404 } }, 404);
        return json({ trashed: fake.trashed.has(trashCheck) });
      }
      if (url.pathname === "/upload/drive/v3/files/mapping-file" && method === "PATCH") {
        fake.mapping = String(init?.body);
        fake.mappingModifiedTime = new Date(Date.now() + 1000).toISOString();
        return json({});
      }
      if (url.pathname === "/drive/v3/files" && method === "POST" && String(init?.body).includes('"clicksyRole":"team"')) {
        fake.teamCreatedCount += 1;
        fake.teamId = `teamSheet0000${fake.teamCreatedCount}`;
        fake.teamRows = [];
        return json({ id: fake.teamId });
      }
      if (fake.teamId && url.pathname === `/v4/spreadsheets/${fake.teamId}`) return json({ properties: { title: "phOS Team" }, sheets: [{ properties: { title: "Sheet1", sheetId: 0 } }] });
      if (fake.teamId && url.pathname === `/v4/spreadsheets/${fake.teamId}/values:batchGet`) {
        return json({ valueRanges: url.searchParams.getAll("ranges").map((range) => ({ values: /!A1:D1$/.test(range) ? fake.teamRows.slice(0, 1) : readFakeRange(fake.teamRows, range) })) });
      }
      if (fake.teamId && url.pathname === `/v4/spreadsheets/${fake.teamId}/values:batchUpdate` && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { data: { range: string; values: Cell[][] }[] };
        fake.writes.push({ kind: "cells", spreadsheetId: fake.teamId, detail: body });
        for (const { range, values } of body.data) writeFakeCell(fake.teamRows, range, fake.storeCell(values[0]?.[0] ?? null));
        return json({});
      }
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
        const isFormula = url.searchParams.get("valueRenderOption") === "FORMULA";
        return json({ valueRanges: ranges.map((range) => ({ values: readFakeRange((isFormula ? fake.formulas.get(unquote(range)) : undefined) ?? fake.tabs.get(unquote(range)) ?? [], range) })) });
      }
      if (url.pathname === `/v4/spreadsheets/${SPREADSHEET}/values:batchUpdate` && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { valueInputOption: string; data: { range: string; values: Cell[][] }[] };
        fake.writes.push({ kind: "cells", spreadsheetId: SPREADSHEET, detail: body });
        for (const { range, values } of body.data) writeFakeCell(fake.tabs.get(unquote(range)) ?? [], range, fake.storeCell(values[0]?.[0] ?? null));
        return json({});
      }
      if (url.pathname === `/v4/spreadsheets/${SPREADSHEET}:batchUpdate` && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { requests: { insertDimension: { range: { sheetId: number; startIndex: number } } }[] };
        const { sheetId, startIndex } = body.requests[0]?.insertDimension.range ?? { sheetId: -1, startIndex: 0 };
        fake.writes.push({ kind: "insertRow", spreadsheetId: SPREADSHEET, detail: body });
        const tab = [...fake.tabs.keys()][sheetId];
        fake.tabs.get(tab ?? "")?.splice(startIndex, 0, []);
        return json({});
      }
      if (url.pathname === `/v4/spreadsheets/${SPREADSHEET}`) {
        const titles = [...fake.tabs.keys()];
        return json({ properties: { title: "Studio 2026" }, sheets: titles.map((title, sheetId) => ({ properties: { title, sheetId } })) });
      }
      if (fake.activityId && url.pathname === `/v4/spreadsheets/${fake.activityId}/values/A:F:append`) {
        const values = (JSON.parse(String(init?.body)) as { values: string[][] }).values;
        fake.appended.push(...values);
        fake.activityRows.push(...values);
        return json({});
      }
      if (fake.activityId && url.pathname === `/v4/spreadsheets/${fake.activityId}/values:batchGet`) {
        const range = url.searchParams.getAll("ranges")[0] ?? "";
        const columns = range === "F1" ? [5, 6] : [3, 6];
        const rows = (range === "F1" ? fake.activityRows.slice(0, 1) : fake.activityRows).map((row) => row.slice(columns[0], columns[1]));
        return json({ valueRanges: [{ values: rows }] });
      }
      if (fake.activityId && url.pathname === `/v4/spreadsheets/${fake.activityId}/values:batchUpdate` && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { data: { range: string; values: string[][] }[] };
        for (const { range, values } of body.data) if (range === "F1") (fake.activityRows[0] ??= [])[5] = values[0]?.[0] ?? "";
        return json({});
      }
      return json({ error: `unexpected ${method} ${url.pathname}` }, 404);
    },
  };
  return fake;
}
