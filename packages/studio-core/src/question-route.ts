import { normaliseHeader } from "./headers";
import type { MappingProfile } from "./mapping-profile";
import type { RawTab } from "./sheet-map";

// Words in so many headers that they say nothing about which column is meant ("Booking Status", "Event Date")
const GENERIC_WORDS = new Set([
  "status", "date", "dates", "name", "names", "client", "clients", "customer", "amount", "total", "number", "type", "details",
  "detail", "notes", "note", "remarks", "column", "with", "from", "this", "that", "your", "list",
]);
const MIN_WORD_LENGTH = 4;

/**
 * Distinctive words from the headers of columns no named tool reads: every column of an other tab, and the unmapped
 * columns of mapped tabs ("editing" and "photo" from "Photo Editing Status"). Taken from the owner's own sheet, never a
 * fixed list; a word also found in a mapped header is left out, since a named tool answers questions about it
 */
export function findGeneralWords(profile: MappingProfile, tabs: readonly RawTab[]): string[] {
  const mappedHeaders = new Map<string, Set<string>>();
  for (const sheet of profile.sheets) {
    const key = `${sheet.spreadsheetId}|${sheet.tab}`;
    const headers = mappedHeaders.get(key) ?? new Set<string>();
    for (const header of Object.values(sheet.columns)) headers.add(normaliseHeader(header));
    mappedHeaders.set(key, headers);
  }
  const mappedWords = new Set([...mappedHeaders.values()].flatMap((headers) => [...headers].flatMap(wordsOf)));
  const words = new Set<string>();
  for (const tab of tabs) {
    const mapped = mappedHeaders.get(`${tab.spreadsheetId}|${tab.tab}`) ?? new Set<string>();
    for (const header of tab.headers) {
      const normalised = normaliseHeader(header);
      if (mapped.has(normalised) || /^column [a-z]+$/.test(normalised)) continue;
      for (const word of wordsOf(normalised)) if (!mappedWords.has(word)) words.add(word);
    }
  }
  return [...words].sort();
}

function wordsOf(text: string): string[] {
  return text.split(" ").filter((word) => word.length >= MIN_WORD_LENGTH && !GENERIC_WORDS.has(word) && !/^\d+$/.test(word));
}

/** Whether a question names a column only the general tools read; the Mac's `JarvisRoute` matches the same way */
export function needsGeneralTools(question: string, generalWords: readonly string[]): boolean {
  const asked = normaliseHeader(question).split(" ");
  return generalWords.some((word) => asked.some((candidate) => isSameWord(candidate, word)));
}

function isSameWord(asked: string, word: string): boolean {
  return stemOf(asked) === stemOf(word);
}

/** "editing", "edited", "edits" and "edit" read as one word, as do "delivery" and "deliveries" */
export function stemOf(word: string): string {
  if (word.endsWith("ies") && word.length - 3 >= 3) return `${word.slice(0, -3)}y`;
  for (const ending of ["ing", "ed", "es", "s"]) {
    if (word.endsWith(ending) && word.length - ending.length >= 4) return word.slice(0, -ending.length);
  }
  return word;
}
