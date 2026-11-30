import { describe, expect, it } from "vitest";
import { decrypt, encrypt } from "../src/lib/crypto";

describe("AES-256-GCM encrypt/decrypt", () => {
  it("round-trips a value", () => {
    expect(decrypt(encrypt("smtp-password-123"))).toBe("smtp-password-123");
  });

  it("never stores the plain text, and gives a different result each time (random IV)", () => {
    const a = encrypt("same input");
    const b = encrypt("same input");
    expect(a).not.toContain("same input");
    expect(a).not.toBe(b);
  });

  it("throws if the stored value was tampered with", () => {
    const [version, iv, tag, data] = encrypt("secret").split(":");
    const flipped = Buffer.from(data ?? "", "base64");
    flipped[0] = (flipped[0] ?? 0) ^ 0xff; // change one byte of the ciphertext
    expect(() => decrypt([version, iv, tag, flipped.toString("base64")].join(":"))).toThrow();
  });

  it("throws on an unknown format", () => {
    expect(() => decrypt("not-encrypted")).toThrow("unknown format");
  });
});
