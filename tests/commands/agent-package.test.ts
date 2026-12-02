import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";

const config = vi.hoisted(() => ({ serverUrl: "", apiKey: "pa_package_test" }));
vi.mock("../../src/lib/config.js", () => ({ loadConfig: () => config }));
vi.mock("ora", () => ({ default: () => ({ start: () => ({ stop() {} }) }) }));
import { registerAgentUploadCommand } from "../../src/commands/agent/upload.js";
import { registerAgentDownloadCommand } from "../../src/commands/agent/download.js";

describe("Agent package commands over HTTP", () => {
  let server: http.Server, directory: string, zipPath: string, bytes: Buffer;
  let requests: { url: string; form?: FormData }[];
  let result: Record<string, unknown>, status: number, failTransport: boolean;
  let hasUnpublishedChanges: boolean;
  let logs: ReturnType<typeof vi.spyOn>, errors: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    requests = [];
    status = 201;
    failTransport = false;
    hasUnpublishedChanges = false;
    result = {
      agent_id: "light-local",
      name: "Portable",
      status: "draft_created",
      runtime_kind: "lightweight",
      draft_revision: 1,
      edit_url: "/pa/space/qa/agents/light-local/lightweight/edit",
    };
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "pa-package-command-"));
    bytes = await new JSZip()
      .file("definition.json", '{"example":true}')
      .generateAsync({ type: "nodebuffer" });
    zipPath = path.join(directory, "portable.zip");
    await fs.writeFile(zipPath, bytes);
    server = http.createServer(async (req, res) => {
      try {
        if (req.method === "GET") {
          requests.push({ url: req.url! });
          res.setHeader("content-type", "application/zip");
          res.end(bytes);
          return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const form = await new Request(`http://localhost${req.url}`, {
          method: "POST",
          headers: { "content-type": req.headers["content-type"]! },
          body: Buffer.concat(chunks),
        }).formData();
        requests.push({ url: req.url!, form });
        res.setHeader("content-type", "application/json");
        if (req.url?.endsWith("/preview")) {
          res.end(
            JSON.stringify({
              kind: "lightweight",
              digest: "validated-digest",
              expectedRevision: 4,
              targets: [
                { id: "light-local", revision: 4, hasUnpublishedChanges },
              ],
            }),
          );
          return;
        }
        if (failTransport) {
          failTransport = false;
          res.destroy();
          return;
        }
        res.statusCode = status;
        res.end(JSON.stringify(result));
      } catch {
        res.statusCode = 500;
        res.end("test HTTP handler failed");
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    config.serverUrl = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
    logs = vi.spyOn(console, "log").mockImplementation(() => {});
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`EXIT:${code}`);
    });
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await fs.rm(directory, { recursive: true, force: true });
    vi.restoreAllMocks();
  });
  async function run(...args: string[]) {
    const p = new Command().exitOverride().option("--server <url>");
    const a = p.command("agent");
    registerAgentUploadCommand(a);
    registerAgentDownloadCommand(a);
    await p.parseAsync(["node", "pa", "agent", ...args]);
  }
  const uploads = () => requests.filter((r) => r.url === "/api/agents/upload");
  const output = () => logs.mock.calls.flat().join("\n");

  it("imports a portable ZIP as a draft and prints its edit address", async () => {
    await run("upload", zipPath, "--space", "space-qa");
    const form = uploads()[0].form!;
    expect(form.get("requestId")).toMatch(/^[\w:-]+$/);
    expect(form.get("space_id")).toBe("space-qa");
    expect(Buffer.from(await (form.get("file") as File).arrayBuffer())).toEqual(
      bytes,
    );
    expect(output()).toMatch(/draft/i);
    expect(output()).toContain(`${config.serverUrl}${result.edit_url}`);
  });
  it("honors --publish for a new target", async () => {
    result = {
      ...result,
      status: "published",
      version_number: "v1",
      current_version_number: "v1",
    };
    await run("upload", zipPath, "--publish");
    expect(uploads()[0].form!.get("publish")).toBe("true");
    expect(output()).toMatch(/published/i);
    expect(output()).toContain("v1");
  });
  it("uses the target revision returned by the preview", async () => {
    result = { ...result, status: "draft_updated", draft_revision: 5 };
    await run("upload", zipPath, "--agent", "light-local");
    const form = uploads()[0].form!;
    expect(form.get("expectedRevision")).toBe("4");
    expect(form.get("digest")).toBe("validated-digest");
    expect(form.get("agentId")).toBe("light-local");
  });
  it("requires an explicit flag before replacing unpublished target changes", async () => {
    hasUnpublishedChanges = true;
    await expect(
      run("upload", zipPath, "--agent", "light-local"),
    ).rejects.toThrow("EXIT:1");
    expect(uploads()).toHaveLength(0);
    expect(errors.mock.calls.flat().join("\n")).toContain("--replace-draft");
    await run("upload", zipPath, "--agent", "light-local", "--replace-draft");
    expect(uploads()).toHaveLength(1);
  });
  it("retries ambiguous lightweight transport failures with the same intent", async () => {
    failTransport = true;
    await run("upload", zipPath);
    expect(uploads()).toHaveLength(2);
    const id = uploads()[0].form!.get("requestId");
    expect(id).toBeTruthy();
    expect(uploads()[1].form!.get("requestId")).toBe(id);
    await run("upload", zipPath);
    expect(uploads()[2].form!.get("requestId")).not.toBe(id);
  });
  it("reports the saved draft when explicit publication is blocked", async () => {
    const draft = result;
    status = 422;
    result = {
      errorKey: "agentPackage.errors.publishBlocked",
      draft,
      causeKey: "lightweight.errors.unsupportedQuestionType",
    };
    await expect(run("upload", zipPath, "--publish")).rejects.toThrow("EXIT:1");
    expect(uploads()).toHaveLength(1);
    const text = errors.mock.calls.flat().join("\n");
    expect(text).toMatch(/draft.*saved/i);
    expect(text).toContain(`${config.serverUrl}${draft.edit_url}`);
    expect(text).toContain("unsupportedQuestionType");
    expect(output()).not.toMatch(/published/i);
  });
  it("downloads the exact package bytes", async () => {
    const outputPath = path.join(directory, "downloaded.zip");
    await run("download", "light-local", "--output", outputPath);
    expect(await fs.readFile(outputPath)).toEqual(bytes);
    expect(requests[0].url).toBe("/api/agents/light-local/download");
  });
});
