import type { Cell } from "@clicksy/studio-core";
import { AppError } from "./errors";
import { writeLog } from "./log";
import { copyKey, readCopy, writeCopy } from "./server-copy";
import type { CopyUse } from "./studio-data";

const DRIVE = "https://www.googleapis.com/drive/v3";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const TOKEN_INFO = "https://oauth2.googleapis.com/tokeninfo";

export const REQUIRED_SCOPES = ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/drive.appdata"];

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
  if (res.status === 403 && reasons.includes("SERVICE_DISABLED")) throw new AppError(503, "GOOGLE_API_DISABLED", "Clicksy's Google setup is not finished. Try again later");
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
 * The access token must belong to the same Google account as the verified ID token and carry Clicksy's scopes,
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

/** The newest file with this name in the app data folder, or null when Clicksy has not saved it yet */
export async function findAppDataFile(token: string, name: string): Promise<{ id: string; modifiedTime: string | null } | null> {
  const query = new URLSearchParams({ spaces: "appDataFolder", q: `name = '${name}' and trashed = false`, fields: "files(id,modifiedTime)", orderBy: "modifiedTime desc", pageSize: "1" });
  const list = await readJson<{ files?: { id: string; modifiedTime?: string }[] }>(await callGoogle({ token, url: `${DRIVE}/files?${query}` }));
  const file = list.files?.[0];
  return file ? { id: file.id, modifiedTime: file.modifiedTime ?? null } : null;
}

export async function downloadFile(token: string, id: string): Promise<string> {
  return (await callGoogle({ token, url: `${DRIVE}/files/${encodeURIComponent(id)}?alt=media` })).text();
}

/** Drive's last-change time of a picked spreadsheet, used to skip re-reading one that has not changed */
export async function readModifiedTime(token: string, spreadsheetId: string): Promise<string | null> {
  const url = `${DRIVE}/files/${encodeURIComponent(spreadsheetId)}?fields=modifiedTime`;
  return (await readJson<{ modifiedTime?: string }>(await callGoogle({ token, url, notFound: sheetNotAccessible() }))).modifiedTime ?? null;
}

function sheetNotAccessible(): AppError {
  return new AppError(403, "SHEET_NOT_ACCESSIBLE", "Clicksy cannot open one of your sheets. Pick it again in Settings");
}

function quoteTab(tab: string): string {
  return `'${tab.replace(/'/g, "''")}'`;
}

/** Each range's rows in request order, with numbers and date serials unformatted so studio-core parses them */
export async function batchReadRanges(token: string, spreadsheetId: string, ranges: readonly string[]): Promise<Cell[][][]> {
  const query = new URLSearchParams({ valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "SERIAL_NUMBER" });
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

/** Oldest spreadsheet Clicksy created with this role tag; drive.file only shows files Clicksy made or the owner picked */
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
  await callGoogle({ token, url: `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values/A:E:append?${query}`, init });
}
