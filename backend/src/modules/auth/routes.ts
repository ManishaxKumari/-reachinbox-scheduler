import { Router } from "express";
import passport from "passport";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import { prisma } from "../../lib/prisma";
import { getUserId, requireAuth } from "./requireAuth";
import { endSession, SESSION_COOKIE_NAME, sessionCookieOptions, startAuthenticatedSession } from "./session";

const LOGIN_FAILED_URL = `${env.FRONTEND_URL}/login?error=google`;

// ── /auth ─────────────────────────────────────────────────────────────────────────────────────
export const authRouter = Router();

// 1. The "Sign in with Google" button links here. Passport redirects to Google's consent screen.
authRouter.get(
  "/google",
  passport.authenticate("google", {
    scope: ["profile", "email"],
    session: false, // we manage our own session (below) instead of Passport's serialize/deserialize
    prompt: "select_account", // let the user pick an account instead of silently reusing the last one
  }),
);

// 2. Google redirects back here with ?code=...&state=... Passport checks the state, exchanges the code,
//    and calls our verify function (google.ts). On any failure the user goes back to the login page.
authRouter.get(
  "/google/callback",
  passport.authenticate("google", { session: false, failureRedirect: LOGIN_FAILED_URL }),
  async (req, res) => {
    if (!req.user) {
      res.redirect(LOGIN_FAILED_URL);
      return;
    }
    await startAuthenticatedSession(req, req.user.id);
    res.redirect(`${env.FRONTEND_URL}/dashboard`);
  },
);

// POST (not GET), so a link or image on another site cannot log you out.
authRouter.post("/logout", async (req, res) => {
  await endSession(req); // deletes the session from Redis
  const { maxAge: _maxAge, ...clearOptions } = sessionCookieOptions; // clearCookie must match path/flags
  res.clearCookie(SESSION_COOKIE_NAME, clearOptions);
  res.status(204).end();
});

// ── /api/me ───────────────────────────────────────────────────────────────────────────────────
export const meRouter = Router();

export interface MeResponse {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
}

meRouter.get("/", requireAuth, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: getUserId(req) },
    select: { id: true, name: true, email: true, avatarUrl: true },
  });
  if (!user) {
    // The session points at a user that no longer exists: end it.
    await endSession(req);
    throw new AppError(401, "UNAUTHENTICATED", "Login required");
  }
  const body: MeResponse = user;
  res.json(body);
});
