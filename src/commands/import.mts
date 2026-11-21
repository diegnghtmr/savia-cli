import { randomUUID } from "node:crypto";
import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import { confirmSensitiveWrite, ConsentRequiredError, WriteCancelledError } from "../cli/sensitive-write.mjs";
import { captureUploadInput, UploadInputError } from "../cli/upload-input.mjs";
import type { CommandResult } from "../command-result.mjs";
import type { OutputFormat } from "../config/schema.mjs";
import { getConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import {
  NoActiveWorkspaceError,
  postMultipartKeyedWorkspaceScoped,
  resolveWorkspaceId,
} from "../http/authenticated-request.mjs";
import { InvalidBaseUrlError, resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { NetworkError, NotAuthenticatedError, TimeoutError, UnexpectedResponseError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { renderCsv, renderTable } from "../output/render.mjs";
import { UUID_PATTERN } from "./account-schema.mjs";
import { type ImportJob, ImportJobResponseError, importJobColumns, isImportJob } from "./import-schema.mjs";

const FORMATS = ["csv", "xlsx", "qif", "ofx", "qfx"];
const STRING_FLAGS = ["file", "format-hint", "workspace", "idempotency-key", "output"];
const BOOLEAN_FLAGS = ["yes", "quiet"];

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && UUID_PATTERN.test(value);
}
function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

/** The shared parser supplies values; this command additionally rejects repeated flags. */
function hasDuplicateFlags(args: string[]): boolean {
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg.startsWith("--")) continue;
    const name = arg.slice(2).split("=", 1)[0];
    if (!STRING_FLAGS.includes(name) && !BOOLEAN_FLAGS.includes(name)) continue;
    if (seen.has(name)) return true;
    seen.add(name);
    if (STRING_FLAGS.includes(name) && !arg.includes("=")) i++;
  }
  return false;
}

function render(resource: ImportJob, output: OutputFormat, quiet: boolean): string {
  if (quiet) return `${resource.id}\n`;
  if (output === "json") return `${JSON.stringify(resource, null, 2)}\n`;
  return output === "csv" ? renderCsv([resource], importJobColumns) : renderTable([resource], importJobColumns);
}

export async function runImport(args: string[]): Promise<CommandResult> {
  let dispatched = false;
  let idempotencyKey: string | undefined;
  let uploadPath: string | undefined;
  let token: string | undefined;
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      file: { type: "string" },
      "format-hint": { type: "string" },
      yes: { type: "boolean" },
      "idempotency-key": { type: "string" },
    });
    if (hasDuplicateFlags(args)) return invocationError("duplicate flags are not accepted.");
    if (positionals.length !== 0) return invocationError("import accepts no positional arguments.");
    if (typeof extra.file !== "string" || extra.file.length === 0 || extra.file === "-")
      return invocationError("--file <path> is required.");
    uploadPath = extra.file;
    const formatHint = extra["format-hint"];
    if (formatHint !== undefined && (typeof formatHint !== "string" || !FORMATS.includes(formatHint)))
      return invocationError("--format-hint must be csv|xlsx|qif|ofx|qfx.");
    const suppliedKey = extra["idempotency-key"];
    if (typeof suppliedKey === "string" && !isUuid(suppliedKey))
      return invocationError("--idempotency-key must be a UUID.");
    if (global.workspace !== undefined && !isUuid(global.workspace))
      return invocationError("--workspace must be a UUID.");
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (!isUuid(workspaceId)) throw new NoActiveWorkspaceError();
    const output = global.output ?? ((await getConfigValue("output")) as OutputFormat | undefined) ?? "table";
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential))
      return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
    token = resolved.token;
    const captured = await captureUploadInput(uploadPath);
    idempotencyKey = typeof suppliedKey === "string" ? suppliedKey : randomUUID();
    const path = "/v1/import-jobs";
    // Origin excludes URL userinfo, private path, query and fragment. Only captured
    // file metadata enters the existing escaped, flushed consent preview.
    await confirmSensitiveWrite(
      {
        method: "POST",
        path,
        workspaceId,
        idempotencyKey,
        payload: {
          api: baseUrl.origin,
          fileName: captured.fileName,
          byteLength: captured.byteLength,
          ...(formatHint === undefined ? {} : { formatHint }),
        },
      },
      extra.yes === true,
    );
    const body = new FormData();
    body.append("file", new Blob([new Uint8Array(captured.bytes)]), captured.fileName);
    if (typeof formatHint === "string") body.append("formatHint", formatHint);
    dispatched = true;
    const response = await postMultipartKeyedWorkspaceScoped<unknown>(
      baseUrl,
      path,
      resolved.token,
      workspaceId,
      idempotencyKey,
      body,
      { timeoutMs },
    );
    if (!isImportJob(response))
      throw new ImportJobResponseError("the Savia API returned an unexpected import job response.");
    return {
      stdout: render(response, output, global.quiet),
      stderr: response.status === "failed" ? "Error: import failed.\n" : "",
      exitCode: response.status === "failed" ? 1 : 0,
    };
  } catch (error) {
    if (!dispatched && error instanceof WriteCancelledError)
      return { stdout: "", stderr: "Cancelled: no write sent.\n", exitCode: 130 };
    if (
      error instanceof UnknownFlagError ||
      error instanceof MissingFlagValueError ||
      error instanceof InvalidOutputFlagError ||
      error instanceof UploadInputError ||
      error instanceof ConsentRequiredError
    )
      return invocationError(error.message);
    const local = error instanceof ImportJobResponseError || error instanceof NoActiveWorkspaceError;
    let diagnostic =
      error instanceof InvalidBaseUrlError
        ? "Error: invalid configured API URL.\n"
        : (formatCliError(error) ?? (local ? `Error: ${error.message}\n` : "Error: internal failure.\n"));
    // Preserve D5 public API diagnostics, excluding known genuine private values.
    for (const privateValue of [token, uploadPath]) {
      if (privateValue !== undefined && privateValue.length > 0)
        diagnostic = diagnostic.split(privateValue).join("[redacted]");
    }
    const uncertain =
      dispatched &&
      (error instanceof NetworkError ||
        error instanceof TimeoutError ||
        error instanceof UnexpectedResponseError ||
        error instanceof ImportJobResponseError ||
        formatCliError(error) === undefined);
    return {
      stdout: "",
      stderr:
        diagnostic +
        (uncertain
          ? `Import outcome is unknown; retain Idempotency-Key: ${idempotencyKey}. No automatic retry.\n`
          : ""),
      exitCode: exitCodeForError(error),
    };
  }
}
