import type { Command } from "commander";
import { outputData } from "../../lib/output.js";
import {
  addQuotaLimitOptions,
  parseQuotaInput,
  quotaEmail,
  QuotaInputError,
  quotaRequestId,
  runQuotaCommand,
  type QuotaOptions,
  type QuotaSnapshot,
} from "../../lib/quota.js";

interface CreateUserOptions extends Omit<QuotaOptions, "mode"> {
  email?: string;
  name?: string;
  role?: string;
  quotaMode?: string;
  requestId?: string;
}

interface CreatedUser {
  id: string;
  email: string;
  name: string | null;
  role: string;
  quota?: QuotaSnapshot;
}

const ROLES = new Set(["USER", "AUDITOR", "ADMIN", "SUPER_ADMIN"]);

export function registerUserCommands(program: Command): void {
  const user = program.command("user").description("Manage PA users");

  addQuotaLimitOptions(user.command("create")
    .description("Create a PA user with optional quota limits")
    .option("--email <email>", "User email")
    .option("--name <name>", "Display name")
    .option("--role <role>", "Role: USER, AUDITOR, ADMIN, or SUPER_ADMIN (default: USER)")
    .option("--quota-mode <mode>", "Quota mode: once or auto"))
    .action((options: CreateUserOptions, command: Command) => runQuotaCommand(command, async (client, output) => {
      const email = quotaEmail(options.email);
      const { role } = options;
      if (role !== undefined && !ROLES.has(role)) {
        throw new QuotaInputError("--role must be USER, AUDITOR, ADMIN, or SUPER_ADMIN.");
      }
      const result = await client.postJson<CreatedUser>("/api/users", {
        email,
        name: options.name?.trim(),
        role,
        quota: parseQuotaInput({ ...options, mode: options.quotaMode }, "--quota-mode"),
        requestId: quotaRequestId(options.requestId),
      });
      outputData(result, output, ["User ID", "Email", "Name", "Role", "Quota status"], [[
        result.id, result.email, result.name ?? "-", result.role, result.quota?.status ?? "unlimited",
      ]]);
    }));
}
