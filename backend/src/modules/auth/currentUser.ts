import type { Request, RequestHandler } from "express";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";

declare module "express-serve-static-core" {
  interface Request {
    userId?: string;
  }
}

// TEMPORARY until Google OAuth is added: in development every request acts as one local user,
// so the schedule API can be built and tested now. In production it always refuses.
// Google login will replace this middleware without changing the routes that use it.
const DEV_USER = { googleId: "dev-local-user", email: "dev@localhost", name: "Local Dev User" };

export const requireUser: RequestHandler = async (req, _res, next) => {
  if (env.NODE_ENV === "production") {
    throw new AppError(401, "UNAUTHENTICATED", "Login required");
  }
  const user = await prisma.user.upsert({
    where: { googleId: DEV_USER.googleId },
    update: {},
    create: DEV_USER,
    select: { id: true },
  });
  req.userId = user.id;
  next();
};

// For handlers behind requireUser: returns the user id, or 401 if the middleware was forgotten.
export function getUserId(req: Request): string {
  if (!req.userId) throw new AppError(401, "UNAUTHENTICATED", "Login required");
  return req.userId;
}
