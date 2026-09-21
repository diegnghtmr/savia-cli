import type { CommandResult } from "../command-result.mjs";
import { resolveCredentialStore } from "../credentials/resolve-store.mjs";
import { accountKeyFor } from "../credentials/store.mjs";
import { getConfigValue } from "../config/store.mjs";
import { resolveBaseUrl } from "../http/base-url.mjs";
import { formatCliError } from "../http/format-error.mjs";

function formatError(error: unknown): string {
  return formatCliError(error) ?? "Error: internal failure.\n";
}

/**
 * Removes the stored credential for the current API base URL (D4).
 * Idempotent: logging out when nothing is stored succeeds with a distinct
 * message rather than an error. There is no CLI-token revocation endpoint
 * in docs/savia-openapi.yaml today (only AI credentials, membership
 * invitations, and MCP grants have one), so this command only ever deletes
 * the local credential; a later slice that adds a server-side CLI token
 * revoke endpoint should call it here first and still continue with local
 * deletion even if that call fails, so a user is never left holding a token
 * whose local record cannot be cleared.
 */
export async function runAuthLogout(): Promise<CommandResult> {
  try {
    const configuredBaseUrl = await getConfigValue("api_url");
    const baseUrl = resolveBaseUrl({ env: process.env, configuredBaseUrl });
    const account = accountKeyFor(baseUrl);
    const { store } = await resolveCredentialStore();
    // Reading first only decides which message to print ("already" vs.
    // "logged out"); a corrupt stored entry must never block deleting it
    // (item 11), so a read failure here is treated as "something was
    // stored" and deletion still proceeds -- delete() below still surfaces
    // a genuine failure (a whole-file read error, or a real keychain
    // command failure) on its own.
    let existed: boolean;
    try {
      existed = (await store.get(account)) !== undefined;
    } catch {
      existed = true;
    }
    await store.delete(account);
    // Never the fallback-storage warning here (item 9): logout only ever
    // deletes, it never writes a token, so "the token is stored
    // unencrypted" would not be true of anything this command just did.
    // That warning belongs with the write path that will land in T4.
    const message = existed ? `Logged out of ${account}.\n` : `Already logged out of ${account}.\n`;
    return { stdout: message, stderr: "", exitCode: 0 };
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  }
}
