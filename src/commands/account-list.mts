import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { isRecord } from "../cli/input.mjs";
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
import { renderCsv, renderTable } from "../output/render.mjs";
import {
  ACCOUNT_COLUMNS,
  ACCOUNT_STATUSES,
  type Account,
  AccountResponseError,
  isAccount,
  UUID_PATTERN,
} from "./account-schema.mjs";

interface AccountPage {
  items: Account[];
  pageInfo: { hasNextPage: boolean; nextCursor?: string | null };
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
