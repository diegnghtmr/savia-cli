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
import { resolveLocale } from "../output/intl-format.mjs";
import { renderCsv, renderTable } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";
import {
  isCalendarDate,
  readTransactionPage,
  TRANSACTION_STATUSES,
  type Transaction,
  type TransactionPage,
  transactionColumns,
  TransactionResponseError,
} from "./transaction-schema.mjs";

function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

/** Read only: one page by default; --all reuses the shared bounded paginator. */
export async function runTransactionList(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      cursor: { type: "string" },
      limit: { type: "string" },
      all: { type: "boolean" },
      "account-id": { type: "string" },
      "category-id": { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      status: { type: "string" },
      query: { type: "string" },
    });
    if (positionals.length > 0) return invocationError(`unexpected argument: ${positionals[0]}`);
    const limit = typeof extra.limit === "string" ? extra.limit : "50";
    if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) {
      return invocationError("--limit must be an integer between 1 and 200.");
    }
    const filters: Record<string, string> = {};
    for (const [flag, field] of [
      ["account-id", "accountId"],
      ["category-id", "categoryId"],
      ["from", "from"],
      ["to", "to"],
      ["status", "status"],
      ["query", "query"],
    ]) {
      const value = extra[flag];
      if (typeof value !== "string") continue;
      if ((flag === "account-id" || flag === "category-id") && !UUID_PATTERN.test(value)) {
        return invocationError(`--${flag} must be a UUID.`);
      }
      if ((flag === "from" || flag === "to") && !isCalendarDate(value)) {
        return invocationError(`--${flag} must be a valid YYYY-MM-DD calendar date.`);
      }
      if (flag === "status" && !(TRANSACTION_STATUSES as readonly string[]).includes(value)) {
        return invocationError("--status must be one of draft|pending|confirmed|reconciled|voided.");
      }
      if (flag === "query" && [...value].length > 200)
        return invocationError("--query must be at most 200 characters.");
      filters[field] = value;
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

    let lastPage: TransactionPage | undefined;
    const all = extra.all === true;
    const result = await collectPages<Transaction>(
      async ({ cursor, limit: pageLimit }) => {
        const query = new URLSearchParams({ limit: pageLimit ?? "50" });
        if (cursor !== undefined) query.set("cursor", cursor);
        for (const [key, value] of Object.entries(filters)) query.set(key, value);
        lastPage = readTransactionPage(
          await getJsonWorkspaceScoped<unknown>(baseUrl, `/v1/transactions?${query}`, resolved.token, workspaceId, {
            timeoutMs,
          }),
        );
        // Normalize the paginator input only; terminal omission/null remains intact in raw JSON.
        return {
          items: lastPage.items,
          pageInfo: { ...lastPage.pageInfo, nextCursor: lastPage.pageInfo.nextCursor ?? null },
        };
      },
      { cursor: typeof extra.cursor === "string" ? extra.cursor : undefined, limit, all },
    );
    const stderr = result.nextCursorToPrint !== undefined ? `next cursor: ${result.nextCursorToPrint}\n` : "";
    if (global.quiet) return { stdout: result.items.map((row) => `${row.id}\n`).join(""), stderr, exitCode: 0 };
    if (output === "json") {
      const payload = all ? { ...lastPage, items: result.items } : lastPage;
      return { stdout: `${JSON.stringify(payload, null, 2)}\n`, stderr, exitCode: 0 };
    }
    const columns = transactionColumns(resolveLocale(process.env));
    return {
      stdout: output === "csv" ? renderCsv(result.items, columns) : renderTable(result.items, columns),
      stderr,
      exitCode: 0,
    };
  } catch (error) {
    if (
      error instanceof UnknownFlagError ||
      error instanceof MissingFlagValueError ||
      error instanceof InvalidOutputFlagError
    ) {
      return invocationError(error.message);
    }
    const localError =
      error instanceof TransactionResponseError ||
      error instanceof NoActiveWorkspaceError ||
      error instanceof TooManyPagesError;
    return {
      stdout: "",
      stderr: formatCliError(error) ?? (localError ? `Error: ${error.message}\n` : "Error: internal failure.\n"),
      exitCode: exitCodeForError(error),
    };
  }
}
