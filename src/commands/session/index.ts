import { registerSessionReportData } from "./report-data.js";
import { Command } from "commander";
import { registerSessionListCommand } from "./list.js";
import { registerSessionGetCommand } from "./get.js";
import { registerSessionDeleteCommand } from "./delete.js";
import { registerSessionLogsCommand } from "./logs.js";
import { registerSessionFeedbackCommand } from "./feedback.js";
import { registerSessionWorkspaceCommand } from "./workspace.js";
import { registerSessionSummarizeCommand } from "./summarize.js";

export function registerSessionCommands(program: Command): void {
  const sessionCmd = program.command("session").description("Manage sessions");
  registerSessionListCommand(sessionCmd);
  registerSessionReportData(sessionCmd);
  registerSessionGetCommand(sessionCmd);
  registerSessionDeleteCommand(sessionCmd);
  registerSessionLogsCommand(sessionCmd);
  registerSessionFeedbackCommand(sessionCmd);
  registerSessionWorkspaceCommand(sessionCmd);
  registerSessionSummarizeCommand(sessionCmd);
}
