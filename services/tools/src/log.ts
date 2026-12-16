import { redactValue } from "./redact";

type Level = "info" | "warn" | "error";

export function writeLog(level: Level, message: string, fields: Record<string, unknown> = {}): void {
  const entry = redactValue({ level, message, time: new Date().toISOString(), ...fields });
  console[level === "info" ? "log" : level](JSON.stringify(entry));
}
