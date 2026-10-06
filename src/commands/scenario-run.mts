import { randomUUID } from "node:crypto";
import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import { confirmSensitiveWrite, ConsentRequiredError, WriteCancelledError } from "../cli/sensitive-write.mjs";
import type { CommandResult } from "../command-result.mjs";
import type { OutputFormat } from "../config/schema.mjs";
import { getConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import {
  NoActiveWorkspaceError,
  postJsonKeyedWorkspaceScoped,
  resolveWorkspaceId,
} from "../http/authenticated-request.mjs";
import { resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { NotAuthenticatedError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { renderCsv, renderTable } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";
import { isScenarioRun, scenarioRunColumns, ScenarioRunResponseError } from "./scenario-schema.mjs";

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}
function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

export async function runScenarioRun(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      "idempotency-key": { type: "string" },
      yes: { type: "boolean" },
    });
    const scenarioId = positionals[0];
    if (positionals.length !== 1 || !isUuid(scenarioId))
      return invocationError("scenario run requires exactly one UUID scenarioId.");
    const suppliedKey = extra["idempotency-key"];
    if (typeof suppliedKey === "string" && !isUuid(suppliedKey))
      return invocationError("--idempotency-key must be a UUID.");
    if (global.workspace !== undefined && !isUuid(global.workspace))
      return invocationError("--workspace must be a UUID.");
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (!isUuid(workspaceId)) return invocationError("the active workspace must be a UUID.");
    const output = global.output ?? ((await getConfigValue("output")) as OutputFormat | undefined) ?? "table";
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential))
      return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
    const idempotencyKey = typeof suppliedKey === "string" ? suppliedKey : randomUUID();
    const path = `/v1/scenarios/${scenarioId}/runs`;
    await confirmSensitiveWrite({ method: "POST", path, workspaceId, idempotencyKey }, extra.yes === true);
    // The synchronous route has no request body: undefined preserves zero bytes and no JSON content type.
    const response = await postJsonKeyedWorkspaceScoped<unknown>(
      baseUrl,
      path,
      resolved.token,
      workspaceId,
      idempotencyKey,
      undefined,
      { timeoutMs },
    );
    if (!isScenarioRun(response))
      throw new ScenarioRunResponseError("the Savia API returned an unexpected scenario run response.");
    const stdout = global.quiet
      ? `${response.id}\n`
      : output === "json"
        ? `${JSON.stringify(response, null, 2)}\n`
        : output === "csv"
          ? renderCsv([response], scenarioRunColumns)
          : renderTable([response], scenarioRunColumns);
    const failed = response.status === "failed";
    return { stdout, stderr: failed ? "Error: scenario run failed.\n" : "", exitCode: failed ? 1 : 0 };
  } catch (error) {
    if (error instanceof WriteCancelledError)
      return { stdout: "", stderr: "Cancelled: no write sent.\n", exitCode: 130 };
    if (
      error instanceof UnknownFlagError ||
      error instanceof MissingFlagValueError ||
      error instanceof InvalidOutputFlagError ||
      error instanceof ConsentRequiredError
    )
      return invocationError(error.message);
    const local = error instanceof ScenarioRunResponseError || error instanceof NoActiveWorkspaceError;
    return {
      stdout: "",
      stderr: formatCliError(error) ?? (local ? `Error: ${error.message}\n` : "Error: internal failure.\n"),
      exitCode: exitCodeForError(error),
    };
  }
}
