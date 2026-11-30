import { describe, expect, it } from "vitest";
import { profileToUser } from "../src/modules/auth/google";
import { callbackUserProblem } from "../src/modules/slack/oauthState";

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

// requireAuth now also checks the database, so it is tested over HTTP in tests/integration/auth.int.test.ts.

describe("Slack callback: who may finish a connect (callbackUserProblem)", () => {
  it("accepts the user who started it, with or without a session in development", () => {
    expect(callbackUserProblem("development", "u1", "u1")).toBeNull();
    expect(callbackUserProblem("development", undefined, "u1")).toBeNull(); // ngrok domain: no localhost cookie
  });

  it("rejects a session that belongs to someone else", () => {
    expect(callbackUserProblem("development", "attacker", "u1")).toMatch(/different user/);
    expect(callbackUserProblem("production", "attacker", "u1")).toMatch(/different user/);
  });

  it("requires the session in production (blocks login CSRF)", () => {
    expect(callbackUserProblem("production", undefined, "u1")).toMatch(/required in production/);
    expect(callbackUserProblem("production", "u1", "u1")).toBeNull();
  });
});
