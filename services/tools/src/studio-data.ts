import {
  buildStudioData,
  mappingProfileSchema,
  tabRange,
  tabsBySpreadsheet,
  TabTooLargeError,
  type Cell,
  type EntityName,
  type MappingProfile,
  type StudioData,
} from "@clicksy/studio-core";
import { AppError } from "./errors";
import { batchReadRanges, downloadFile, findAppDataFile, readModifiedTime } from "./google";
import { canRevalidate, copyKey, isFresh, readCopy, writeCopy } from "./server-copy";

/** Saved by the Mac app's mapping review (M2) in the owner's Drive app data folder */
export const MAPPING_FILE = "clicksy-mapping.json";

/** How a read was served, for the timing log: from memory, kept after a Drive check, or read from Google */
export type CopyUse = "memory" | "revalidated" | "read";
/** `isReload`: the owner asked for a fresh read, so the server copy is refilled but not used */
export type CopyOptions = { uses: CopyUse[]; isReload: boolean };

export async function readMappingProfile(token: string, copy: CopyOptions = { uses: [], isReload: false }): Promise<MappingProfile> {
  const { uses } = copy;
  const key = await copyKey("mapping", token);
  const now = Date.now();
  const cached = copy.isReload ? null : readCopy<MappingProfile>(key);
  // Always one Drive check: a mapping the owner just re-confirmed must apply to the very next question
  const file = await findAppDataFile(token, MAPPING_FILE);
  if (file === null) throw new AppError(409, "MAPPING_MISSING", "Finish setup: confirm which sheets Clicksy reads");
  if (cached && cached.version !== null && cached.version === file.modifiedTime) {
    writeCopy(key, { ...cached, checkedAt: now });
    uses.push("revalidated");
    return cached.value;
  }
  const parsed = mappingProfileSchema.safeParse(parseJson(await downloadFile(token, file.id)));
  if (!parsed.success) throw new AppError(409, "MAPPING_INVALID", "Your sheet setup could not be read. Review it again in Settings");
  writeCopy(key, { value: parsed.data, version: file.modifiedTime, readAt: now, checkedAt: now });
  uses.push("read");
  return parsed.data;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // A corrupt file is the same owner-facing problem as a schema mismatch: the schema rejects null
    return null;
  }
}

/** Reads only the tabs mapped to the given entities, one batched call per spreadsheet, all spreadsheets in parallel */
export async function loadStudioData(token: string, profile: MappingProfile, entities: readonly EntityName[], copy: CopyOptions = { uses: [], isReload: false }): Promise<StudioData> {
  const rows = new Map<string, Cell[][]>();
  await Promise.all(
    [...tabsBySpreadsheet(profile, entities)].map(async ([spreadsheetId, tabs]) => {
      const values = await readTabs(token, spreadsheetId, tabs.map((tab) => tab.tab), copy);
      for (const tab of tabs) rows.set(`${spreadsheetId}|${tab.tab}`, values.get(tab.tab) ?? []);
    }),
  );
  try {
    return await buildStudioData(profile, entities, (tab) => rows.get(`${tab.spreadsheetId}|${tab.tab}`) ?? []);
  } catch (err) {
    if (err instanceof TabTooLargeError) throw new AppError(422, err.code, err.message);
    throw err;
  }
}

type TabRows = Map<string, Cell[][]>;

/** Rows of these tabs from memory when Drive says the spreadsheet is unchanged, otherwise from Google */
async function readTabs(token: string, spreadsheetId: string, tabs: string[], { uses, isReload }: CopyOptions): Promise<TabRows> {
  const key = await copyKey("rows", token, spreadsheetId);
  const now = Date.now();
  const cached = isReload ? null : readCopy<TabRows>(key);
  const hasAll = cached !== null && tabs.every((tab) => cached.value.has(tab));
  if (cached && hasAll && isFresh(cached, now)) {
    uses.push("memory");
    return cached.value;
  }
  if (cached && hasAll && canRevalidate(cached, now)) {
    const version = await readModifiedTime(token, spreadsheetId);
    if (version === cached.version) {
      writeCopy(key, { ...cached, checkedAt: now }, cellsIn(cached.value));
      uses.push("revalidated");
      return cached.value;
    }
  }
  // The version is read alongside the rows; an edit landing between the two is re-read within MAX_AGE_MS at most
  const [version, values] = await Promise.all([readModifiedTime(token, spreadsheetId), batchReadRanges(token, spreadsheetId, tabs.map(tabRange))]);
  const fresh: TabRows = new Map(tabs.map((tab, index) => [tab, values[index] ?? []]));
  writeCopy(key, { value: fresh, version, readAt: now, checkedAt: now }, cellsIn(fresh));
  uses.push("read");
  return fresh;
}

function cellsIn(tabs: TabRows): number {
  let count = 0;
  for (const rows of tabs.values()) for (const row of rows) count += row.length;
  return Math.max(count, 1);
}
