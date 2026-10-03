import { randomUUID } from "node:crypto";
import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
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
import { renderCsv, renderTable } from "../output/render.mjs";
import { ACCOUNT_COLUMNS, AccountResponseError, isAccount, UUID_PATTERN } from "./account-schema.mjs";

/** Same HTTP field-value policy as metadata update, without ETag grammar checks. */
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

export async function runAccountClose(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      "idempotency-key": { type: "string" },
      "if-match": { type: "string" },
      yes: { type: "boolean" },
    });
    const id = positionals[0];
    if (positionals.length !== 1 || id === undefined || !UUID_PATTERN.test(id))
      return invocationError("account close requires exactly one UUID account id.");
    const suppliedKey = extra["idempotency-key"];
    if (typeof suppliedKey === "string" && !UUID_PATTERN.test(suppliedKey))
      return invocationError("--idempotency-key must be a UUID.");
    const ifMatch = typeof extra["if-match"] === "string" ? extra["if-match"] : undefined;
    if (ifMatch !== undefined && !isTransportableIfMatch(ifMatch))
      return invocationError("--if-match must be a nonblank transportable HTTP header value.");
    if (global.workspace !== undefined && !UUID_PATTERN.test(global.workspace))
      return invocationError("--workspace must be a UUID.");
    const workspaceId = resolveWorkspaceId(global.workspace, await getConfigValue("workspace_id"));
    if (!UUID_PATTERN.test(workspaceId)) return invocationError("the active workspace must be a UUID.");
    const output = global.output ?? (await getConfigValue("output")) ?? "table";
    const timeoutMs = resolveTimeoutMs(process.env);
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const resolved = await resolveApiToken(baseUrl);
    if (resolved === undefined) throw new NotAuthenticatedError();
    if (isCredentialExpired(resolved.credential))
      return { stdout: "", stderr: "Error: your Savia CLI token expired — run 'savia auth login'.\n", exitCode: 3 };
    const idempotencyKey = typeof suppliedKey === "string" ? suppliedKey : randomUUID();
    const path = `/v1/accounts/${id}/close`;
    await confirmSensitiveWrite({ method: "POST", path, workspaceId, idempotencyKey }, extra.yes === true);
    // Close has no requestBody: undefined sends zero bytes and no JSON content type.
    // The existing keyed POST wrapper remains unchanged; no lookup or retries.
    const account = await postJsonWorkspaceScoped<unknown>(
      baseUrl,
      path,
      resolved.token,
      workspaceId,
      idempotencyKey,
      undefined,
      {
        timeoutMs,
        headers: ifMatch === undefined ? undefined : { "if-match": ifMatch },
      },
    );
    if (!isAccount(account)) throw new AccountResponseError("the Savia API returned an unexpected account.");
    const stdout = global.quiet
      ? `${account.id}\n`
      : output === "json"
        ? `${JSON.stringify(account, null, 2)}\n`
        : output === "csv"
          ? renderCsv([account], ACCOUNT_COLUMNS)
          : renderTable([account], ACCOUNT_COLUMNS);
    return { stdout, stderr: "", exitCode: 0 };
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
    const local = error instanceof AccountResponseError || error instanceof NoActiveWorkspaceError;
    return {
      stdout: "",
      stderr: formatCliError(error) ?? (local ? `Error: ${error.message}\n` : "Error: internal failure.\n"),
      exitCode: exitCodeForError(error),
    };
  }
}
