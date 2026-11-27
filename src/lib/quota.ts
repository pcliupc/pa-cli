import { randomUUID } from "node:crypto";
import type { Command } from "commander";
import { ApiError, PaApiClient } from "./api-client.js";
import { loadConfig } from "./config.js";
import { outputData, type OutputFormat } from "./output.js";

interface QuotaValues {
  tokens: string | null;
  agents: number | null;
  sessions: number | null;
}

type Mode = "once" | "auto";

export interface QuotaSnapshot {
  id: string | null;
  userId: string | null;
  email: string | null;
  mode: Mode | null;
  status: string;
  startsAt: string | null;
  endsAt: string | null;
  nextRefreshAt: string | null;
  limits: QuotaValues;
  used: QuotaValues;
  remaining: QuotaValues;
  history: {
    id: string;
    action: string;
    at: string;
    actor: string | null;
    usedBefore: QuotaValues | null;
  }[];
  auditEventId?: string;
}

export interface QuotaOptions {
  mode?: string;
  tokens?: string;
  agents?: string;
  sessions?: string;
}

export class QuotaInputError extends Error {}

const MAX_TOKENS = 9_223_372_036_854_775_807n;
const MAX_COUNT = 2_147_483_647n;

function parseLimit(flag: string, value: string | undefined, max: bigint) {
  if (value === undefined) return undefined;
  if (value === "unlimited") return null;
  if (!/^\d+$/.test(value) || BigInt(value) === 0n) {
    throw new QuotaInputError(`${flag} must be a positive integer or unlimited.`);
  }
  const limit = BigInt(value);
  if (limit > max) {
    throw new QuotaInputError(`${flag} must be at most ${max}.`);
  }
  return limit;
}

function parseCount(flag: string, value?: string): number | null | undefined {
  const limit = parseLimit(flag, value, MAX_COUNT);
  return limit == null ? limit : Number(limit);
}

export function parseQuotaInput({ mode, tokens, agents, sessions }: QuotaOptions, modeFlag: string) {
  if (mode !== undefined && mode !== "once" && mode !== "auto") {
    throw new QuotaInputError(`${modeFlag} must be once or auto.`);
  }
  if (mode === undefined && tokens === undefined && agents === undefined && sessions === undefined) {
    return undefined;
  }
  const tokenLimit = parseLimit("--tokens", tokens, MAX_TOKENS);
  return {
    mode,
    tokens: tokenLimit == null ? tokenLimit : tokenLimit.toString(),
    agents: parseCount("--agents", agents),
    sessions: parseCount("--sessions", sessions),
  };
}

export function addQuotaLimitOptions(command: Command): Command {
  return command
    .option("--tokens <limit>", "Token limit or unlimited")
    .option("--agents <limit>", "Distinct Agent limit or unlimited")
    .option("--sessions <limit>", "New session limit or unlimited")
    .option("--request-id <id>", "Reuse this ID to safely retry an unchanged request");
}

export function quotaEmail(value?: string): string {
  if (value === undefined) throw new QuotaInputError("--email is required.");
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new QuotaInputError("--email must be a valid email address.");
  }
  return email;
}

export function quotaRequestId(value: string = randomUUID()): string {
  const id = value.trim();
  if (!id || id.length > 128) {
    throw new QuotaInputError("--request-id must contain 1 to 128 characters.");
  }
  return id;
}

export async function runQuotaCommand(
  command: Command,
  execute: (client: PaApiClient, output: OutputFormat) => Promise<void>,
): Promise<void> {
  const { output = "table", server } = command.optsWithGlobals<{ output?: string; server?: string }>();

  try {
    if (output !== "table" && output !== "json") {
      throw new QuotaInputError("--output must be table or json.");
    }
    const config = loadConfig();
    const client = new PaApiClient({ serverUrl: server ?? config.serverUrl, apiKey: config.apiKey });
    await execute(client, output);
  } catch (error) {
    const message = error instanceof Error ? error.message.trim() : String(error);
    if (output === "json") {
      const payload = error instanceof ApiError
        ? {
            status: error.status,
            errorCode: error.errorCode ?? error.errorKey ?? (error.status === 0 ? "network_error" : `http_${error.status}`),
            errorKey: error.errorKey,
            message,
          }
        : {
            status: error instanceof QuotaInputError ? 400 : 500,
            errorCode: error instanceof QuotaInputError ? "invalid_arguments" : "cli_error",
            message,
          };
      console.error(JSON.stringify(payload, null, 2));
    } else {
      console.error(`Error: ${message}`);
    }
    process.exitCode = 1;
  }
}

const METRICS = [
  ["Tokens", "tokens"],
  ["Agents", "agents"],
  ["Sessions", "sessions"],
] as const;

const SUMMARY_HEADERS = ["Quota ID", "User ID", "Email", "Status", "Mode", "Starts at (UTC)", "Ends at (UTC)", "Next refresh (UTC)"];

function summaryRow(quota: QuotaSnapshot): string[] {
  return [
    quota.id ?? "-",
    quota.userId ?? "-",
    quota.email ?? "-",
    quota.status,
    quota.mode ?? "-",
    quota.startsAt ?? "-",
    quota.endsAt ?? "-",
    quota.nextRefreshAt ?? "-",
  ];
}

export function outputQuota(quota: QuotaSnapshot, output: OutputFormat): void {
  if (output === "json") {
    outputData(quota, output, [], []);
    return;
  }

  outputData(quota, output, SUMMARY_HEADERS, [summaryRow(quota)]);
  outputData(quota, output, ["Metric", "Limit", "Used", "Remaining"], METRICS.map(([label, key]) => [
    label,
    String(quota.limits[key] ?? "Unlimited"),
    String(quota.used[key] ?? "-"),
    String(quota.remaining[key] ?? (quota.limits[key] == null ? "Unlimited" : "-")),
  ]));

  if (quota.auditEventId) console.log(`Audit event ID: ${quota.auditEventId}`);
  if (quota.history.length) {
    outputData(quota.history, output,
      ["Event ID", "Action", "At (UTC)", "Actor", "Tokens before", "Agents before", "Sessions before"],
      quota.history.map((event) => [
        event.id, event.action, event.at, event.actor ?? "-",
        ...METRICS.map(([, key]) => String(event.usedBefore?.[key] ?? "-")),
      ]),
    );
  }
}

export function outputQuotaList(
  page: { items: QuotaSnapshot[]; nextCursor: string | null },
  output: OutputFormat,
): void {
  if (output === "json") {
    outputData(page, output, [], []);
    return;
  }
  outputData(page, output, SUMMARY_HEADERS, page.items.map(summaryRow));
  if (page.nextCursor) console.log(`Next cursor: ${page.nextCursor}`);
}
