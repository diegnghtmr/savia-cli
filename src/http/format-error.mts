import { ConfigDirectoryError, ConfigReadError } from "../config/store.mjs";
import {
  CredentialDirectoryError,
  CredentialReadError,
  InvalidCredentialStoreOverrideError,
  InvalidTokenError,
  KeychainUnavailableError,
} from "../credentials/errors.mjs";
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
 * Formats every error type a networked, config- and credential-aware
 * command can throw into the single `Error: ...\n` stderr line every
 * command in this CLI uses. Shared by src/commands/api-ping.mts and
 * src/commands/auth-status.mts (T3) so a new networked command does not
 * have to re-list every branch; returns undefined for anything it does not
 * recognize so a caller can add its own branches (or fall back to the
 * generic "internal failure" message) before this.
 */
export function formatHttpError(error: unknown): string | undefined {
  if (error instanceof InvalidBaseUrlError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidTimeoutError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigReadError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigDirectoryError) return `Error: ${error.message}\n`;
  if (error instanceof CredentialReadError) return `Error: ${error.message}\n`;
  if (error instanceof CredentialDirectoryError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidCredentialStoreOverrideError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidTokenError) return `Error: ${error.message}\n`;
  if (error instanceof KeychainUnavailableError) return `Error: ${error.message}\n`;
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
