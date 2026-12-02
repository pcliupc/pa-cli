import { Command } from "commander";
import { randomUUID } from "node:crypto";
import ora from "ora";
import chalk from "chalk";
import { ApiError, PaApiClient } from "../../lib/api-client.js";
import { loadConfig } from "../../lib/config.js";
import {
  buildAgentUploadFormData,
  resolveAndValidateInputPath,
} from "./upload-shared.js";

interface UploadResult {
  agent_id: string;
  name?: string;
  status:
    | "created"
    | "version_created"
    | "draft_created"
    | "draft_updated"
    | "published";
  runtime_kind?: string;
  draft_revision?: number;
  edit_url?: string;
  version_number?: string;
  current_version_number?: string;
}
interface UploadPreview {
  kind: "harness" | "lightweight" | "ipa";
  digest: string;
  expectedRevision?: number;
  targets?: Array<{ id: string; hasUnpublishedChanges: boolean }>;
}
interface UploadOptions {
  agent?: string;
  from?: string;
  publish?: boolean;
  space?: string;
  replaceDraft?: boolean;
}
function editAddress(serverUrl: string, relative?: unknown) {
  return typeof relative === "string" &&
    relative.startsWith("/") &&
    !relative.startsWith("//")
    ? `${serverUrl.replace(/\/+$/, "")}${relative}`
    : undefined;
}

export function registerAgentUploadCommand(agentCmd: Command): void {
  agentCmd
    .command("upload")
    .description("Import an Agent package, config or directory")
    .argument("<path>", "Path to config.yaml, .zip file, or Agent directory")
    .option(
      "--agent <id>",
      "Update an existing Agent (lightweight: draft; standard: new version)",
    )
    .option(
      "--from <version>",
      "Record the source version for a standard Agent",
    )
    .option("--publish", "Validate and publish the imported content")
    .option(
      "--replace-draft",
      "Confirm replacing unpublished lightweight draft changes",
    )
    .option("--space <id>", "Import to a specific Space")
    .action(async (inputPath: string, options: UploadOptions) => {
      const config = loadConfig();
      const parentOpts = agentCmd.parent?.opts?.() as
        { server?: string } | undefined;
      const serverUrl = parentOpts?.server ?? config.serverUrl;
      const client = new PaApiClient({ serverUrl, apiKey: config.apiKey });
      if ((options.from || options.replaceDraft) && !options.agent) {
        console.error(
          chalk.red("Error: --from and --replace-draft require --agent."),
        );
        process.exit(1);
      }
      try {
        resolveAndValidateInputPath(inputPath);
      } catch (err) {
        console.error(
          chalk.red(
            `Error: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        process.exit(1);
      }
      const spinner = ora("Importing Agent...").start();
      try {
        const common = {
          targetAgentId: options.agent,
          sourceVersionId: options.from,
          spaceId: options.space,
        };
        const preview = await client.postMultipart<UploadPreview>(
          "/api/agents/upload/preview",
          buildAgentUploadFormData(inputPath, common),
        );
        if (preview.kind === "ipa") {
          throw new Error(
            "This IPA package requires dependency bindings. Import it in the Web interface.",
          );
        }
        const light = preview.kind === "lightweight";
        if (light && options.from)
          throw new Error(
            "--from is only supported for standard Agent versions.",
          );
        const target = preview.targets?.find(
          (item) => item.id === options.agent,
        );
        if (light && target?.hasUnpublishedChanges && !options.replaceDraft) {
          throw new Error(
            `Target has unpublished changes (r${preview.expectedRevision}). Review them, then use --replace-draft to confirm replacement.`,
          );
        }
        const formData = buildAgentUploadFormData(inputPath, {
          ...common,
          // Standard uploads keep their existing default for new/existing targets.
          publish:
            options.publish === true ? true : options.agent ? false : undefined,
          digest: preview.digest,
          requestId: `cli:${randomUUID()}`,
          expectedRevision:
            light && options.agent ? preview.expectedRevision : undefined,
        });
        let result: UploadResult;
        try {
          result = await client.postMultipart<UploadResult>(
            "/api/agents/upload",
            formData,
          );
        } catch (err) {
          // Only lightweight imports have a receipt that makes this retry safe.
          if (!light || !(err instanceof ApiError) || err.status !== 0)
            throw err;
          result = await client.postMultipart<UploadResult>(
            "/api/agents/upload",
            formData,
          );
        }
        spinner.stop();
        if (
          result.status === "draft_created" ||
          result.status === "draft_updated"
        ) {
          console.log(
            chalk.green(
              `✓ Agent "${result.agent_id}" draft saved (r${result.draft_revision}). Review before publishing.`,
            ),
          );
        } else {
          const versionText =
            result.version_number && result.current_version_number
              ? `, new version ${result.version_number}, current ${result.current_version_number}`
              : result.version_number
                ? `, version ${result.version_number}`
                : "";
          console.log(
            chalk.green(
              `✓ Agent "${result.agent_id}" uploaded successfully (${result.status}${versionText})`,
            ),
          );
        }
        const address = editAddress(serverUrl, result.edit_url);
        if (address) console.log(`Review: ${address}`);
      } catch (err) {
        spinner.stop();
        const saved = err instanceof ApiError ? err.details?.draft : null;
        if (saved && typeof saved === "object" && "agent_id" in saved) {
          const draft = saved as Record<string, unknown>;
          console.error(
            chalk.yellow(
              `Draft saved for Agent "${draft.agent_id}", but publication failed. (${err instanceof ApiError ? (err.details?.causeKey ?? err.errorKey) : ""})`,
            ),
          );
          const address = editAddress(serverUrl, draft.edit_url);
          if (address) console.error(`Review: ${address}`);
        } else {
          const key =
            err instanceof ApiError && err.errorKey ? ` (${err.errorKey})` : "";
          console.error(
            chalk.red(
              `Error: ${err instanceof Error ? err.message : String(err)}${key}`,
            ),
          );
        }
        process.exit(1);
      }
    });
}
