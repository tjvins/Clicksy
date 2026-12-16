export type ErrorBody = { error: { code: string; message: string; correlationId: string } };

export function buildErrorBody(code: string, message: string, correlationId: string): ErrorBody {
  return { error: { code, message, correlationId } };
}
