import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

// Compares two secrets in constant time. Hashing first gives both sides the same length
// (timingSafeEqual requires that) without revealing the real length through timing.
function safeEqual(a: string, b: string): boolean {
  const hashA = createHash("sha256").update(a).digest();
  const hashB = createHash("sha256").update(b).digest();
  return timingSafeEqual(hashA, hashB);
}

// Parses "Authorization: Basic base64(user:password)". Returns null if missing or malformed.
export function parseBasicAuth(header: string | undefined): { user: string; pass: string } | null {
  if (!header?.startsWith("Basic ")) return null;
  const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
  const separator = decoded.indexOf(":"); // the password itself may contain ":"
  if (separator < 0) return null;
  return { user: decoded.slice(0, separator), pass: decoded.slice(separator + 1) };
}

// HTTP Basic auth for admin pages. Only safe over HTTPS in production: the browser sends the
// password (base64, not encrypted) with every request.
export function basicAuth(expected: { user: string; pass: string }, realm: string): RequestHandler {
  return (req, res, next) => {
    const given = parseBasicAuth(req.headers.authorization);
    // Check both fields every time (no early exit), so timing doesn't reveal which one was wrong.
    const userOk = safeEqual(given?.user ?? "", expected.user);
    const passOk = safeEqual(given?.pass ?? "", expected.pass);
    if (given && userOk && passOk) {
      next();
      return;
    }
    // This header makes the browser show its login prompt.
    res.setHeader("WWW-Authenticate", `Basic realm="${realm}", charset="UTF-8"`);
    res.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Admin login required" } });
  };
}
