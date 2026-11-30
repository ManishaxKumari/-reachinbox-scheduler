import type { NextFunction, Request, Response } from "express";
import { describe, expect, it } from "vitest";
import { AppError } from "../src/lib/errors";
import { profileToUser } from "../src/modules/auth/google";
import { requireAuth } from "../src/modules/auth/requireAuth";

describe("profileToUser", () => {
  it("maps Google's profile to our user columns", () => {
    expect(
      profileToUser({
        id: "1234567890",
        displayName: "Ada Lovelace",
        emails: [{ value: "ada@example.com", verified: true }],
        photos: [{ value: "https://lh3.googleusercontent.com/a/photo" }],
      }),
    ).toEqual({
      googleId: "1234567890",
      email: "ada@example.com",
      name: "Ada Lovelace",
      avatarUrl: "https://lh3.googleusercontent.com/a/photo",
    });
  });

  it("falls back to the email as name and null avatar", () => {
    expect(profileToUser({ id: "1", displayName: "", emails: [{ value: "x@example.com", verified: true }] })).toEqual({
      googleId: "1",
      email: "x@example.com",
      name: "x@example.com",
      avatarUrl: null,
    });
  });

  it("refuses a profile without an email", () => {
    expect(profileToUser({ id: "1", displayName: "No Email", emails: [] })).toBeNull();
  });
});

describe("requireAuth", () => {
  // Only req.session is read, so a minimal object is enough here.
  const run = (session: { userId?: string } | undefined) => {
    const req = { session } as unknown as Request;
    let nextCalls = 0;
    const next: NextFunction = () => {
      nextCalls++;
    };
    let error: unknown;
    try {
      requireAuth(req, {} as Response, next);
    } catch (err) {
      error = err;
    }
    return { req, nextCalls, error };
  };

  it("lets a logged-in request through and exposes the user id", () => {
    const { req, nextCalls, error } = run({ userId: "u1" });
    expect(error).toBeUndefined();
    expect(nextCalls).toBe(1);
    expect(req.userId).toBe("u1");
  });

  it.each([
    ["no session", undefined],
    ["a session without a user (e.g. only OAuth state)", {}],
  ])("rejects %s with 401", (_label, session) => {
    const { nextCalls, error } = run(session);
    expect(nextCalls).toBe(0);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(401);
  });
});
