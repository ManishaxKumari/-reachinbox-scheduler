import type { Request, RequestHandler } from "express";
import { AppError } from "../../lib/errors";

declare module "express-serve-static-core" {
  interface Request {
    userId?: string;
  }
}

// Protects every /api route: only requests with a logged-in session get through.
// The session (and its userId) lives in Redis; the browser only holds a signed, httpOnly cookie.
export const requireAuth: RequestHandler = (req, _res, next) => {
  const userId = req.session?.userId;
  if (!userId) throw new AppError(401, "UNAUTHENTICATED", "Login required");
  req.userId = userId;
  next();
};

// For handlers behind requireAuth: returns the user id, or 401 if the middleware was forgotten.
export function getUserId(req: Request): string {
  if (!req.userId) throw new AppError(401, "UNAUTHENTICATED", "Login required");
  return req.userId;
}
