import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { basicAuth, parseBasicAuth } from "../src/lib/basicAuth";

const header = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;

describe("parseBasicAuth", () => {
  it("decodes user and password, allowing ':' inside the password", () => {
    expect(parseBasicAuth(header("admin", "pa:ss:word"))).toEqual({ user: "admin", pass: "pa:ss:word" });
  });

  it("returns null for a missing or malformed header", () => {
    expect(parseBasicAuth(undefined)).toBeNull();
    expect(parseBasicAuth("Bearer abc")).toBeNull();
    expect(parseBasicAuth(`Basic ${Buffer.from("no-colon").toString("base64")}`)).toBeNull();
  });
});

describe("basicAuth middleware", () => {
  let baseUrl = "";
  let server: ReturnType<express.Express["listen"]>;

  beforeAll(() => {
    const app = express();
    app.use("/admin", basicAuth({ user: "admin", pass: "correct-horse-battery" }, "Test"), (_req, res) => {
      res.send("secret page");
    });
    server = app.listen(0);
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const get = (authorization?: string) =>
    fetch(`${baseUrl}/admin`, { headers: authorization ? { authorization } : {} });

  it("asks the browser to log in when no credentials are sent", async () => {
    const response = await get();
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('Basic realm="Test", charset="UTF-8"');
  });

  it.each([
    ["wrong password", header("admin", "wrong")],
    ["wrong user", header("root", "correct-horse-battery")],
    ["empty password", header("admin", "")],
  ])("rejects a %s", async (_label, authorization) => {
    expect((await get(authorization)).status).toBe(401);
  });

  it("lets the right credentials through", async () => {
    const response = await get(header("admin", "correct-horse-battery"));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("secret page");
  });
});
