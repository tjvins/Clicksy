import type { Cell } from "@phos/studio-core";
import { AppError } from "./errors";
import { writeLog } from "./log";
import { copyKey, readCopy, writeCopy } from "./server-copy";
import type { CopyUse } from "./studio-data";

const DRIVE = "https://www.googleapis.com/drive/v3";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const TOKEN_INFO = "https://oauth2.googleapis.com/tokeninfo";

/**
 * `drive.readonly` lists and reads every file in the folder the owner picks (a picked folder under `drive.file` would show
 * none of its files); `spreadsheets` writes confirmed changes into those sheets; `drive.file` creates the Activity sheet
 */
export const REQUIRED_SCOPES = [
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive.appdata",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/spreadsheets",
];

/** Picker ids are base64url-like; anything else is refused before it reaches a Google URL */
export const SPREADSHEET_ID = /^[A-Za-z0-9_-]{10,128}$/;

type GoogleCall = { token: string; url: string; init?: RequestInit; notFound?: AppError };

async function callGoogle({ token, url, init, notFound }: GoogleCall): Promise<Response> {
  const res = await fetch(url, { ...init, headers: { ...init?.headers, Authorization: `Bearer ${token}` } });
  if (res.ok) return res;
  const path = new URL(url).pathname;
  const reasons = await readErrorReasons(res);
  // Google's status words and reasons (PERMISSION_DENIED, SERVICE_DISABLED, ...) say why without carrying studio data
  writeLog("warn", "google api refused", { googleStatus: res.status, path, googleReasons: reasons.join(",") });
  if (res.status === 401) throw new AppError(401, "GOOGLE_TOKEN_INVALID", "Your Google access has expired. Sign in again");
  if (res.status === 429 || (res.status === 403 && reasons.some((reason) => /ratelimit|quota|resource_exhausted/i.test(reason)))) {
    throw new AppError(503, "GOOGLE_BUSY", "Google is busy right now. Try again in a minute");
  }
  // An API switched off in the Cloud project is the operator's setup, not the owner's sheet, so never "pick it again"
  if (res.status === 403 && reasons.includes("SERVICE_DISABLED")) throw new AppError(503, "GOOGLE_API_DISABLED", "phOS's Google setup is not finished. Try again later");
  if ((res.status === 403 || res.status === 404) && notFound) throw notFound;
  throw new Error(`google api ${path} returned ${res.status}`);
}

// Google answers quota and rate limits with 403 too; those mean "try later", not "pick the sheet again"
async function readErrorReasons(res: Response): Promise<string[]> {
  const body = (await res.json().catch(() => null)) as { error?: { status?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] } } | null;
  return [body?.error?.status, ...(body?.error?.errors ?? []).map((e) => e.reason), ...(body?.error?.details ?? []).map((d) => d.reason)]
    .filter((reason): reason is string => typeof reason === "string" && /^[A-Za-z_]{1,64}$/.test(reason));
}

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

type TokenInfo = { sub?: string; azp?: string; scope?: string; exp?: string };

/**
 * The access token must belong to the same Google account as the verified ID token and carry phOS's scopes,
 * so one account's token can never read another studio's sheets under the wrong identity. Google's answer is kept in
 * memory until the token expires, so later questions skip the round trip; the comparison still runs on every call
 */
export async function verifyAccessToken(token: string, studioId: string, clientIds: readonly string[], uses: CopyUse[] = []): Promise<boolean> {
  const info = await readTokenInfo(token, uses);
  if (info === null) return false;
  const scopes = (info.scope ?? "").split(" ");
  return info.sub === studioId && clientIds.includes(info.azp ?? "") && REQUIRED_SCOPES.every((scope) => scopes.includes(scope));
}

async function readTokenInfo(token: string, uses: CopyUse[]): Promise<TokenInfo | null> {
  const key = await copyKey("tokeninfo", token);
  const now = Date.now();
  const cached = readCopy<TokenInfo>(key);
  if (cached && Number(cached.version) * 1000 > now) {
    uses.push("memory");
    return cached.value;
  }
  const res = await fetch(TOKEN_INFO, { method: "POST", body: new URLSearchParams({ access_token: token }) });
  if (res.status === 400) return null;
  if (!res.ok) throw new Error(`google tokeninfo returned ${res.status}`);
  const info = await readJson<TokenInfo>(res);
  uses.push("read");
  // Only a token with a known expiry is kept, and never past it
  if (info.exp && /^\d+$/.test(info.exp)) writeCopy(key, { value: info, version: info.exp, readAt: now, checkedAt: now });
  return info;
}

