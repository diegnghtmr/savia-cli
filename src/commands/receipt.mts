import { randomUUID } from "node:crypto";
import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InvalidOutputFlagError, parseProductArgs } from "../cli/product-args.mjs";
import { ConsentRequiredError, confirmSensitiveWrite, WriteCancelledError } from "../cli/sensitive-write.mjs";
import { captureUploadInput, UploadInputError } from "../cli/upload-input.mjs";
import type { CommandResult } from "../command-result.mjs";
import type { OutputFormat } from "../config/schema.mjs";
import { getConfigValue } from "../config/store.mjs";
import { isCredentialExpired, resolveApiToken } from "../credentials/resolve-token.mjs";
import {
  getJsonWorkspaceScoped,
  NoActiveWorkspaceError,
  postMultipartKeyedWorkspaceScoped,
  resolveWorkspaceId,
} from "../http/authenticated-request.mjs";
import { InvalidBaseUrlError, resolveEffectiveBaseUrl } from "../http/base-url.mjs";
import { NetworkError, NotAuthenticatedError, TimeoutError, UnexpectedResponseError } from "../http/errors.mjs";
import { exitCodeForError, formatCliError } from "../http/format-error.mjs";
import { resolveTimeoutMs } from "../http/timeout.mjs";
import { renderCsv, renderTable } from "../output/render.mjs";
import { isReceipt, isReceiptUuid, type Receipt, ReceiptResponseError, receiptColumns } from "./receipt-schema.mjs";

// device_result needs a device OCR payload the CLI never produces, so it is not offered.
const PREFERENCES = ["savia", "external_provider"];
const EXPIRED: CommandResult = {
  stdout: "",
  stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n",
  exitCode: 3,
};

function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

function render(receipt: Receipt, output: OutputFormat, quiet: boolean): string {
  if (quiet) return `${receipt.id}\n`;
  if (output === "json") return `${JSON.stringify(receipt, null, 2)}\n`;
  return output === "csv" ? renderCsv([receipt], receiptColumns) : renderTable([receipt], receiptColumns);
}

function isInvocationError(error: unknown): error is Error {
  return (
    error instanceof UnknownFlagError ||
    error instanceof MissingFlagValueError ||
    error instanceof InvalidOutputFlagError ||
    error instanceof UploadInputError ||
    error instanceof ConsentRequiredError
  );
}

function diagnosticFor(error: unknown, privateValues: (string | undefined)[]): string {
  const local = error instanceof ReceiptResponseError || error instanceof NoActiveWorkspaceError;
  let text =
    error instanceof InvalidBaseUrlError
      ? "Error: invalid configured API URL.\n"
      : (formatCliError(error) ?? (local ? `Error: ${(error as Error).message}\n` : "Error: internal failure.\n"));
  for (const value of privateValues)
    if (value !== undefined && value.length > 0) text = text.split(value).join("[redacted]");
  return text;
}

/** Upload a receipt once after preview and consent; OCR runs server-side and is never awaited. */
export async function runReceiptScan(args: string[]): Promise<CommandResult> {
  let dispatched = false;
  let idempotencyKey: string | undefined;
  let uploadPath: string | undefined;
  let token: string | undefined;
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      file: { type: "string" },
      processing: { type: "string" },
      yes: { type: "boolean" },
      "idempotency-key": { type: "string" },
    });
    if (positionals.length !== 0) return invocationError("receipt scan accepts no positional arguments.");
    if (typeof extra.file !== "string" || extra.file.length === 0 || extra.file === "-")
      return invocationError("--file <path> is required.");
    uploadPath = extra.file;
    const preference = extra.processing;
    if (preference !== undefined && (typeof preference !== "string" || !PREFERENCES.includes(preference)))
      return invocationError("--processing must be savia|external_provider.");
    const suppliedKey = extra["idempotency-key"];
    if (suppliedKey !== undefined && !isReceiptUuid(suppliedKey))
      return invocationError("--idempotency-key must be a UUID.");
    if (global.workspace !== undefined && !isReceiptUuid(global.workspace))
      return invocationError("--workspace must be a UUID.");
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (!isReceiptUuid(workspaceId)) throw new NoActiveWorkspaceError();
    const output = global.output ?? ((await getConfigValue("output")) as OutputFormat | undefined) ?? "table";
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential)) return EXPIRED;
    token = resolved.token;
    const captured = await captureUploadInput(uploadPath);
    idempotencyKey = typeof suppliedKey === "string" ? suppliedKey : randomUUID();
    const path = "/v1/receipts";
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
          ...(preference === undefined ? {} : { processingPreference: preference }),
        },
      },
      extra.yes === true,
    );
    const body = new FormData();
    body.append("file", new Blob([new Uint8Array(captured.bytes)]), captured.fileName);
    if (typeof preference === "string") body.append("processingPreference", preference);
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
    if (!isReceipt(response)) throw new ReceiptResponseError("the Savia API returned an unexpected receipt.");
    const failed = response.status === "failed";
    return {
      stdout: render(response, output, global.quiet),
      stderr: failed ? "Error: receipt processing failed.\n" : "",
      exitCode: failed ? 1 : 0,
    };
  } catch (error) {
    if (!dispatched && error instanceof WriteCancelledError)
      return { stdout: "", stderr: "Cancelled: no write sent.\n", exitCode: 130 };
    if (isInvocationError(error)) return invocationError(error.message);
    const uncertain =
      dispatched &&
      (error instanceof NetworkError ||
        error instanceof TimeoutError ||
        error instanceof UnexpectedResponseError ||
        error instanceof ReceiptResponseError ||
        formatCliError(error) === undefined);
    return {
      stdout: "",
      stderr:
        diagnosticFor(error, [token, uploadPath]) +
        (uncertain
          ? `Receipt outcome is unknown; retain Idempotency-Key: ${idempotencyKey}. No automatic retry.\n`
          : ""),
      exitCode: exitCodeForError(error),
    };
  }
}

/** Read one receipt and its OCR result; no confirmation or local-state writes. */
export async function runReceiptShow(args: string[]): Promise<CommandResult> {
  let token: string | undefined;
  try {
    const { positionals, global } = parseProductArgs(args);
    if (positionals.length !== 1 || !isReceiptUuid(positionals[0]))
      return invocationError("receipt show requires exactly one receipt UUID.");
    if (global.workspace !== undefined && !isReceiptUuid(global.workspace))
      return invocationError("--workspace must be a UUID.");
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (!isReceiptUuid(workspaceId)) throw new NoActiveWorkspaceError();
    const output = global.output ?? ((await getConfigValue("output")) as OutputFormat | undefined) ?? "table";
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential)) return EXPIRED;
    token = resolved.token;
    const receipt = await getJsonWorkspaceScoped<unknown>(
      baseUrl,
      `/v1/receipts/${positionals[0]}`,
      resolved.token,
      workspaceId,
      { timeoutMs },
    );
    if (!isReceipt(receipt)) throw new ReceiptResponseError("the Savia API returned an unexpected receipt.");
    return { stdout: render(receipt, output, global.quiet), stderr: "", exitCode: 0 };
  } catch (error) {
    if (isInvocationError(error)) return invocationError(error.message);
    return {
      stdout: "",
      stderr: diagnosticFor(error, [token]),
      exitCode: error instanceof NoActiveWorkspaceError ? 2 : exitCodeForError(error),
    };
  }
}
