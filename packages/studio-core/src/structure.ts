import { normaliseHeader } from "./headers";
import type { Cell } from "./sheet";

// Case and punctuation changes do not count as a structure change; renamed, added, removed or moved columns do
export async function hashHeaderRow(headers: readonly Cell[]): Promise<string> {
  const canonical = JSON.stringify(headers.map(normaliseHeader));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type StructureCheck = { status: "ok" } | { status: "needs_remap"; missingHeaders: string[] };

export async function checkStructure(
  tab: { structureHash: string; columns: Record<string, string> },
  headers: readonly Cell[],
): Promise<StructureCheck> {
  if ((await hashHeaderRow(headers)) === tab.structureHash) return { status: "ok" };
  const present = new Set(headers.map(normaliseHeader));
  const missingHeaders = Object.values(tab.columns).filter((header) => !present.has(normaliseHeader(header)));
  return { status: "needs_remap", missingHeaders };
}
