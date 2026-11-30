import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { logger } from "./logger";

// An error we throw on purpose. Its message is safe to show to the client.
export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

// Body-parser (express.json) errors carry an HTTP status and a `type` string.
function isBodyParserError(err: unknown): err is { status: number; type: string } {
  return (
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    typeof err.status === "number" &&
    "type" in err &&
    typeof err.type === "string"
  );
}

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError(404, "NOT_FOUND", `Route ${req.method} ${req.path} not found`));
};

// Central error handler: every error ends here and leaves in one JSON shape: { error: { code, message, details? } }.
// Express 5 forwards errors thrown in async handlers here automatically.
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  if (err instanceof AppError) {
    // Expected error: no separate log line; pino-http already logs this request at "warn" (see app.ts).
    res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
    return;
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
    res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Invalid request", details } });
    return;
  }

  if (isBodyParserError(err)) {
    const code = err.type === "entity.too.large" ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST";
    res.status(err.status).json({ error: { code, message: "Request body could not be read" } });
    return;
  }

  // Anything else is a bug or an outage: log the full error, but send the client nothing internal.
  // `req.log` exists once pino-http has run; the plain logger covers errors raised before that.
  (req.log ?? logger).error({ err }, "Unhandled error");
  res.status(500).json({ error: { code: "INTERNAL", message: "Internal server error" } });
};
