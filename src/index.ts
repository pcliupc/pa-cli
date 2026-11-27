#!/usr/bin/env node
import fs from "node:fs";
import { Command } from "commander";
import { registerConfigCommand } from "./commands/config.js";
import { registerAgentCommands } from "./commands/agent/index.js";
import { registerSkillCommands } from "./commands/skill/index.js";
import { registerSessionCommands } from "./commands/session/index.js";
import { registerExampleCommands } from "./commands/example/index.js";
import { registerSkillsCommand } from "./commands/skills-install.js";
import { registerSpaceCommands } from "./commands/space/index.js";
import { registerMcpCommands } from "./commands/mcp/index.js";
import { registerAiCommands } from "./commands/ai/index.js";
import { registerLiveArtifactCommands } from "./commands/live-artifact/index.js";
import { registerLogsCommands } from "./commands/logs/index.js";
import { registerUsageCommands } from "./commands/usage/index.js";
import { registerInsightsCommands } from "./commands/insights/index.js";
import { registerKnowledgeCommands } from "./commands/knowledge/index.js";

import { registerQuotaCommands } from "./commands/quota/index.js";
import { registerUserCommands } from "./commands/user/index.js";

import { registerTaskCommands } from "./commands/task/index.js";

const packageJson = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

const program = new Command();

program
  .name("pa")
  .description("PA Framework CLI - manage agents and skills")
  .version(packageJson.version)
  .option("--output <format>", "output format: table or json", "table")
  .option("--server <url>", "override server URL");

registerConfigCommand(program);
registerAgentCommands(program);
registerSkillCommands(program);
registerSessionCommands(program);
registerExampleCommands(program);
registerSkillsCommand(program);
registerSpaceCommands(program);
registerMcpCommands(program);
registerAiCommands(program);
registerLiveArtifactCommands(program);
registerLogsCommands(program);
registerUsageCommands(program);
registerInsightsCommands(program);
registerKnowledgeCommands(program);
registerTaskCommands(program);
registerQuotaCommands(program);
registerUserCommands(program);

program.parse();
