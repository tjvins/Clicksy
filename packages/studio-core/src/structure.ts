import { normaliseHeader } from "./headers";
import type { Cell } from "./sheet";

// Case and punctuation changes do not count as a structure change; renamed, added, removed or moved columns do
export async function hashHeaderRow(headers: readonly Cell[]): Promise<string> {
  const canonical = JSON.stringify(headers.map(normaliseHeader));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type StructureCheck = { status: "ok" } | { status: "needs_remap"; missingHeaders: string[]; duplicateHeaders: string[] };

export async function checkStructure(
  tab: { structureHash: string; columns: Record<string, string> },
  headers: readonly Cell[],
): Promise<StructureCheck> {
  const present = headers.map(normaliseHeader);
  const mapped = Object.values(tab.columns);
  const missingHeaders = mapped.filter((header) => !present.includes(normaliseHeader(header)));
  // A mapped header that appears twice cannot say which column holds the data, even if the hash matches
  const duplicateHeaders = mapped.filter((header) => present.filter((name) => name === normaliseHeader(header)).length > 1);
  const isUnchanged = (await hashHeaderRow(headers)) === tab.structureHash;
  if (isUnchanged && duplicateHeaders.length === 0) return { status: "ok" };
  return { status: "needs_remap", missingHeaders, duplicateHeaders };
}