/** The newest file with this name in the app data folder, or null when phOS has not saved it yet */
export async function findAppDataFile(token: string, name: string): Promise<{ id: string; modifiedTime: string | null } | null> {
  const query = new URLSearchParams({ spaces: "appDataFolder", q: `name = '${name}' and trashed = false`, fields: "files(id,modifiedTime)", orderBy: "modifiedTime desc", pageSize: "1" });
  const list = await readJson<{ files?: { id: string; modifiedTime?: string }[] }>(await callGoogle({ token, url: `${DRIVE}/files?${query}` }));
  const file = list.files?.[0];
  return file ? { id: file.id, modifiedTime: file.modifiedTime ?? null } : null;
}

/** True when the file was deleted or is in the owner's trash (the Sheets API still opens a trashed spreadsheet) */
export async function isFileGone(token: string, id: string): Promise<boolean> {
  const gone = new AppError(404, "FILE_GONE", "The file is no longer in Google Drive");
  try {
    const file = await readJson<{ trashed?: boolean }>(await callGoogle({ token, url: `${DRIVE}/files/${encodeURIComponent(id)}?fields=trashed`, notFound: gone }));
    return file.trashed === true;
  } catch (err) {
    if (err === gone) return true;
    throw err;
  }
}

/** Replaces a file's content; used for the mapping file when phOS adds its own Team sheet to it (M22) */
export async function replaceFileContent(token: string, id: string, content: string): Promise<void> {
  const init = { method: "PATCH", headers: { "Content-Type": "application/json" }, body: content };
  await callGoogle({ token, url: `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media`, init });
}

export async function downloadFile(token: string, id: string): Promise<string> {
  return (await callGoogle({ token, url: `${DRIVE}/files/${encodeURIComponent(id)}?alt=media` })).text();
}

function documentNotAccessible(): AppError {
  return new AppError(404, "DOCUMENT_NOT_ACCESSIBLE", "phOS cannot open that document. Check it is still in your studio folder");
}

/** A document's size and last change, so an oversized file is refused before it is downloaded */
export async function readDocumentInfo(token: string, id: string): Promise<{ size: number | null; modifiedTime: string | null }> {
  const url = `${DRIVE}/files/${encodeURIComponent(id)}?fields=size,modifiedTime&supportsAllDrives=true`;
  const body = await readJson<{ size?: string; modifiedTime?: string }>(await callGoogle({ token, url, notFound: documentNotAccessible() }));
  return { size: body.size && /^\d+$/.test(body.size) ? Number(body.size) : null, modifiedTime: body.modifiedTime ?? null };
}

export async function downloadBytes(token: string, id: string): Promise<Uint8Array> {
  const url = `${DRIVE}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  return new Uint8Array(await (await callGoogle({ token, url, notFound: documentNotAccessible() })).arrayBuffer());
}

/** A Google Doc as plain text (Drive's export, capped by Google at 10 MB) */
export async function exportGoogleDocText(token: string, id: string): Promise<string> {
  const url = `${DRIVE}/files/${encodeURIComponent(id)}/export?mimeType=text%2Fplain`;
  return (await callGoogle({ token, url, notFound: documentNotAccessible() })).text();
}

/** Drive's last-change time of a picked spreadsheet, used to skip re-reading one that has not changed */
export async function readModifiedTime(token: string, spreadsheetId: string): Promise<string | null> {
  const url = `${DRIVE}/files/${encodeURIComponent(spreadsheetId)}?fields=modifiedTime`;
  return (await readJson<{ modifiedTime?: string }>(await callGoogle({ token, url, notFound: sheetNotAccessible() }))).modifiedTime ?? null;
}

function sheetNotAccessible(): AppError {
  return new AppError(403, "SHEET_NOT_ACCESSIBLE", "phOS cannot open one of your sheets. Pick it again in Settings");
}

function quoteTab(tab: string): string {
  return `'${tab.replace(/'/g, "''")}'`;
}

/**
 * Each range's rows in request order, with numbers and date serials unformatted so studio-core parses them. `FORMULA`
 * shows which cells a formula fills, for change planning
 */
export async function batchReadRanges(token: string, spreadsheetId: string, ranges: readonly string[], render: "UNFORMATTED_VALUE" | "FORMULA" = "UNFORMATTED_VALUE"): Promise<Cell[][][]> {
  const query = new URLSearchParams({ valueRenderOption: render, dateTimeRenderOption: "SERIAL_NUMBER" });
  for (const range of ranges) query.append("ranges", range);
  const url = `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query}`;
  const body = await readJson<{ valueRanges?: { values?: Cell[][] }[] }>(await callGoogle({ token, url, notFound: sheetNotAccessible() }));
  return ranges.map((_, index) => body.valueRanges?.[index]?.values ?? []);
}

/** Every column, so the header hash covers the same row the mapping review hashed */
export function tabRows(tab: string, rows: number): string {
  return `${quoteTab(tab)}!1:${rows}`;
}

