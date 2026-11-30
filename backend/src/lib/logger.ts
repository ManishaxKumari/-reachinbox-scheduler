import pino from "pino";
import { env } from "../config/env";

// Structured JSON logs. Later phases add fields like emailId, jobId and senderId with logger.child({...}).
export const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: "reachinbox-scheduler" },
  // Safety net: these fields are replaced with "[Redacted]" even if someone logs a whole request or object.
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      'res.headers["set-cookie"]',
      "*.password",
      "*.pass",
      "*.token",
      "*.accessToken",
      "*.secret",
    ],
    censor: "[Redacted]",
  },
  // Readable colored output in development; raw JSON elsewhere (better for log tools, and faster).
  ...(env.NODE_ENV === "development"
    ? { transport: { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:HH:MM:ss" } } }
    : {}),
});
