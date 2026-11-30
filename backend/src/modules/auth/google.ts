import passport from "passport";
import { type Profile, Strategy as GoogleStrategy, type VerifyCallback } from "passport-google-oauth20";
import { env } from "../../config/env";
import { logger } from "../../lib/logger";
import { prisma } from "../../lib/prisma";

// Passport types req.user as Express.User; this says what ours contains.
declare global {
  namespace Express {
    // What our Google verify step hands to the callback route as req.user.
    interface User {
      id: string;
    }
  }
}

export interface GoogleUserFields {
  googleId: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

// Pure mapping from Google's profile to our user columns (easy to unit test).
export function profileToUser(profile: Pick<Profile, "id" | "displayName" | "emails" | "photos">): GoogleUserFields | null {
  const email = profile.emails?.[0]?.value;
  if (!email) return null; // we asked for the "email" scope; without it we cannot show who is logged in
  return {
    googleId: profile.id, // Google's stable account id ("sub"): email and name can change, this cannot
    email,
    name: profile.displayName || email,
    avatarUrl: profile.photos?.[0]?.value ?? null,
  };
}

// Create the user on first login; refresh name/email/avatar on every later login.
export async function upsertGoogleUser(fields: GoogleUserFields): Promise<{ id: string }> {
  return prisma.user.upsert({
    where: { googleId: fields.googleId },
    update: { email: fields.email, name: fields.name, avatarUrl: fields.avatarUrl },
    create: fields,
    select: { id: true },
  });
}

// Registers the Google strategy once. Passport does the OAuth 2.0 work: redirect to Google,
// check the `state` value (CSRF protection), exchange the code for tokens, fetch the profile.
// We do not keep Google's access/refresh tokens: login is all we need them for.
export function configureGoogleStrategy(): void {
  passport.use(
    new GoogleStrategy(
      {
        clientID: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        callbackURL: env.GOOGLE_CALLBACK_URL,
        // Random `state` stored in the session before redirecting to Google and checked on return,
        // so an attacker cannot complete a login flow they started in your browser.
        state: true,
      },
      (_accessToken: string, _refreshToken: string, profile: Profile, done: VerifyCallback) => {
        const fields = profileToUser(profile);
        if (!fields) {
          done(null, false); // -> failureRedirect
          return;
        }
        upsertGoogleUser(fields).then(
          (user) => done(null, user),
          (err: unknown) => {
            logger.error({ err }, "Could not save Google user");
            done(err instanceof Error ? err : new Error("Could not save Google user"));
          },
        );
      },
    ),
  );
}