export async function readSpreadsheetInfo(token: string, spreadsheetId: string): Promise<{ title: string; tabs: string[] }> {
  const url = `${SHEETS}/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties.title`;
  const body = await readJson<{ properties?: { title?: string }; sheets?: { properties?: { title?: string } }[] }>(
    await callGoogle({ token, url, notFound: sheetNotAccessible() }),
  );
  const tabs = (body.sheets ?? []).flatMap((sheet) => (sheet.properties?.title ? [sheet.properties.title] : []));
  return { title: body.properties?.title ?? "", tabs };
}

const FOLDER_MIME = "application/vnd.google-apps.folder";
const SHEET_MIME = "application/vnd.google-apps.spreadsheet";
// Spreadsheet files the Sheets API cannot read; named to the owner so a missing Excel register is never a silent gap
const OTHER_SPREADSHEET_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/csv",
  "application/vnd.oasis.opendocument.spreadsheet",
]);
/** Documents phOS reads for questions (M18), by Drive type */
export const DOCUMENT_MIMES: Record<string, "google_doc" | "word" | "pdf" | "text"> = {
  "application/vnd.google-apps.document": "google_doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "word",
  "application/pdf": "pdf",
  "text/plain": "text",
};
// Old binary Word files cannot be read; named so the owner can save them as .docx
const OLD_WORD_MIME = "application/msword";
const MAX_FOLDER_DEPTH = 3;
const MAX_FOLDER_ENTRIES = 200;

export type DriveEntry = { id: string; name: string; mimeType: string; modifiedTime: string };
export type FolderContents = { name: string; sheets: DriveEntry[]; otherSpreadsheets: DriveEntry[]; documents: DriveEntry[]; oldWordFiles: DriveEntry[] };

/**
 * Google Sheets and documents in a folder and its subfolders (up to 3 levels, 200 entries), newest first. Excel, CSV and
 * ODS files and old .doc files are returned apart, since they cannot be read. Photos, videos and other files are never listed, so a folder full
 * of shoot images cannot crowd the sheets out. A file id that is not a folder is refused
 */
export async function listFolderSheets(token: string, folderId: string): Promise<FolderContents> {
  const notFound = new AppError(404, "FOLDER_NOT_ACCESSIBLE", "phOS cannot open that folder. Choose it again in Settings");
  const url = `${DRIVE}/files/${encodeURIComponent(folderId)}?fields=name,mimeType&supportsAllDrives=true`;
  const folder = await readJson<{ name?: string; mimeType?: string }>(await callGoogle({ token, url, notFound }));
  if (folder.mimeType !== FOLDER_MIME) throw new AppError(422, "NOT_A_FOLDER", "Choose a folder, not a file");
  const entries: DriveEntry[] = [];
  let level = [folderId];
  for (let depth = 0; depth < MAX_FOLDER_DEPTH && level.length > 0 && entries.length < MAX_FOLDER_ENTRIES; depth += 1) {
    const found = await listChildren(token, level, MAX_FOLDER_ENTRIES - entries.length);
    entries.push(...found);
    level = found.filter((entry) => entry.mimeType === FOLDER_MIME).map((entry) => entry.id);
  }
  const newestFirst = (a: DriveEntry, b: DriveEntry) => b.modifiedTime.localeCompare(a.modifiedTime);
  return {
    name: folder.name ?? "",
    sheets: entries.filter((entry) => entry.mimeType === SHEET_MIME).sort(newestFirst),
    otherSpreadsheets: entries.filter((entry) => OTHER_SPREADSHEET_MIMES.has(entry.mimeType)).sort(newestFirst),
    documents: entries.filter((entry) => Object.hasOwn(DOCUMENT_MIMES, entry.mimeType)).sort(newestFirst),
    oldWordFiles: entries.filter((entry) => entry.mimeType === OLD_WORD_MIME).sort(newestFirst),
  };
}

// Parents per query: one Drive call covers many subfolders, so a folder with a subfolder per shoot stays a handful of calls
const PARENTS_PER_QUERY = 40;
const LISTED_MIMES = [FOLDER_MIME, SHEET_MIME, ...OTHER_SPREADSHEET_MIMES, ...Object.keys(DOCUMENT_MIMES), OLD_WORD_MIME];

