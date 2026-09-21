import type { CommandResult } from "../command-result.mjs";
import {
  CredentialDirectoryError,
  CredentialReadError,
  InvalidCredentialStoreOverrideError,
  KeychainUnavailableError,
} from "../credentials/errors.mjs";
import { resolveCredentialStore } from "../credentials/resolve-store.mjs";
import { accountKeyFor } from "../credentials/store.mjs";
import { ConfigDirectoryError, ConfigReadError, getConfigValue } from "../config/store.mjs";
import { InvalidBaseUrlError, resolveEffectiveBaseUrl } from "../http/base-url.mjs";

function formatError(error: unknown): string {
  if (error instanceof InvalidBaseUrlError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigReadError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigDirectoryError) return `Error: ${error.message}\n`;
  if (error instanceof CredentialReadError) return `Error: ${error.message}\n`;
  if (error instanceof CredentialDirectoryError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidCredentialStoreOverrideError) return `Error: ${error.message}\n`;
  if (error instanceof KeychainUnavailableError) return `Error: ${error.message}\n`;
  return "Error: internal failure.\n";
}

/**
 * Removes the stored credential for the current API base URL (D4).
 * Idempotent: logging out when nothing is stored succeeds with a distinct
 * message rather than an error. There is no CLI-token revocation endpoint
 * in docs/savia-openapi.yaml today (only AI credentials, membership
 * invitations, and MCP grants have one) -- see DESIGN NOTES -- so this
 * command only ever deletes the local credential; a future slice that adds
 * a server-side CLI token revoke endpoint should call it here first and
 * continue with local deletion even if that call fails, per the brief.
 */
export async function runAuthLogout(): Promise<CommandResult> {
  try {
    const baseUrl = await resolveEffectiveBaseUrl(process.env, () => getConfigValue("api_url"));
    const account = accountKeyFor(baseUrl);
    const { store, fallbackWarning } = await resolveCredentialStore();
    const existing = await store.get(account);
    await store.delete(account);
    const stderr = fallbackWarning ? `Warning: ${fallbackWarning}; the token is stored unencrypted.\n` : "";
    const message = existing === undefined ? `Already logged out of ${account}.\n` : `Logged out of ${account}.\n`;
    return { stdout: message, stderr, exitCode: 0 };
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  }
}
