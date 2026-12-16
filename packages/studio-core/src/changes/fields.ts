import { z } from "zod";
import { parseStudioDate, parseTimeOfDay } from "../dates";
import { getFieldSpecs, type EntityName, type FieldType } from "../entities";
import { parseAmountToPaise } from "../money";
import { parsePhone } from "../phones";
import type { ParseResult } from "../sheet";
import { parseStatus } from "../statuses";

const MAX_TEXT_LENGTH = 500;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The owner's words for one record, as the AI passes them: names to text or numbers */
export type ChangeFields = Readonly<Record<string, string | number>>;
/** Money in paise, dates `YYYY-MM-DD`, times `HH:MM`, phones E.164, statuses canonical meanings */
export type CheckedFields = Record<string, string | number>;

// A payment or instalment of nothing is a mistake; a balance or advance of zero is a real state (paid in full, none yet)
const POSITIVE_AMOUNTS: Partial<Record<EntityName, string>> = { Payment: "amount", PaymentMilestone: "amount" };

function parseInput(value: string | number, type: FieldType, mustBePositive: boolean, ownerWords?: Readonly<Record<string, string>>): ParseResult<string | number> {
  if (typeof type === "object") return parseStatus(String(value), type.status, ownerWords);
  switch (type) {
    case "money": {
      const amount = parseAmountToPaise(value);
      if (amount.ok && amount.value < 0) return { ok: false, reason: `${value} cannot be below zero` };
      if (amount.ok && mustBePositive && amount.value === 0) return { ok: false, reason: `${value} must be more than zero` };
      return amount;
    }
    case "date":
      // The AI passes ISO dates; a written "16 Dec 2026" is read too
      return parseStudioDate(value, "YYYY-MM-DD");
    case "time":
      return parseTimeOfDay(value);
    case "phone":
      return parsePhone(value);
    case "email": {
      const text = String(value).trim().toLowerCase();
      return text.length <= 254 && EMAIL.test(text) ? { ok: true, value: text } : { ok: false, reason: `'${text}' is not an email address` };
    }
    case "text": {
      const text = String(value).trim();
      if (text === "") return { ok: false, reason: "is empty" };
      return text.length <= MAX_TEXT_LENGTH ? { ok: true, value: text } : { ok: false, reason: `is longer than ${MAX_TEXT_LENGTH} characters` };
    }
  }
}

/**
 * The Zod schema for one entity's change fields. On create every required field must be given; on update any subset.
 * Unknown field names are refused by `.strict()`. `ownerWords` lets a status be given in the studio's own word
 */
export function changeFieldsSchema(entity: EntityName, mode: "create" | "update", ownerWords: Readonly<Record<string, Readonly<Record<string, string>>>> = {}) {
  const shape = Object.fromEntries(
    Object.entries(getFieldSpecs(entity)).map(([field, spec]) => {
      const checked = z.union([z.string(), z.number()]).transform((value, ctx) => {
        const outcome = parseInput(value, spec.type, POSITIVE_AMOUNTS[entity] === field, ownerWords[field]);
        if (outcome.ok) return outcome.value;
        ctx.addIssue({ code: "custom", message: outcome.reason });
        return z.NEVER;
      });
      return [field, mode === "create" && spec.required ? checked : checked.optional()];
    }),
  );
  return z.object(shape).strict();
}

export type FieldCheck =
  | { kind: "ok"; fields: CheckedFields }
  | { kind: "unknown_field"; field: string; allowed: string[] }
  | { kind: "missing_fields"; fields: string[] }
  | { kind: "invalid_value"; field: string; reason: string };

export function checkFields(entity: EntityName, mode: "create" | "update", fields: ChangeFields, ownerWords?: Readonly<Record<string, Readonly<Record<string, string>>>>): FieldCheck {
  const allowed = Object.keys(getFieldSpecs(entity));
  const unknown = Object.keys(fields).find((field) => !allowed.includes(field));
  if (unknown !== undefined) return { kind: "unknown_field", field: unknown, allowed };
  const missing = mode === "create" ? Object.entries(getFieldSpecs(entity)).filter(([field, spec]) => spec.required && !Object.hasOwn(fields, field)).map(([field]) => field) : [];
  if (missing.length > 0) return { kind: "missing_fields", fields: missing };
  const result = changeFieldsSchema(entity, mode, ownerWords).safeParse(fields);
  if (result.success) return { kind: "ok", fields: Object.fromEntries(Object.entries(result.data).filter(([, value]) => value !== undefined)) as CheckedFields };
  const [issue] = result.error.issues;
  return { kind: "invalid_value", field: String(issue?.path[0] ?? ""), reason: issue?.message ?? "is not valid" };
}
