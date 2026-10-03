import { randomUUID } from "node:crypto";
import { MissingFlagValueError, UnknownFlagError } from "../cli/args.mjs";
import { InputError, isRecord, readJsonObject } from "../cli/input.mjs";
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
import { ACCOUNT_COLUMNS, ACCOUNT_TYPES, AccountResponseError, isAccount, UUID_PATTERN } from "./account-schema.mjs";

const TEXT_LIMITS = { institution: 120, maskedNumber: 32, description: 500 };
const CREATE_KEYS = [
  "name",
  "type",
  "currency",
  "openingBalance",
  "openingBalanceDate",
  "includeInNetWorth",
  ...Object.keys(TEXT_LIMITS),
];

function isCurrency(value: unknown): boolean {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}
function isDate(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Narrow CreateAccountRequest checks; return the original strings, never numeric money. */
function validateCreate(value: Record<string, unknown>): void {
  const money = value.openingBalance;
  const valid =
    !Object.keys(value).some((key) => !CREATE_KEYS.includes(key)) &&
    typeof value.name === "string" &&
    [...value.name].length >= 1 &&
    [...value.name].length <= 120 &&
    typeof value.type === "string" &&
    (ACCOUNT_TYPES as readonly string[]).includes(value.type) &&
    isCurrency(value.currency) &&
    (!Object.hasOwn(value, "openingBalance") ||
      (isRecord(money) &&
        Object.keys(money).every((key) => key === "amountMinor" || key === "currency") &&
        typeof money.amountMinor === "string" &&
        /^-?[0-9]+$/.test(money.amountMinor) &&
        isCurrency(money.currency))) &&
    (!Object.hasOwn(value, "openingBalanceDate") || isDate(value.openingBalanceDate)) &&
    (!Object.hasOwn(value, "includeInNetWorth") || typeof value.includeInNetWorth === "boolean") &&
    Object.entries(TEXT_LIMITS).every(
      ([key, max]) => !Object.hasOwn(value, key) || (typeof value[key] === "string" && [...value[key]].length <= max),
    );
  if (!valid) throw new InputError("--input does not match CreateAccountRequest.");
}

function invocationError(message: string): CommandResult {
  return { stdout: "", stderr: `Error: ${message}\n`, exitCode: 2 };
}

export async function runAccountCreate(args: string[]): Promise<CommandResult> {
  try {
    const { positionals, global, extra } = parseProductArgs(args, {
      input: { type: "string" },
      yes: { type: "boolean" },
      "idempotency-key": { type: "string" },
    });
    if (positionals.length > 0) return invocationError("unexpected positional argument.");
    if (typeof extra.input !== "string") return invocationError("--input <file> is required.");
    const suppliedKey = extra["idempotency-key"];
    if (typeof suppliedKey === "string" && !UUID_PATTERN.test(suppliedKey))
      return invocationError("--idempotency-key must be a UUID.");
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
    const payload = await readJsonObject(extra.input);
    validateCreate(payload);
    const idempotencyKey = typeof suppliedKey === "string" ? suppliedKey : randomUUID();
    await confirmSensitiveWrite(
      { method: "POST", path: "/v1/accounts", workspaceId, payload, idempotencyKey },
      extra.yes === true,
    );
    // Server authorization remains authoritative; --yes does not grant accounts:write.
    const account = await postJsonWorkspaceScoped<unknown>(
      baseUrl,
      "/v1/accounts",
      resolved.token,
      workspaceId,
      idempotencyKey,
      payload,
      { timeoutMs },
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
      error instanceof InputError ||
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
