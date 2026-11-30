import express, { type ErrorRequestHandler } from "express";
import { healthRouter } from "./routes/health";

// The app is built separately from server.ts so tests can use it without opening a port.
export function createApp(): express.Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));

  app.use("/health", healthRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Express 5 sends errors from async handlers here automatically.
  const errorHandler: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
    console.error("Unhandled error:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(errorHandler);

  return app;
}
