import { getConfigValue } from "../config/store.mjs";
import { InvalidTokenError } from "./errors.mjs";
import { resolveCredentialStore } from "./resolve-store.mjs";
import { accountKeyFor } from "./store.mjs";
import { isValidCliToken, type StoredCredential } from "./token.mjs";

export interface ResolvedToken {
  token: string;
  storeName: string;
  credential?: StoredCredential;
}

/**
 * Resolves the token to use for an authenticated API call, per D4's
 * precedence: `SAVIA_TOKEN` (never persisted, always wins) beats a stored
 * credential for the current API base URL. Returns undefined when neither
 * is present. An invalid `SAVIA_TOKEN` throws InvalidTokenError directly
 * instead of a string sentinel every caller had to remember to check for.
 * Extracted from src/commands/auth-status.mts (T3/T4) so every authenticated
 * command -- `savia auth status` and, from this slice on, `savia workspace
 * list/use/show` -- shares the exact same resolution rule instead of
 * re-deriving it.
 */
export async function resolveApiToken(baseUrl: URL): Promise<ResolvedToken | undefined> {
  const envToken = process.env.SAVIA_TOKEN;
  if (envToken !== undefined) {
    if (!isValidCliToken(envToken)) throw new InvalidTokenError("SAVIA_TOKEN");
    return { token: envToken, storeName: "env (SAVIA_TOKEN)" };
  }

  const { store } = await resolveCredentialStore();
  const credential = await store.get(accountKeyFor(baseUrl));
  if (credential === undefined) return undefined;
  return { token: credential.token, storeName: store.name, credential };
}

/** True when `credential` exists and its `expiresAt` is in the past -- a stored token rejected without a network call. */
export function isCredentialExpired(credential: StoredCredential | undefined): boolean {
  return credential !== undefined && Date.parse(credential.expiresAt) <= Date.now();
}

/** Reads the config-stored `workspace_id`, the fallback every `--workspace <uuid>` override takes precedence over. */
export function getConfiguredWorkspaceId(): Promise<string | undefined> {
  return getConfigValue("workspace_id");
}
