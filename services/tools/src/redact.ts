const REDACTED = "[redacted]";

// Field names that may carry secrets or studio data (names, phones, amounts) per ARCHITECTURE section 6
const SENSITIVE_KEY = /token|secret|key|authorization|cookie|password|dsn|email|phone|name|amount|client/i;

const SENSITIVE_TEXT: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/g,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, // JWT, including Google ID tokens
  /ya29\.[A-Za-z0-9._-]+/g, // Google access token
  /1\/\/[A-Za-z0-9._-]{20,}/g, // Google refresh token
  /AIza[A-Za-z0-9_-]{30,}/g, // Google API key (Gemini)
];

export function redactText(text: string): string {
  return SENSITIVE_TEXT.reduce((result, pattern) => result.replace(pattern, REDACTED), text);
}

export function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, SENSITIVE_KEY.test(key) ? REDACTED : redactValue(inner)]),
  );
}
