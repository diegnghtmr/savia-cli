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
  if (error instanceof ApiProblemError) return `Error: ${error.message}\n`;
  if (error instanceof RateLimitedError) {
    return `Error: the Savia API is rate limiting this client; retry after ${Math.ceil(error.retryAfterMs / 1000)}s.\n`;
  }
  if (error instanceof TimeoutError) return `Error: request to the Savia API ${error.message}\n`;
  if (error instanceof NetworkError) return `Error: could not reach the Savia API: ${error.message}\n`;
  if (error instanceof UnexpectedResponseError) return `Error: the Savia API returned an ${error.message}\n`;
  return undefined;
}
