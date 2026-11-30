import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import passport from "passport";
import { pinoHttp } from "pino-http";
import { env } from "./config/env";
import { errorHandler, notFoundHandler } from "./lib/errors";
import { logger } from "./lib/logger";
import { BULL_BOARD_PATH, bullBoardAuth, createBullBoardRouter } from "./modules/admin/bullBoard";
import { configureGoogleStrategy } from "./modules/auth/google";
import { requireAuth } from "./modules/auth/requireAuth";
import { authRouter, meRouter } from "./modules/auth/routes";
import { sessionMiddleware } from "./modules/auth/session";
import { emailsRouter } from "./modules/emails/routes";
import { searchRouter } from "./modules/search/routes";
import { slackApiRouter, slackAuthRouter } from "./modules/slack/routes";
import { healthRouter } from "./routes/health";

// The app is built separately from server.ts so tests can use it without opening a port.
export function createApp(): express.Express {
  const app = express();

  app.disable("x-powered-by");
  // In production the API sits behind a proxy/load balancer that terminates HTTPS. Trusting the first
  // proxy lets Express see the original https scheme, which secure cookies require.
  if (env.NODE_ENV === "production") app.set("trust proxy", 1);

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
      // Health checks and the Bull Board UI's own API (it polls every few seconds) would bury the useful lines.
      autoLogging: {
        ignore: (req) => req.url === "/health" || (req.url?.startsWith(`${BULL_BOARD_PATH}/api/`) ?? false),
      },
      // Log level follows the response: client mistakes are warnings, server failures are errors.
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return "error";
        if (res.statusCode >= 400) return "warn";
        return "info";
      },
    }),
  );

  // Only the React app's origin may call the API from a browser, and it may send its cookie
  // (credentials). Any other site's JavaScript gets no CORS headers, so the browser blocks the response.
  app.use(cors({ origin: env.FRONTEND_URL, credentials: true }));
  app.use(express.json({ limit: env.HTTP_BODY_LIMIT }));

  // No session on /health or /admin: health must work even if the session store (Redis) is down,
  // and Bull Board uses its own basic auth.
  app.use("/health", healthRouter);
  app.use(BULL_BOARD_PATH, bullBoardAuth, createBullBoardRouter());

  configureGoogleStrategy();
  app.use(["/auth", "/api"], sessionMiddleware, passport.initialize());

  app.use("/auth/slack", slackAuthRouter); // before /auth so its own paths are matched here
  app.use("/auth", authRouter);
  app.use("/api/me", meRouter);
  app.use("/api/slack", requireAuth, slackApiRouter);
  app.use("/api/emails/search", requireAuth, searchRouter);
  app.use("/api/emails", requireAuth, emailsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
