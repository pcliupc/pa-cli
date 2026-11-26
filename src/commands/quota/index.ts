import type { Command } from "commander";
import {
  addQuotaLimitOptions,
  outputQuota,
  outputQuotaList,
  parseQuotaInput,
  quotaEmail,
  QuotaInputError,
  quotaRequestId,
  runQuotaCommand,
  type QuotaOptions,
  type QuotaSnapshot,
} from "../../lib/quota.js";

const ADMIN_QUOTAS = "/api/admin/quotas";

interface TargetOptions {
  user?: string;
  email?: string;
}

function userId(value?: string): string {
  const id = value?.trim();
  if (!id) throw new QuotaInputError("--user is required and must be a non-empty user ID.");
  return id;
}

function quotaTarget(options: TargetOptions): Record<string, string> {
  if (options.user !== undefined && options.email !== undefined) {
    throw new QuotaInputError("--user and --email are mutually exclusive.");
  }
  if (options.user !== undefined) return { userId: userId(options.user) };
  if (options.email !== undefined) return { email: quotaEmail(options.email) };
  return {};
}

function adminUrl(params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${ADMIN_QUOTAS}?${query}` : ADMIN_QUOTAS;
}

export function registerQuotaCommands(program: Command): void {
  const quota = program.command("quota").description("View and manage user quotas");

  quota.command("get")
    .description("Show your quota or an administrator-selected quota")
    .option("--user <id>", "PA user ID")
    .option("--email <email>", "User or pending preset email")
    .action((options: TargetOptions, command: Command) => runQuotaCommand(command, async (client, output) => {
      const params = new URLSearchParams(quotaTarget(options));
      const path = params.size ? adminUrl(params) : "/api/me/quota";
      outputQuota(await client.getJson<QuotaSnapshot>(path), output);
    }));

  quota.command("list")
    .description("List one page of quota records")
    .option("--status <status>", "Filter presets by pending, claimed, or cancelled")
    .option("--cursor <cursor>", "Continuation cursor from the previous page")
    .action((options: { status?: string; cursor?: string }, command: Command) => runQuotaCommand(command, async (client, output) => {
      const { status, cursor } = options;
      const params = new URLSearchParams();
      if (status !== undefined) {
        if (status !== "pending" && status !== "claimed" && status !== "cancelled") {
          throw new QuotaInputError("--status must be pending, claimed, or cancelled.");
        }
        params.set("status", status);
      }
      if (cursor !== undefined) {
        if (!cursor.trim()) throw new QuotaInputError("--cursor must be non-empty.");
        params.set("cursor", cursor);
      }
      const page = await client.getJson<{ items: QuotaSnapshot[]; nextCursor: string | null }>(adminUrl(params));
      outputQuotaList(page, output);
    }));

  addQuotaLimitOptions(quota.command("set")
    .description("Set quota limits for a user or email preset")
    .option("--user <id>", "PA user ID")
    .option("--email <email>", "User or pending preset email")
    .option("--mode <mode>", "Quota mode: once or auto"))
    .action((options: TargetOptions & QuotaOptions & { requestId?: string }, command: Command) => runQuotaCommand(command, async (client, output) => {
      const target = quotaTarget(options);
      if (!target.userId && !target.email) throw new QuotaInputError("Specify --user or --email.");
      const quotaInput = parseQuotaInput(options, "--mode");
      if (!quotaInput) throw new QuotaInputError("Specify at least one of --mode, --tokens, --agents, or --sessions.");
      const result = await client.putJson<QuotaSnapshot>(ADMIN_QUOTAS, {
        ...target,
        ...quotaInput,
        requestId: quotaRequestId(options.requestId),
      });
      outputQuota(result, output);
    }));

  quota.command("reset")
    .description("Reset a bound user's quota")
    .option("--user <id>", "PA user ID")
    .option("--request-id <id>", "Reuse this ID to safely retry an unchanged request")
    .action((options: { user?: string; requestId?: string }, command: Command) => runQuotaCommand(command, async (client, output) => {
      const result = await client.postJson<QuotaSnapshot>(`${ADMIN_QUOTAS}/reset`, {
        userId: userId(options.user),
        requestId: quotaRequestId(options.requestId),
      });
      outputQuota(result, output);
    }));

  quota.command("cancel-preset")
    .description("Cancel a pending email preset")
    .option("--email <email>", "Pending preset email")
    .option("--request-id <id>", "Reuse this ID to safely retry an unchanged request")
    .action((options: { email?: string; requestId?: string }, command: Command) => runQuotaCommand(command, async (client, output) => {
      const result = await client.deleteJson<QuotaSnapshot>(ADMIN_QUOTAS, {
        email: quotaEmail(options.email),
        requestId: quotaRequestId(options.requestId),
      });
      outputQuota(result, output);
    }));
}
