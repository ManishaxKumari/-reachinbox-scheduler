import type { Request, RequestHandler } from "express";
import { AppError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";

declare module "express-serve-static-core" {
  interface Request {
    userId?: string;
  }
}

// Protects every /api route: only requests with a logged-in session get through.
// The session (and its userId) lives in Redis; the browser only holds a signed, httpOnly cookie.
// The user must also still exist: a session can outlive its user (account deleted), and letting it
// through would end in a database foreign-key error (500) instead of a clean 401.
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const userId = req.session?.userId;
  if (!userId) throw new AppError(401, "UNAUTHENTICATED", "Login required");

  const exists = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } }); // primary-key lookup
  if (!exists) {
    await new Promise<void>((resolve) => req.session.destroy(() => resolve())); // drop the orphaned session
    throw new AppError(401, "UNAUTHENTICATED", "Login required");
  }

  req.userId = userId;
  next();
};

// For handlers behind requireAuth: returns the user id, or 401 if the middleware was forgotten.
export function getUserId(req: Request): string {
  if (!req.userId) throw new AppError(401, "UNAUTHENTICATED", "Login required");
  return req.userId;
}
