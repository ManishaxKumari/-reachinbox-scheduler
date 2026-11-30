import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import passport from "passport";
import { pinoHttp } from "pino-http";
import { env } from "./config/env";
import { errorHandler, notFoundHandler } from "./lib/errors";
import { createLimiter } from "./lib/httpRateLimit";
import { redis } from "./lib/redis";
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
  if (env.NODE_ENV === "production") app.set("trust proxy", env.TRUST_PROXY_HOPS);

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

  // Security headers (no sniffing, no framing, strict referrer, HSTS in production...). Skipped for
  // Bull Board, whose UI relies on inline scripts that helmet's Content-Security-Policy would block.
  // HSTS ("always use HTTPS") only makes sense where HTTPS exists, i.e. production.
  const securityHeaders = helmet({ strictTransportSecurity: env.NODE_ENV === "production" });
  app.use((req, res, next) => (req.path.startsWith(BULL_BOARD_PATH) ? next() : securityHeaders(req, res, next)));

  // Only the React app's origin may call the API from a browser, and it may send its cookie
  // (credentials). Any other site's JavaScript gets no CORS headers, so the browser blocks the response.
  app.use(cors({ origin: env.FRONTEND_URL, credentials: true }));
  app.use(express.json({ limit: env.HTTP_BODY_LIMIT }));

  // No session on /health or /admin: health must work even if the session store (Redis) is down,
  // and Bull Board uses its own basic auth.
  app.use("/health", healthRouter);
  // Wrong Bull Board passwords are limited per IP (successful requests don't count, so the UI's polling is fine).
  const adminLoginLimiter = createLimiter({ name: "admin-login", perMinute: env.ADMIN_LOGIN_FAILURES_PER_MIN, countOnlyFailures: true, redis });
  app.use(BULL_BOARD_PATH, adminLoginLimiter, bullBoardAuth, createBullBoardRouter());

  configureGoogleStrategy();
  app.use(["/auth", "/api"], sessionMiddleware, passport.initialize());

  app.use("/auth", createLimiter({ name: "auth", perMinute: env.AUTH_RATE_LIMIT_PER_MIN, redis }));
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
