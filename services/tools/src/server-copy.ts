/**
 * Per-isolate memory copy of what one owner's questions read again and again: the Google token check, the mapping
 * profile and sheet rows. Nothing here is written to KV or disk, and keys are SHA-256 of the access token, so an
 * entry is reachable only with the same token that read it (ARCHITECTURE section 7)
 */

/** Used without asking Google at all */
export const FRESH_MS = 60_000;
/** After this a full re-read happens even when Drive says the file is unchanged, since Drive's modifiedTime can lag an edit */
export const MAX_AGE_MS = 5 * 60_000;
const MAX_ENTRIES = 64;
/** Sheet cells held across all entries; Workers isolates have about 128 MB, and a cell costs tens of bytes in memory */
export const MAX_CELLS = 500_000;

export type CopyEntry<T> = { value: T; version: string | null; readAt: number; checkedAt: number };

const entries = new Map<string, CopyEntry<unknown>>();
const sizes = new Map<string, number>();
let cellCount = 0;

export async function copyKey(...parts: string[]): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts.join("\u0000")));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function readCopy<T>(key: string): CopyEntry<T> | null {
  return (entries.get(key) as CopyEntry<T> | undefined) ?? null;
}

/** `size` is the entry's cell count (1 for a small value); an entry bigger than the whole budget is not kept */
export function writeCopy<T>(key: string, entry: CopyEntry<T>, size = 1): void {
  removeCopy(key);
  if (size > MAX_CELLS) return;
  entries.set(key, entry);
  sizes.set(key, size);
  cellCount += size;
  // Oldest written first: a busy isolate keeps the owners asking now
  while (entries.size > MAX_ENTRIES || cellCount > MAX_CELLS) removeCopy(entries.keys().next().value as string);
}

/** Forgets an entry, so the next read goes to Google (after Clicksy itself changed the sheet) */
export function dropCopy(key: string): void {
  removeCopy(key);
}

function removeCopy(key: string): void {
  cellCount -= sizes.get(key) ?? 0;
  sizes.delete(key);
  entries.delete(key);
}

/** Fresh enough to use without a Drive check */
export function isFresh(entry: CopyEntry<unknown>, now: number): boolean {
  return now - entry.checkedAt < FRESH_MS && now - entry.readAt < MAX_AGE_MS;
}

/** May be kept after Drive confirms the file has not changed */
export function canRevalidate(entry: CopyEntry<unknown>, now: number): boolean {
  return entry.version !== null && now - entry.readAt < MAX_AGE_MS;
}

/** Tests start each case with an empty copy */
export function clearServerCopy(): void {
  entries.clear();
  sizes.clear();
  cellCount = 0;
}
