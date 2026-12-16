import { parsePhone } from "../phones";
import { nameKey } from "../rules/records";
import type { ClientRecord, StudioData } from "./data";

const MIN_PHONE_DIGITS = 6;

export type ClientMatch = ClientRecord & { source: "clients" | "bookings" };

export type ClientSearch =
  | { kind: "found"; client: ClientMatch }
  | { kind: "ambiguous"; query: string; matches: ClientMatch[] }
  | { kind: "not_found"; query: string };

/**
 * Finds a client by name or phone. Two clients with one name and different phones are both returned as an
 * ambiguity, never merged or guessed. An exact name match wins over partial matches
 */
export function searchClients(data: Pick<StudioData, "clients" | "bookings">, query: string): ClientSearch {
  const candidates = listClientCandidates(data);
  const digits = query.replace(/\D/g, "");
  const matches = digits.length >= MIN_PHONE_DIGITS ? matchByPhone(candidates, query, digits) : matchByName(candidates, query);
  if (matches.length === 0) return { kind: "not_found", query };
  if (matches.length === 1 && matches[0]) return { kind: "found", client: matches[0] };
  return { kind: "ambiguous", query, matches };
}

// Clients tab rows first; booking names with no Clients row are clients too, just without contact details
function listClientCandidates(data: Pick<StudioData, "clients" | "bookings">): ClientMatch[] {
  const seen = new Set<string>();
  const fromClients = data.clients.flatMap((client): ClientMatch[] => {
    const key = `${nameKey(client.name)}|${client.phone ?? ""}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...client, source: "clients" }];
  });
  const knownNames = new Set(fromClients.map((client) => nameKey(client.name)));
  const fromBookings = data.bookings.flatMap((booking): ClientMatch[] => {
    const key = nameKey(booking.clientName);
    if (knownNames.has(key)) return [];
    knownNames.add(key);
    return [{ name: booking.clientName, phone: null, email: null, externalRef: null, source: "bookings" }];
  });
  return [...fromClients, ...fromBookings];
}

function matchByPhone(candidates: readonly ClientMatch[], query: string, digits: string): ClientMatch[] {
  const full = parsePhone(query);
  if (full.ok) return candidates.filter((client) => client.phone === full.value);
  return candidates.filter((client) => client.phone?.replace(/\D/g, "").endsWith(digits));
}

function matchByName(candidates: readonly ClientMatch[], query: string): ClientMatch[] {
  const key = nameKey(query);
  if (key === "") return [];
  const exact = candidates.filter((client) => nameKey(client.name) === key);
  if (exact.length > 0) return exact;
  return candidates.filter((client) => ` ${nameKey(client.name)} `.includes(` ${key}`));
}
