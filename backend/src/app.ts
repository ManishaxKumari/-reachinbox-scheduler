import { randomUUID } from "node:crypto";
import express from "express";
import { pinoHttp } from "pino-http";
import { env } from "./config/env";
import { errorHandler, notFoundHandler } from "./lib/errors";
import { logger } from "./lib/logger";
import { emailsRouter } from "./modules/emails/routes";
import { healthRouter } from "./routes/health";

// The app is built separately from server.ts so tests can use it without opening a port.
export function createApp(): express.Express {
  const app = express();

  app.disable("x-powered-by");

  // One log line per request, tagged with a request id (reused from the X-Request-Id header if sent).
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const incoming = req.headers["x-request-id"];
        const id = typeof incoming === "string" && incoming.length > 0 ? incoming : randomUUID();
        res.setHeader("X-Request-Id", id);
        return id;
      },
      // Health checks are polled constantly; logging them would bury the useful lines.
      autoLogging: { ignore: (req) => req.url === "/health" },
      // Log level follows the response: client mistakes are warnings, server failures are errors.
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return "error";
        if (res.statusCode >= 400) return "warn";
        return "info";
      },
    }),
  );

  app.use(express.json({ limit: env.HTTP_BODY_LIMIT }));

  app.use("/health", healthRouter);
  app.use("/api/emails", emailsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
