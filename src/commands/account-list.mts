import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import type { CommandResult } from "../command-result.mjs";
import { getConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import { getJsonWorkspaceScoped, NoActiveWorkspaceError, resolveWorkspaceId } from "../http/authenticated-request.mjs";
import { resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { NotAuthenticatedError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { collectPages, TooManyPagesError } from "../http/pagination.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { type Column, renderCsv, renderTable } from "../output/render.mjs";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCOUNT_STATUSES = ["active", "archived", "closed"] as const;
const ACCOUNT_TYPES = [
  "cash",
  "savings",
  "checking",
  "digital_wallet",
  "credit_card",
  "loan",
  "investment_manual",
  "receivable",
  "generic",
] as const;
const OPTIONAL_TEXT_LIMITS = {
  institution: 120,
  maskedNumber: 32,
  description: 500,
  colorToken: Infinity,
  icon: Infinity,
};
const ACCOUNT_KEYS = [
  "id",
  "name",
  "type",
  "currency",
  "status",
  "includeInNetWorth",
  "createdAt",
  "updatedAt",
  "version",
  ...Object.keys(OPTIONAL_TEXT_LIMITS),
];

interface Account {
  id: string;
  name: string;
  type: (typeof ACCOUNT_TYPES)[number];
  currency: string;
  status: (typeof ACCOUNT_STATUSES)[number];
  includeInNetWorth: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
}

interface AccountPage {
  items: Account[];
  pageInfo: { hasNextPage: boolean; nextCursor?: string | null };
}

class AccountResponseError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDateTime(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

/** Account has no balance field; its schema explicitly forbids unknown properties. */
function isAccount(value: unknown): value is Account {
  if (!isRecord(value) || Object.keys(value).some((key) => !ACCOUNT_KEYS.includes(key))) return false;
  return (
    typeof value.id === "string" &&
    UUID_PATTERN.test(value.id) &&
    typeof value.name === "string" &&
    [...value.name].length >= 1 &&
    [...value.name].length <= 120 &&
    typeof value.type === "string" &&
    (ACCOUNT_TYPES as readonly string[]).includes(value.type) &&
    typeof value.currency === "string" &&
    /^[A-Z]{3}$/.test(value.currency) &&
    typeof value.status === "string" &&
    (ACCOUNT_STATUSES as readonly string[]).includes(value.status) &&
    typeof value.includeInNetWorth === "boolean" &&
    isDateTime(value.createdAt) &&
    isDateTime(value.updatedAt) &&
    typeof value.version === "number" &&
    Number.isInteger(value.version) &&
    value.version >= 1 &&
    Object.entries(OPTIONAL_TEXT_LIMITS).every(
      ([key, max]) =>
        !Object.hasOwn(value, key) ||
        value[key] === null ||
        (typeof value[key] === "string" && [...value[key]].length <= max),
    )
  );
}

function readAccountPage(value: unknown): AccountPage {
  const malformed = () => new AccountResponseError("the Savia API returned an unexpected account page.");
  if (!isRecord(value) || !Array.isArray(value.items) || !value.items.every(isAccount)) throw malformed();
  const info = value.pageInfo;
  if (
    !isRecord(info) ||
    typeof info.hasNextPage !== "boolean" ||
    Object.keys(info).some((key) => key !== "hasNextPage" && key !== "nextCursor") ||
    (Object.hasOwn(info, "nextCursor") && info.nextCursor !== null && typeof info.nextCursor !== "string")
  ) {
    throw malformed();
  }
  if (info.hasNextPage && (typeof info.nextCursor !== "string" || info.nextCursor.trim().length === 0)) {
    throw new AccountResponseError("the Savia API reported hasNextPage: true without a usable next cursor.");
  }
  return value as unknown as AccountPage;
}

const ACCOUNT_COLUMNS: readonly Column<Account>[] = [
  { header: "ID", value: (account) => account.id },
  { header: "NAME", value: (account) => account.name },
  { header: "TYPE", value: (account) => account.type },
  { header: "CURRENCY", value: (account) => account.currency },
  { header: "STATUS", value: (account) => account.status },
  { header: "NET WORTH", value: (account) => String(account.includeInNetWorth) },
];

function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

/** GET /v1/accounts only: authentication and workspace selection never write local state. */
export async function runAccountList(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      cursor: { type: "string" },
      limit: { type: "string" },
      status: { type: "string" },
      all: { type: "boolean" },
    });
    if (positionals.length > 0) return invocationError(`unexpected argument: ${positionals[0]}`);
    const limit = typeof extra.limit === "string" ? extra.limit : "50";
    if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) {
      return invocationError("--limit must be an integer between 1 and 200.");
    }
    const status = typeof extra.status === "string" ? extra.status : undefined;
    if (status !== undefined && !(ACCOUNT_STATUSES as readonly string[]).includes(status)) {
      return invocationError("--status must be one of active|archived|closed.");
    }
    if (global.workspace !== undefined && !UUID_PATTERN.test(global.workspace)) {
      return invocationError("--workspace must be a UUID.");
    }
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (!UUID_PATTERN.test(workspaceId)) return invocationError("the active workspace must be a UUID.");
    const output = global.output ?? (await getConfigValue("output")) ?? "table";
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential)) {
      return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
    }

    let lastPage: AccountPage | undefined;
    const all = extra.all === true;
    const result = await collectPages<Account>(
      async ({ cursor, limit: pageLimit }) => {
        const query = new URLSearchParams();
        query.set("limit", pageLimit ?? "50");
        if (cursor !== undefined) query.set("cursor", cursor);
        if (status !== undefined) query.set("status", status);
        lastPage = readAccountPage(
          await getJsonWorkspaceScoped<unknown>(baseUrl, `/v1/accounts?${query}`, resolved.token, workspaceId, {
            timeoutMs,
          }),
        );
        // PageInfo.nextCursor is optional on terminal pages. Normalize only the
        // paginator input; keep the received JSON response untouched for output.
        return {
          items: lastPage.items,
          pageInfo: { ...lastPage.pageInfo, nextCursor: lastPage.pageInfo.nextCursor ?? null },
        };
      },
      {
        cursor: typeof extra.cursor === "string" ? extra.cursor : undefined,
        limit,
        all,
      },
    );
    const stderr = result.nextCursorToPrint !== undefined ? `next cursor: ${result.nextCursorToPrint}\n` : "";
    if (global.quiet) return { stdout: result.items.map((account) => `${account.id}\n`).join(""), stderr, exitCode: 0 };
    if (output === "json") {
      // --all combines the items, retaining the final page's raw metadata.
      const payload = all ? { ...lastPage, items: result.items } : lastPage;
      return { stdout: `${JSON.stringify(payload, null, 2)}\n`, stderr, exitCode: 0 };
    }
    const stdout =
      output === "csv" ? renderCsv(result.items, ACCOUNT_COLUMNS) : renderTable(result.items, ACCOUNT_COLUMNS);
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    if (
      error instanceof UnknownFlagError ||
      error instanceof MissingFlagValueError ||
      error instanceof InvalidOutputFlagError
    ) {
      return invocationError(error.message);
    }
    const localError =
      error instanceof AccountResponseError ||
      error instanceof NoActiveWorkspaceError ||
      error instanceof TooManyPagesError;
    return {
      stdout: "",
      stderr: formatCliError(error) ?? (localError ? `Error: ${error.message}\n` : "Error: internal failure.\n"),
      exitCode: exitCodeForError(error),
    };
  }
}
