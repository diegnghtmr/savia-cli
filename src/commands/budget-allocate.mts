import { randomUUID } from "node:crypto";
import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InputError, readJsonObject } from "../cli/input.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import { confirmSensitiveWrite, ConsentRequiredError, WriteCancelledError } from "../cli/sensitive-write.mjs";
import type { CommandResult } from "../command-result.mjs";
import { getConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import {
  NoActiveWorkspaceError,
  putJsonKeyedWorkspaceScoped,
  resolveWorkspaceId,
} from "../http/authenticated-request.mjs";
import { resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { NotAuthenticatedError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { renderCsv, renderTable } from "../output/render.mjs";
import {
  BUDGET_COLUMNS,
  BudgetResponseError,
  isBudget,
  isBudgetUuid,
  isUpsertBudgetAllocationsRequest,
} from "./budget-schema.mjs";

/** Preserve raw quotes with the transaction-update HTTP field-value policy, not ETag grammar. */
function isTransportableIfMatch(value: string): boolean {
  return (
    value.trim().length > 0 &&
    Array.from(value).every((char) => {
      const code = char.charCodeAt(0);
      return code === 9 || (code >= 32 && code <= 255 && code !== 127);
    })
  );
}
function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

export async function runBudgetAllocate(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      input: { type: "string" },
      yes: { type: "boolean" },
      "idempotency-key": { type: "string" },
      "if-match": { type: "string" },
    });
    const id = positionals[0];
    if (positionals.length !== 1 || !isBudgetUuid(id))
      return invocationError("budget allocate requires exactly one UUID budget id.");
    if (typeof extra.input !== "string") return invocationError("--input <file> is required.");
    const suppliedKey = extra["idempotency-key"];
    if (typeof suppliedKey === "string" && !isBudgetUuid(suppliedKey))
      return invocationError("--idempotency-key must be a UUID.");
    const ifMatch = typeof extra["if-match"] === "string" ? extra["if-match"] : undefined;
    if (ifMatch !== undefined && !isTransportableIfMatch(ifMatch))
      return invocationError("--if-match must be a nonblank transportable HTTP header value.");
    if (global.workspace !== undefined && !isBudgetUuid(global.workspace))
      return invocationError("--workspace must be a UUID.");
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (!isBudgetUuid(workspaceId)) return invocationError("the active workspace must be a UUID.");
    const output = global.output ?? (await getConfigValue("output")) ?? "table";
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential))
      return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
    const payload = await readJsonObject(extra.input);
    if (!isUpsertBudgetAllocationsRequest(payload))
      throw new InputError("--input does not match UpsertBudgetAllocationsRequest.");
    const idempotencyKey = typeof suppliedKey === "string" ? suppliedKey : randomUUID();
    const path = `/v1/budgets/${id}/allocations`;
    await confirmSensitiveWrite({ method: "PUT", path, workspaceId, payload, idempotencyKey }, extra.yes === true);
    // One financial write only: no lookup, retry, reconciliation or local calculations.
    const budget = await putJsonKeyedWorkspaceScoped<unknown>(
      baseUrl,
      path,
      resolved.token,
      workspaceId,
      idempotencyKey,
      payload,
      ifMatch,
      { timeoutMs },
    );
    if (!isBudget(budget)) throw new BudgetResponseError("the Savia API returned an unexpected budget.");
    let stdout: string;
    if (global.quiet) stdout = `${budget.id}\n`;
    else if (output === "json") stdout = `${JSON.stringify(budget, null, 2)}\n`;
    else stdout = output === "csv" ? renderCsv([budget], BUDGET_COLUMNS) : renderTable([budget], BUDGET_COLUMNS);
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
    )
      return invocationError(error.message);
    const local = error instanceof BudgetResponseError || error instanceof NoActiveWorkspaceError;
    return {
      stdout: "",
      stderr: formatCliError(error) ?? (local ? `Error: ${error.message}\n` : "Error: internal failure.\n"),
      exitCode: exitCodeForError(error),
    };
  }
}
