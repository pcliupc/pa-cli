import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerQuotaCommands } from "../../src/commands/quota/index.js";
import { registerUserCommands } from "../../src/commands/user/index.js";

vi.mock("../../src/lib/config.js", () => ({
  loadConfig: () => ({ serverUrl: "https://pa.example", apiKey: "pa_test" }),
}));

const snapshot = {
  id: "quota-1",
  userId: "user-1",
  email: "trial@example.com",
  mode: "once",
  status: "ready",
  startsAt: null,
  endsAt: null,
  nextRefreshAt: null,
  limits: { tokens: "9223372036854775807", agents: 3, sessions: null },
  used: { tokens: "0", agents: 0, sessions: 0 },
  remaining: { tokens: "9223372036854775807", agents: 3, sessions: null },
  history: [],
};

async function run(argv: string[]) {
  const program = new Command()
    .exitOverride()
    .option("--output <format>", "output format", "table")
    .option("--server <url>", "server override");
  registerQuotaCommands(program);
  registerUserCommands(program);
  await program.parseAsync(argv, { from: "user" });
}

describe("quota and user commands", () => {
  let fetchMock: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;
  let logMock: ReturnType<typeof vi.spyOn<typeof console, "log">>;
  let errorMock: ReturnType<typeof vi.spyOn<typeof console, "error">>;
  let previousExitCode: typeof process.exitCode;

  beforeEach(() => {
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    fetchMock = vi.spyOn(globalThis, "fetch");
    logMock = vi.spyOn(console, "log").mockImplementation(() => {});
    errorMock = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.exitCode = previousExitCode;
    vi.restoreAllMocks();
  });

  it("gets the caller's snapshot with the configured key and unmodified JSON", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(snapshot));

    await run(["--server", "https://custom.example/", "quota", "get", "--output", "json"]);

    expect(fetchMock).toHaveBeenCalledWith("https://custom.example/api/me/quota", {
      method: "GET",
      headers: { Authorization: "Bearer pa_test" },
    });
    expect(JSON.parse(logMock.mock.calls[0][0])).toEqual(snapshot);
    expect(errorMock).not.toHaveBeenCalled();
  });

  it.each([
    ["--user", "user/1", "userId=user%2F1"],
    ["--email", " Trial+LMS@Example.com ", "email=trial%2Blms%40example.com"],
  ])("gets an admin snapshot selected by %s", async (flag, value, query) => {
    fetchMock.mockResolvedValueOnce(Response.json(snapshot));

    await run(["quota", "get", flag, value]);

    expect(fetchMock.mock.calls[0][0]).toBe(`https://pa.example/api/admin/quotas?${query}`);
    expect(logMock.mock.calls.flat().join("\n")).toContain("9223372036854775807");
  });

  it("lists one page with status and cursor, preserving the continuation token", async () => {
    const result = { items: [{ ...snapshot, userId: null, status: "pending" }], nextCursor: "next" };
    fetchMock.mockResolvedValueOnce(Response.json(result));

    await run(["--output", "json", "quota", "list", "--status", "pending", "--cursor", "a+b"]);

    expect(fetchMock.mock.calls[0][0]).toBe("https://pa.example/api/admin/quotas?status=pending&cursor=a%2Bb");
    expect(JSON.parse(logMock.mock.calls[0][0])).toEqual(result);
  });

  it("sets by email, preserving large tokens and encoding unlimited as null", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(snapshot));

    await run([
      "--output", "json", "quota", "set", "--email", " Trial@Example.com ",
      "--mode", "once", "--tokens", "9223372036854775807", "--agents", "3",
      "--sessions", "unlimited", "--request-id", "trial-1",
    ]);

    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("https://pa.example/api/admin/quotas");
    expect(request?.method).toBe("PUT");
    expect(JSON.parse(String(request?.body))).toEqual({
      email: "trial@example.com",
      mode: "once",
      tokens: "9223372036854775807",
      agents: 3,
      sessions: null,
      requestId: "trial-1",
    });
    expect(JSON.parse(logMock.mock.calls[0][0])).toEqual(snapshot);
  });

  it("sends only specified quota fields, generating a request ID when omitted", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(snapshot));

    await run(["quota", "set", "--user", "user-1", "--sessions", "2"]);

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      userId: "user-1",
      sessions: 2,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it("resets a bound user, surfacing the audit event", async () => {
    const result = { ...snapshot, auditEventId: "audit-1" };
    fetchMock.mockResolvedValueOnce(Response.json(result));

    await run(["--output", "json", "quota", "reset", "--user", "user-1", "--request-id", "reset-1"]);

    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("https://pa.example/api/admin/quotas/reset");
    expect(request?.method).toBe("POST");
    expect(JSON.parse(String(request?.body))).toEqual({ userId: "user-1", requestId: "reset-1" });
    expect(JSON.parse(logMock.mock.calls[0][0])).toEqual(result);
  });

  it("cancels a preset noninteractively by email", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...snapshot, userId: null, status: "cancelled" }));

    await run(["--output", "json", "quota", "cancel-preset", "--email", "trial@example.com", "--request-id", "cancel-1"]);

    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("https://pa.example/api/admin/quotas");
    expect(request?.method).toBe("DELETE");
    expect(JSON.parse(String(request?.body))).toEqual({ email: "trial@example.com", requestId: "cancel-1" });
    expect(JSON.parse(logMock.mock.calls[0][0])).toMatchObject({ status: "cancelled" });
  });

  it("creates a user and applies quota atomically through a single POST", async () => {
    const result = { id: "user-1", email: "trial@example.com", status: "ACTIVE", quota: snapshot };
    fetchMock.mockResolvedValueOnce(Response.json(result, { status: 201 }));

    await run([
      "user", "create", "--email", " Trial@Example.com ", "--name", "Trial User", "--role", "AUDITOR",
      "--quota-mode", "once", "--tokens", "1000000", "--sessions", "10", "--request-id", "create-1",
      "--output", "json",
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("https://pa.example/api/users");
    expect(request?.method).toBe("POST");
    expect(JSON.parse(String(request?.body))).toEqual({
      email: "trial@example.com",
      name: "Trial User",
      role: "AUDITOR",
      requestId: "create-1",
      quota: { mode: "once", tokens: "1000000", sessions: 10 },
    });
    expect(JSON.parse(logMock.mock.calls[0][0])).toEqual(result);
  });

  it("creates a user with quota omitted, so a pending preset can be inherited", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ id: "user-1", email: "trial@example.com", status: "ACTIVE" }));

    await run(["user", "create", "--email", "trial@example.com", "--request-id", "create-1"]);

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      email: "trial@example.com",
      requestId: "create-1",
    });
  });

  it.each([
    [["quota", "get", "--user", "x", "--email", "trial@example.com"], /mutually exclusive/],
    [["quota", "get", "--email", "bad email"], /valid email/],
    [["quota", "set", "--user", "x"], /at least one/],
    [["quota", "set", "--user", "x", "--mode", "monthly"], /once or auto/],
    [["quota", "set", "--user", "x", "--tokens", "0"], /positive integer/],
    [["quota", "set", "--user", "x", "--tokens", "9223372036854775808"], /9223372036854775807/],
    [["quota", "set", "--user", "x", "--sessions", "2147483648"], /2147483647/],
    [["quota", "set", "--user", "x", "--agents", "1e3"], /positive integer/],
    [["quota", "reset"], /--user is required/],
    [["quota", "cancel-preset"], /--email is required/],
    [["quota", "list", "--status", "typo"], /pending, claimed, or cancelled/],
    [["user", "create", "--email", "trial@example.com", "--role", "OWNER"], /USER, AUDITOR, ADMIN, or SUPER_ADMIN/],
    [["user", "create", "--email", "trial@example.com", "--request-id", " "], /request-id/],
  ])("validates %j before making a request", async (argv, message) => {
    await run(["--output", "json", ...argv]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(logMock).not.toHaveBeenCalled();
    expect(JSON.parse(errorMock.mock.calls[0][0])).toMatchObject({
      status: 400,
      errorCode: "invalid_arguments",
      message: expect.stringMatching(message),
    });
    expect(process.exitCode).toBe(1);
  });

  it("writes API error identity only to stderr and sets a nonzero exit code", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      errorCode: "quota_request_conflict",
      errorKey: "quota.requestConflict",
      error: "Request ID already used.",
    }, { status: 409 }));

    await run(["--output", "json", "quota", "reset", "--user", "user-1"]);

    expect(logMock).not.toHaveBeenCalled();
    expect(JSON.parse(errorMock.mock.calls[0][0])).toEqual({
      status: 409,
      errorCode: "quota_request_conflict",
      errorKey: "quota.requestConflict",
      message: "Conflict. Request ID already used.",
    });
    expect(process.exitCode).toBe(1);
  });
});
