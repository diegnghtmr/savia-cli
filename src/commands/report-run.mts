import { randomUUID } from "node:crypto";
import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InputError, readJsonObject } from "../cli/input.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import { confirmSensitiveWrite, ConsentRequiredError, WriteCancelledError } from "../cli/sensitive-write.mjs";
import type { CommandResult } from "../command-result.mjs";
import type { OutputFormat } from "../config/schema.mjs";
import { getConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import {
  getJsonWorkspaceScoped,
  NoActiveWorkspaceError,
  postJsonKeyedWorkspaceScoped,
  resolveWorkspaceId,
} from "../http/authenticated-request.mjs";
import { resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { NotAuthenticatedError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { pollResourceStatus } from "../http/job-polling.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { renderCsv, renderTable } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";
import {
  isCreateReportRunRequest,
  isReportRun,
  type ReportRun,
  ReportRunResponseError,
  reportRunColumns,
} from "./report-schema.mjs";

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}
function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}
function diagnostic(error: unknown): string {
  const local = error instanceof ReportRunResponseError || error instanceof NoActiveWorkspaceError;
  return formatCliError(error) ?? (local ? `Error: ${error.message}\n` : "Error: internal failure.\n");
}
function render(resource: ReportRun, output: OutputFormat, quiet: boolean): string {
  if (quiet) return `${resource.id}\n`;
  if (output === "json") return `${JSON.stringify(resource, null, 2)}\n`;
  return output === "csv" ? renderCsv([resource], reportRunColumns) : renderTable([resource], reportRunColumns);
}
function recovery(id: string): string {
  return `Report run ${id} was accepted; the server continues independently. No automatic retry.\n`;
}

export async function runReportRun(args: string[]): Promise<CommandResult> {
  let accepted: ReportRun | undefined;
  let output: OutputFormat = "table";
  let quiet = false;
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      input: { type: "string" },
      yes: { type: "boolean" },
      wait: { type: "boolean" },
      "idempotency-key": { type: "string" },
    });
    if (positionals.length !== 0) return invocationError("report run accepts no positional arguments.");
    if (typeof extra.input !== "string") return invocationError("--input <file> is required.");
    const suppliedKey = extra["idempotency-key"];
    if (typeof suppliedKey === "string" && !isUuid(suppliedKey))
      return invocationError("--idempotency-key must be a UUID.");
    if (global.workspace !== undefined && !isUuid(global.workspace))
      return invocationError("--workspace must be a UUID.");
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (!isUuid(workspaceId)) return invocationError("the active workspace must be a UUID.");
    output = global.output ?? ((await getConfigValue("output")) as OutputFormat | undefined) ?? "table";
    quiet = global.quiet;
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential))
      return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
    const payload = await readJsonObject(extra.input);
    if (!isCreateReportRunRequest(payload)) throw new InputError("--input does not match CreateReportRunRequest.");
    const idempotencyKey = typeof suppliedKey === "string" ? suppliedKey : randomUUID();
    const path = "/v1/report-runs";
    await confirmSensitiveWrite({ method: "POST", path, workspaceId, payload, idempotencyKey }, extra.yes === true);
    const response = await postJsonKeyedWorkspaceScoped<unknown>(
      baseUrl,
      path,
      resolved.token,
      workspaceId,
      idempotencyKey,
      payload,
      { timeoutMs },
    );
    if (!isReportRun(response)) throw new ReportRunResponseError("the Savia API returned an unexpected report run.");
    accepted = response;
    let resource = response;
    if (extra.wait === true) {
      const controller = new AbortController();
      const cancel = () => controller.abort();
      process.on("SIGINT", cancel);
      try {
        const result = await pollResourceStatus({
          initial: response,
          intervalMs: 1000,
          timeoutMs: 120000,
          signal: controller.signal,
          classify: (run) => (run.status === "completed" || run.status === "failed" ? "terminal" : "pending"),
          get: async ({ signal, timeoutMs: remainingMs }) => {
            const next = await getJsonWorkspaceScoped<unknown>(
              baseUrl,
              `${path}/${response.id}`,
              resolved.token,
              workspaceId,
              {
                signal,
                timeoutMs: timeoutMs === undefined ? undefined : Math.floor(Math.min(timeoutMs, remainingMs)),
              },
            );
            if (!isReportRun(next))
              throw new ReportRunResponseError("the Savia API returned an unexpected report run.");
            return next;
          },
        });
        resource = result.resource;
        if (result.reason !== "terminal") {
          const stderr =
            result.reason === "error"
              ? diagnostic(result.error)
              : result.reason === "aborted"
                ? "Cancelled: local report waiting stopped.\n"
                : "Error: report waiting timed out after 120s.\n";
          const exitCode =
            result.reason === "error" ? exitCodeForError(result.error) : result.reason === "aborted" ? 130 : 1;
          return { stdout: render(resource, output, quiet), stderr: recovery(response.id) + stderr, exitCode };
        }
      } finally {
        process.removeListener("SIGINT", cancel);
      }
    }
    return {
      stdout: render(resource, output, quiet),
      stderr: resource.status === "failed" ? "Error: report run failed.\n" : "",
      exitCode: resource.status === "failed" ? 1 : 0,
    };
  } catch (error) {
    if (accepted !== undefined)
      return {
        stdout: render(accepted, output, quiet),
        stderr: recovery(accepted.id) + diagnostic(error),
        exitCode: exitCodeForError(error),
      };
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
    return { stdout: "", stderr: diagnostic(error), exitCode: exitCodeForError(error) };
  }
}
