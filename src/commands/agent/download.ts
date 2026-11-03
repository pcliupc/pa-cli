import { Command } from "commander";
import ora from "ora";
import chalk from "chalk";
import path from "node:path";
import { PaApiClient } from "../../lib/api-client.js";
import { loadConfig } from "../../lib/config.js";

export function registerAgentDownloadCommand(agentCmd: Command): void {
  agentCmd
    .command("download")
    .description("Download an agent as a zip file")
    .argument("<id>", "Agent ID")
    .option("-o, --output <path>", "Output file path")
    .option(
      "--draft",
      "Export the saved lightweight draft instead of the published version",
    )
    .action(
      async (
        agentId: string,
        options: { output?: string; draft?: boolean },
      ) => {
        const config = loadConfig();
        const parentOpts = agentCmd.parent?.opts?.() as
          { server?: string } | undefined;
        const client = new PaApiClient({
          serverUrl: parentOpts?.server ?? config.serverUrl,
          apiKey: config.apiKey,
        });

        const outputPath = options.output
          ? path.resolve(options.output)
          : path.resolve(`${agentId}.zip`);

        const spinner = ora(`Downloading agent "${agentId}"...`).start();
        try {
          await client.downloadFile(
            `/api/agents/${encodeURIComponent(agentId)}/download${options.draft ? "?source=draft" : ""}`,
            outputPath,
          );
          spinner.stop();
          console.log(
            chalk.green(`✓ Agent "${agentId}" downloaded to ${outputPath}`),
          );
        } catch (err) {
          spinner.stop();
          console.error(
            chalk.red(
              `Error: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
          process.exit(1);
        }
      },
    );
}
