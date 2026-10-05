import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import type { CommandResult } from "../command-result.mjs";
import { getConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import { getJsonWorkspaceScoped, NoActiveWorkspaceError, resolveWorkspaceId } from "../http/authenticated-request.mjs";
import { resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { NotAuthenticatedError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { renderCsv, renderTable } from "../output/render.mjs";
import { BUDGET_COLUMNS, BudgetResponseError, isBudget, isBudgetUuid } from "./budget-schema.mjs";

function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

/** Read a named budget once; no lookup, pagination, calculations or local-state writes. */
export async function runBudgetShow(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global } = parseProductArgs(args);
    if (positionals.length !== 1 || !isBudgetUuid(positionals[0])) {
      return invocationError("budget show requires exactly one budget UUID.");
    }
    if (global.workspace !== undefined && !isBudgetUuid(global.workspace)) {
      return invocationError("--workspace must be a UUID.");
    }
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (!isBudgetUuid(workspaceId)) return invocationError("the active workspace must be a UUID.");
    const output = global.output ?? (await getConfigValue("output")) ?? "table";
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential)) {
      return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
    }
    const budget = await getJsonWorkspaceScoped<unknown>(
      baseUrl,
      `/v1/budgets/${positionals[0]}`,
      resolved.token,
      workspaceId,
      { timeoutMs },
    );
    if (!isBudget(budget)) throw new BudgetResponseError("the Savia API returned an unexpected budget.");
    if (global.quiet) return { stdout: `${budget.id}\n`, stderr: "", exitCode: 0 };
    if (output === "json") return { stdout: `${JSON.stringify(budget, null, 2)}\n`, stderr: "", exitCode: 0 };
    const stdout = output === "csv" ? renderCsv([budget], BUDGET_COLUMNS) : renderTable([budget], BUDGET_COLUMNS);
    return { stdout, stderr: "", exitCode: 0 };
  } catch (error) {
    if (
      error instanceof UnknownFlagError ||
      error instanceof MissingFlagValueError ||
      error instanceof InvalidOutputFlagError
    ) {
      return invocationError(error.message);
    }
    const localError = error instanceof BudgetResponseError || error instanceof NoActiveWorkspaceError;
    return {
      stdout: "",
      stderr: formatCliError(error) ?? (localError ? `Error: ${error.message}\n` : "Error: internal failure.\n"),
      exitCode: error instanceof NoActiveWorkspaceError ? 2 : exitCodeForError(error),
    };
  }
}
