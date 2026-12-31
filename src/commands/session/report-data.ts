import { Command } from "commander";
import { ApiError, PaApiClient } from "../../lib/api-client.js";
import { loadProfile } from "../../lib/config.js";

interface ReportOptions {
  profile: string;
  space: string;
  agent: string;
  session?: string;
  page: string;
  limit: string;
}

export function registerSessionReportData(session: Command): void {
  session.command("report-data")
    .description("Read scoped report data as JSON (Space or platform administrators)")
    .requiredOption("--profile <name>", "Named PA profile (does not change current profile)")
    .requiredOption("--space <id>", "Session Space ID")
    .requiredOption("--agent <id>", "Agent ID")
    .option("--session <id>", "Read one conversation instead of its index")
    .option("--page <n>", "Page number", "1")
    .option("--limit <n>", "Page size (1-100)", "100")
    .action(async (args: ReportOptions) => {
      try {
        if (session.parent?.opts().server) {
          console.error("PA_REPORT_PROFILE: use a named profile without --server.");
          process.exitCode = 1;
          return;
        }
        const cfg = loadProfile(args.profile);
        if (!cfg.apiKey || !cfg.serverUrl) throw new Error("PA_REPORT_PROFILE");
        const url = new URL(cfg.serverUrl);
        if (url.username || url.password || url.search || url.hash ||
            (url.protocol !== "https:" && !(url.protocol === "http:" &&
              ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
          throw new Error("PA_REPORT_PROFILE");
        }
        const query = new URLSearchParams({
          spaceId: args.space, agentId: args.agent, page: args.page, pageSize: args.limit,
        });
        if (args.session !== undefined) query.set("sessionId", args.session);
        const data = await new PaApiClient({ serverUrl: url.href, apiKey: cfg.apiKey }).getJson<Record<string, unknown>>(
          "/api/session-report?" + query.toString(), AbortSignal.timeout(45000),
        );
        console.log(JSON.stringify({ ...data, server: url.href.replace(/\/+$/, "") }));
      } catch (err) {
        // Do not relay server error bodies or configuration to the calling skill.
        if (err instanceof ApiError) {
          console.error(err.errorKey === "sessionReport.adminRequired"
            ? "PA_REPORT_ADMIN_REQUIRED: Space administrator or platform administrator required."
            : "PA_REPORT_HTTP_" + err.status);
        } else {
          console.error("PA_REPORT_UNAVAILABLE: check the named profile, server and connection.");
        }
        process.exitCode = 1;
      }
    });
}