/** Folders and spreadsheet files directly inside these folders, one query per 40 parents, following Drive's pages */
async function listChildren(token: string, folderIds: readonly string[], limit: number): Promise<DriveEntry[]> {
  const entries: DriveEntry[] = [];
  for (let start = 0; start < folderIds.length && entries.length < limit; start += PARENTS_PER_QUERY) {
    // Folder ids are Drive's own (checked against SPREADSHEET_ID: letters, digits, - and _), so they are safe in the query
    const parents = folderIds.slice(start, start + PARENTS_PER_QUERY).map((id) => `'${id}' in parents`).join(" or ");
    const kinds = LISTED_MIMES.map((mime) => `mimeType = '${mime}'`).join(" or ");
    let pageToken: string | undefined;
    do {
      const query = new URLSearchParams({
        q: `(${parents}) and (${kinds}) and trashed = false`,
        fields: "nextPageToken,files(id,name,mimeType,modifiedTime)",
        pageSize: String(MAX_FOLDER_ENTRIES),
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
        ...(pageToken ? { pageToken } : {}),
      });
      const list = await readJson<{ nextPageToken?: string; files?: Partial<DriveEntry>[] }>(await callGoogle({ token, url: `${DRIVE}/files?${query}` }));
      for (const file of list.files ?? []) {
        if (file.id && SPREADSHEET_ID.test(file.id)) entries.push({ id: file.id, name: file.name ?? "Untitled", mimeType: file.mimeType ?? "", modifiedTime: file.modifiedTime ?? "" });
      }
      pageToken = list.nextPageToken;
    } while (pageToken && entries.length < limit);
  }
  return entries.slice(0, limit);
}

/** Oldest spreadsheet phOS created with this role tag (a `drive.file` file, so only phOS's own) */
export async function findTaggedSpreadsheet(token: string, role: string): Promise<string | null> {
  const query = new URLSearchParams({
    q: `appProperties has { key='clicksyRole' and value='${role}' } and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`,
    fields: "files(id)",
    orderBy: "createdTime",
    pageSize: "1",
  });
  const list = await readJson<{ files?: { id: string }[] }>(await callGoogle({ token, url: `${DRIVE}/files?${query}` }));
  return list.files?.[0]?.id ?? null;
}

export async function createTaggedSpreadsheet(token: string, name: string, role: string): Promise<string> {
  const init = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.spreadsheet", appProperties: { clicksyRole: role } }),
  };
  return (await readJson<{ id: string }>(await callGoogle({ token, url: `${DRIVE}/files?fields=id`, init }))).id;
}

/** RAW input so a value that starts with "=" is stored as text, never run as a formula */
export async function appendRows(token: string, spreadsheetId: string, rows: readonly (readonly string[])[]): Promise<void> {
  const query = new URLSearchParams({ valueInputOption: "RAW", insertDataOption: "INSERT_ROWS" });
  const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: rows }) };
  await callGoogle({ token, url: `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/A:F:append?${query}`, init });
}

/** One range of the first tab (the Activity sheet has only one), as plain values */
export async function readRange(token: string, spreadsheetId: string, range: string): Promise<Cell[][]> {
  const [rows = []] = await batchReadRanges(token, spreadsheetId, [range]);
  return rows;
}

export function cellRange(tab: string, cell: string): string {
  return `${quoteTab(tab)}!${cell}`;
}

/**
 * USER_ENTERED, as if the owner typed it, so dates and amounts keep the column's number formats. Every text value
 * arrives from studio-core with a leading apostrophe, so nothing is run as a formula or re-read as a date
 */
export async function writeCells(token: string, spreadsheetId: string, cells: readonly { range: string; value: string | number }[]): Promise<void> {
  const body = { valueInputOption: "USER_ENTERED", data: cells.map(({ range, value }) => ({ range, values: [[value]] })) };
  const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  await callGoogle({ token, url: `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, init, notFound: sheetNotAccessible() });
}

/** Inserts one blank row before `row` (1-based), formatted like the row above, so a totals row moves down */
export async function insertRow(token: string, spreadsheetId: string, tab: string, row: number): Promise<void> {
  const sheetId = await readSheetId(token, spreadsheetId, tab);
  if (sheetId === undefined) throw new AppError(409, "SHEET_TAB_MISSING", "That tab is no longer in the sheet. Review it in Settings");
  const request = { insertDimension: { range: { sheetId, dimension: "ROWS", startIndex: row - 1, endIndex: row }, inheritFromBefore: true } };
  const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requests: [request] }) };
  await callGoogle({ token, url: `${SHEETS}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, init, notFound: sheetNotAccessible() });
}

/** The tab's numeric id (the `gid` in its link); undefined when the tab is no longer in the spreadsheet */
async function readSheetId(token: string, spreadsheetId: string, tab: string): Promise<number | undefined> {
  const url = `${SHEETS}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title)`;
  const info = await readJson<{ sheets?: { properties?: { sheetId?: number; title?: string } }[] }>(await callGoogle({ token, url, notFound: sheetNotAccessible() }));
  return info.sheets?.find((sheet) => sheet.properties?.title === tab)?.properties?.sheetId;
}

/** Opens the spreadsheet at that row of the tab; just the spreadsheet when the tab has gone */
export async function buildRowLink(token: string, spreadsheetId: string, tab: string, row: number): Promise<string> {
  const base = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;
  const sheetId = await readSheetId(token, spreadsheetId, tab);
  return sheetId === undefined ? base : `${base}#gid=${sheetId}&range=A${row}`;
}
