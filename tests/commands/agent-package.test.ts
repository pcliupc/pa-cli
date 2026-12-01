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
  let kind: string, previewErrorKey: string | undefined;
  let logs: ReturnType<typeof vi.spyOn>, errors: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    requests = [];
    status = 201;
    failTransport = false;
    kind = "harness";
    previewErrorKey = undefined;
    result = {
      agent_id: "training",
      status: "created",
      version_number: "v1",
      current_version_number: "v1",
    };
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "pa-package-command-"));
    bytes = await new JSZip()
      .file("config.yaml", "agent_id: training\nname: Training\n")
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
          res.statusCode = previewErrorKey ? 422 : 200;
          res.end(JSON.stringify(previewErrorKey
            ? { errorKey: previewErrorKey }
            : { kind, digest: "validated-digest" }));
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

  it("uploads the exact package accepted by preview to the selected Space", async () => {
    await run("upload", zipPath, "--space", "space-qa");
    const form = uploads()[0].form!;
    expect(form.get("digest")).toBe("validated-digest");
    expect(form.get("space_id")).toBe("space-qa");
    expect(form.get("publish")).toBeNull();
    expect(Buffer.from(await (form.get("file") as File).arrayBuffer())).toEqual(bytes);
    expect(output()).toContain("created, version v1, current v1");
  });

  it("creates a version under an existing Agent and publishes only when requested", async () => {
    await run("upload", zipPath, "--agent", "training", "--from", "v1");
    expect(uploads()[0].form!.get("agentId")).toBe("training");
    expect(uploads()[0].form!.get("sourceVersionId")).toBe("v1");
    expect(uploads()[0].form!.get("publish")).toBe("false");
    await run("upload", zipPath, "--agent", "training", "--publish");
    expect(uploads()[1].form!.get("publish")).toBe("true");
  });

  it.each([
    ["lightweight", "agentPackage.errors.retiredPackage"],
    ["ipa", "dependency bindings"],
  ])("stops after preview for a %s package", async (packageKind, message) => {
    kind = packageKind;
    await expect(run("upload", zipPath)).rejects.toThrow("EXIT:1");
    expect(uploads()).toHaveLength(0);
    expect(errors.mock.calls.flat().join("\n")).toContain(message);
  });

  it("reports retired packages rejected by the upload preview", async () => {
    previewErrorKey = "agentPackage.errors.retiredPackage";
    await expect(run("upload", zipPath)).rejects.toThrow("EXIT:1");
    expect(uploads()).toHaveLength(0);
    expect(errors.mock.calls.flat().join("\n")).toContain("no longer supported");
    expect(errors.mock.calls.flat().join("\n")).toContain(previewErrorKey);
  });

  it("reports server validation failures with the error key", async () => {
    status = 422;
    result = { errorKey: "paTraining.errors.invalidCourse" };
    await expect(run("upload", zipPath, "--publish")).rejects.toThrow("EXIT:1");
    expect(errors.mock.calls.flat().join("\n")).toContain(result.errorKey);
  });

  it("avoids creating a second version after an ambiguous network failure", async () => {
    failTransport = true;
    await expect(run("upload", zipPath)).rejects.toThrow("EXIT:1");
    expect(uploads()).toHaveLength(1);
  });
  it("downloads the exact package bytes", async () => {
    const outputPath = path.join(directory, "downloaded.zip");
    await run("download", "training", "--output", outputPath);
    expect(await fs.readFile(outputPath)).toEqual(bytes);
    expect(requests[0].url).toBe("/api/agents/training/download");
  });
});
