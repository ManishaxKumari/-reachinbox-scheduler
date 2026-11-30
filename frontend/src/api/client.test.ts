import { afterEach, describe, expect, it, vi } from "vitest";
import { API_URL, ApiError, request, requestNoContent } from "./client";
import { meSchema } from "./types";

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function mockFetch(response: Response | Error) {
  const fn = vi.fn<typeof fetch>(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("request()", () => {
  it("sends the session cookie, builds the query string, and returns the validated body", async () => {
    const me = { id: "u1", name: "Ada", email: "ada@example.com", avatarUrl: null };
    const fetchMock = mockFetch(jsonResponse(200, me));

    await expect(request("/api/me", meSchema, { query: { page: 2, q: "lead", empty: "", missing: undefined } })).resolves.toEqual(me);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`${API_URL}/api/me?page=2&q=lead`); // empty and undefined values are left out
    expect(init?.credentials).toBe("include");
    expect(init?.method).toBe("GET");
  });

  it("sends JSON bodies with the right content type", async () => {
    const fetchMock = mockFetch(jsonResponse(200, { id: "u1", name: "A", email: "a@x", avatarUrl: null }));
    await request("/x", meSchema, { method: "POST", body: { a: 1 }, headers: { "Idempotency-Key": "k1" } });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.body).toBe('{"a":1}');
    expect(init?.headers).toMatchObject({ "content-type": "application/json", "Idempotency-Key": "k1" });
  });

  it("turns the backend error body into an ApiError with code, message and field details", async () => {
    mockFetch(
      jsonResponse(400, {
        error: { code: "VALIDATION_ERROR", message: "Invalid request", details: [{ path: "recipients.1", message: "Invalid email address" }] },
      }),
    );
    const error = await request("/api/emails/schedule", meSchema).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Invalid request",
      details: [{ path: "recipients.1", message: "Invalid email address" }],
    });
  });

  it("marks 401 as unauthorized", async () => {
    mockFetch(jsonResponse(401, { error: { code: "UNAUTHENTICATED", message: "Login required" } }));
    const error = await request("/api/me", meSchema).catch((e: unknown) => e);
    expect(error instanceof ApiError && error.isUnauthorized).toBe(true);
  });

  it("handles errors without our error body (e.g. a proxy's 502 page)", async () => {
    mockFetch(new Response("<html>Bad gateway</html>", { status: 502 }));
    await expect(request("/api/me", meSchema)).rejects.toMatchObject({ status: 502, code: "HTTP_ERROR" });
  });

  it("reports a network failure as status 0", async () => {
    mockFetch(new TypeError("Failed to fetch"));
    await expect(request("/api/me", meSchema)).rejects.toMatchObject({ status: 0, code: "NETWORK_ERROR" });
  });

  it("rejects a response that doesn't match the schema instead of passing bad data on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockFetch(jsonResponse(200, { id: 42 }));
    await expect(request("/api/me", meSchema)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});

describe("requestNoContent()", () => {
  it("resolves on 204", async () => {
    mockFetch(new Response(null, { status: 204 }));
    await expect(requestNoContent("/auth/logout", { method: "POST" })).resolves.toBeUndefined();
  });
});
