import type { ContentfulStatusCode } from "hono/utils/http-status";

export type ErrorBody = { error: { code: string; message: string; correlationId: string } };

export function buildErrorBody(code: string, message: string, correlationId: string): ErrorBody {
  return { error: { code, message, correlationId } };
}

/** An expected failure the owner can act on. The message is shown to them, so it never holds sheet data or tokens */
export class AppError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
