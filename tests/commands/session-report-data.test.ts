import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { registerSessionReportData } from "../../src/commands/session/report-data.js";
import { loadProfile } from "../../src/lib/config.js";

vi.mock("../../src/lib/config.js", () => ({ loadProfile: vi.fn() }));

const fetchMock = vi.fn();
function run(extra: string[] = []) {
  const program = new Command().option("--server <url>");
  registerSessionReportData(program.command("session"));
  return program.parseAsync(["session", "report-data", "--space", "abc", "--agent", "a&b",
    "--profile", "selected", ...extra], { from: "user" });
}

describe("report command boundaries", () => {
  const prior = process.exitCode;
  beforeEach(() => {
    vi.mocked(loadProfile).mockReturnValue({ serverUrl: "https://test.invalid", apiKey: "test-key" });
    vi.stubGlobal("fetch", fetchMock.mockReset());
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.exitCode = prior;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("pins the selected profile and refuses redirects", async () => {
    fetchMock.mockResolvedValue(Response.json({ total: 0 }));
    await run();
    expect(loadProfile).toHaveBeenCalledWith("selected");
    const [url, opts] = fetchMock.mock.calls[0];
    expect(new URL(url).origin).toBe("https://test.invalid");
    expect(new URL(url).searchParams.get("agentId")).toBe("a&b");
    expect(opts.redirect).toBe("error");
    expect(opts.headers.Authorization).toBe("Bearer test-key");
    expect(console.log).toHaveBeenCalledWith(JSON.stringify({ total: 0, server: "https://test.invalid" }));
  });

  it("does not disclose credentials or error body on denial", async () => {
    fetchMock.mockResolvedValue(Response.json({ errorKey: "sessionReport.adminRequired", error: "private" }, { status: 403 }));
    await run();
    expect(process.exitCode).toBe(1);
    expect(console.log).not.toHaveBeenCalled();
    const output = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(output).toContain("PA_REPORT_ADMIN_REQUIRED");
    expect(output).not.toMatch(/private|test-key/);
  });

  it("does not transmit a key over remote HTTP or with a server override", async () => {
    await run(["--server", "https://elsewhere.invalid"]);
    vi.mocked(loadProfile).mockReturnValue({ serverUrl: "http://test.invalid", apiKey: "test-key" });
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});
