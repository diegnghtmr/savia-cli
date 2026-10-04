import { randomUUID } from "node:crypto";
import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InputError, readJsonObject } from "../cli/input.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import { confirmSensitiveWrite, ConsentRequiredError, WriteCancelledError } from "../cli/sensitive-write.mjs";
import type { CommandResult } from "../command-result.mjs";
import { getConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import { NoActiveWorkspaceError, postJsonWorkspaceScoped, resolveWorkspaceId } from "../http/authenticated-request.mjs";
import { resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { NotAuthenticatedError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { resolveLocale } from "../output/intl-format.mjs";
import { renderCsv, renderTable } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";
import {
  isCreateTransactionRequest,
  isTransaction,
  transactionColumns,
  TransactionResponseError,
} from "./transaction-schema.mjs";

function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

export async function runTransactionAdd(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      input: { type: "string" },
      yes: { type: "boolean" },
      "idempotency-key": { type: "string" },
    });
    if (positionals.length > 0) return invocationError("unexpected positional argument.");
    if (typeof extra.input !== "string") return invocationError("--input <file> is required.");
    const suppliedKey = extra["idempotency-key"];
    if (typeof suppliedKey === "string" && (suppliedKey.length !== 36 || !UUID_PATTERN.test(suppliedKey)))
      return invocationError("--idempotency-key must be a UUID.");
    if (global.workspace !== undefined && (global.workspace.length !== 36 || !UUID_PATTERN.test(global.workspace)))
      return invocationError("--workspace must be a UUID.");
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (workspaceId.length !== 36 || !UUID_PATTERN.test(workspaceId))
      return invocationError("the active workspace must be a UUID.");
    const output = global.output ?? (await getConfigValue("output")) ?? "table";
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential)) {
      return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
    }
    const payload = await readJsonObject(extra.input);
    if (!isCreateTransactionRequest(payload)) throw new InputError("--input does not match CreateTransactionRequest.");
    const idempotencyKey = typeof suppliedKey === "string" ? suppliedKey : randomUUID();
    await confirmSensitiveWrite(
      { method: "POST", path: "/v1/transactions", workspaceId, payload, idempotencyKey },
      extra.yes === true,
    );
    // Server authorization remains authoritative; confirmation never grants transactions:write.
    const transaction = await postJsonWorkspaceScoped<unknown>(
      baseUrl,
      "/v1/transactions",
      resolved.token,
      workspaceId,
      idempotencyKey,
      payload,
      { timeoutMs },
    );
    if (!isTransaction(transaction))
      throw new TransactionResponseError("the Savia API returned an unexpected transaction.");
    let stdout: string;
    if (global.quiet) stdout = `${transaction.id}\n`;
    else if (output === "json") stdout = `${JSON.stringify(transaction, null, 2)}\n`;
    else {
      const columns = transactionColumns(resolveLocale(process.env));
      stdout = output === "csv" ? renderCsv([transaction], columns) : renderTable([transaction], columns);
    }
    return { stdout, stderr: "", exitCode: 0 };
  } catch (error) {
    if (error instanceof WriteCancelledError)
      return { stdout: "", stderr: "Cancelled: no write sent.\n", exitCode: 130 };
    if (
      error instanceof UnknownFlagError ||
      error instanceof MissingFlagValueError ||
      error instanceof InvalidOutputFlagError ||
      error instanceof InputError ||
      error instanceof ConsentRequiredError
    ) {
      return invocationError(error.message);
    }
    const local = error instanceof TransactionResponseError || error instanceof NoActiveWorkspaceError;
    return {
      stdout: "",
      stderr: formatCliError(error) ?? (local ? `Error: ${error.message}\n` : "Error: internal failure.\n"),
      exitCode: exitCodeForError(error),
    };
  }
}
