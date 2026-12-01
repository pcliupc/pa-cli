import { Command } from "commander";
import ora from "ora";
import chalk from "chalk";
import { ApiError, PaApiClient } from "../../lib/api-client.js";
import { loadConfig } from "../../lib/config.js";
import { buildAgentUploadFormData } from "./upload-shared.js";

interface UploadResult {
  agent_id: string;
  status: "created" | "version_created";
  version_number?: string;
  current_version_number?: string;
}

interface UploadPreview {
  kind: string;
  digest: string;
}

interface UploadOptions {
  agent?: string;
  from?: string;
  publish?: boolean;
  space?: string;
}

export function registerAgentUploadCommand(agentCmd: Command): void {
  agentCmd
    .command("upload")
    .description("Import an Agent package, config or directory")
    .argument("<path>", "Path to config.yaml, .zip file, or Agent directory")
    .option("--agent <id>", "Create a version of an existing Agent")
    .option("--from <version>", "Record the source version of the Agent")
    .option("--publish", "Set the imported version as the current version")
    .option("--space <id>", "Import to a specific Space")
    .action(async (inputPath: string, options: UploadOptions) => {
      const config = loadConfig();
      const parentOpts = agentCmd.parent?.opts?.() as
        { server?: string } | undefined;
      const serverUrl = parentOpts?.server ?? config.serverUrl;
      const client = new PaApiClient({ serverUrl, apiKey: config.apiKey });
      if (options.from && !options.agent) {
        console.error(chalk.red("Error: --from requires --agent."));
        process.exit(1);
      }

      const spinner = ora("Importing Agent...").start();
      try {
        const form = buildAgentUploadFormData(inputPath, {
          targetAgentId: options.agent,
          sourceVersionId: options.from,
          spaceId: options.space,
          publish: options.publish ?? (options.agent ? false : undefined),
        });
        const preview = await client.postMultipart<UploadPreview>(
          "/api/agents/upload/preview",
          form,
        );
        if (preview.kind === "ipa") {
          throw new Error(
            "This IPA package requires dependency bindings. Import it in the Web interface.",
          );
        }
        if (preview.kind === "lightweight") {
          throw new ApiError("Unsupported package", 422, "agentPackage.errors.retiredPackage");
        }
        if (preview.kind !== "harness") {
          throw new Error(`Unsupported Agent package type: ${preview.kind}.`);
        }

        form.set("digest", preview.digest);
        const result = await client.postMultipart<UploadResult>("/api/agents/upload", form);
        spinner.stop();
        const versions = [
          result.version_number && `version ${result.version_number}`,
          result.current_version_number && `current ${result.current_version_number}`,
        ].filter(Boolean);
        console.log(chalk.green(
          `✓ Agent "${result.agent_id}" uploaded successfully (${[result.status, ...versions].join(", ")})`,
        ));
      } catch (err) {
        spinner.stop();
        const key = err instanceof ApiError && err.errorKey ? ` (${err.errorKey})` : "";
        const message = err instanceof ApiError && err.errorKey === "agentPackage.errors.retiredPackage"
          ? "Legacy lightweight Agent packages are no longer supported."
          : err instanceof Error ? err.message : String(err);
        console.error(chalk.red(`Error: ${message}${key}`));
        process.exit(1);
      }
    });
}
