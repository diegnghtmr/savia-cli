import { ConfigDirectoryError, ConfigReadError } from "../config/store.mjs";
import {
  CredentialDirectoryError,
  CredentialReadError,
  InvalidCredentialStoreOverrideError,
  InvalidTokenError,
  KeychainCommandError,
  KeychainUnavailableError,
} from "../credentials/errors.mjs";
import { CommandNotFoundError, ProcessTimeoutError } from "../credentials/process-runner.mjs";
import { InvalidBaseUrlError } from "./base-url.mjs";
import {
  ApiProblemError,
  NetworkError,
  NotAuthenticatedError,
  RateLimitedError,
  TimeoutError,
  UnexpectedResponseError,
} from "./errors.mjs";
import { InvalidTimeoutError } from "./timeout.mjs";

/**
 * Formats every error type a networked, config-, credential-, and
 * keychain-aware command can throw into the single `Error: ...\n` stderr
 * line every command in this CLI uses. Despite the name, it is not limited
 * to HTTP failures -- src/commands/auth-logout.mts (T3) has no network call
 * of its own but still throws credential/keychain errors, and the name
 * stuck from when this only covered src/commands/api-ping.mts. Shared so a
 * new command does not have to re-list every branch; returns undefined for
 * anything it does not recognize so a caller can add its own branches (or
 * fall back to the generic "internal failure" message) before this.
 */
export function formatCliError(error: unknown): string | undefined {
  if (error instanceof InvalidBaseUrlError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidTimeoutError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigReadError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigDirectoryError) return `Error: ${error.message}\n`;
  if (error instanceof CredentialReadError) return `Error: ${error.message}\n`;
  if (error instanceof CredentialDirectoryError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidCredentialStoreOverrideError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidTokenError) return `Error: ${error.message}\n`;
  if (error instanceof KeychainUnavailableError) return `Error: ${error.message}\n`;
  if (error instanceof KeychainCommandError) return `Error: ${error.message}\n`;
  if (error instanceof CommandNotFoundError) return `Error: ${error.message}\n`;
  if (error instanceof ProcessTimeoutError) return `Error: ${error.message}\n`;
  if (error instanceof NotAuthenticatedError) return `Error: ${error.message}\n`;
  if (error instanceof ApiProblemError) return formatApiProblem(error);
  if (error instanceof RateLimitedError) {
    return `Error: the Savia API is rate limiting this client; retry after ${Math.ceil(error.retryAfterMs / 1000)}s.\n`;
  }
  if (error instanceof TimeoutError) return `Error: request to the Savia API ${error.message}\n`;
  if (error instanceof NetworkError) return `Error: could not reach the Savia API: ${error.message}\n`;
  if (error instanceof UnexpectedResponseError) return `Error: the Savia API returned an ${error.message}\n`;
  return undefined;
}

/**
 * D5's stderr shape for a problem+json error: `Error: <title>: <detail>
 * (code <code>, trace <traceId>)`, with a 403's required scope appended
 * when the body named one (ApiProblemError.requiredScope, see
 * src/http/errors.mts's readRequiredScope). Supersedes the pre-D5 `Error:
 * <title> (<code>)[: <detail>]` shape every command used before the
 * output/exit-code layer landed.
 */
function formatApiProblem(error: ApiProblemError): string {
  const head = error.detail ? `${error.title}: ${error.detail}` : error.title;
  const scopeSuffix = error.requiredScope ? `, required scope ${error.requiredScope}` : "";
  return `Error: ${head} (code ${error.code}, trace ${error.traceId}${scopeSuffix})\n`;
}

/**
 * D5's extended exit-code table (6 forbidden, 7 not found, 8
 * conflict/validation, 9 rate limited, 10 server error), mapped from
 * problem+json status/code. Every command should use this instead of a
 * hardcoded `exitCode: 1` once it distinguishes networked failures, so the
 * table stays defined exactly once and identically across every command
 * (README documents it once, here too).
 */
export function exitCodeForError(error: unknown): number {
  if (error instanceof NotAuthenticatedError) return 3;
  if (error instanceof RateLimitedError) return 9;
  if (error instanceof ApiProblemError) {
    if (error.status === 403) return 6;
    if (error.status === 404) return 7;
    if (error.status === 409 || error.status === 412 || error.status === 422) return 8;
    if (error.status === 429) return 9;
    if (error.status >= 500) return 10;
  }
  return 1;
}
