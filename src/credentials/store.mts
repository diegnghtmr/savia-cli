import type { StoredCredential } from "./token.mjs";

/**
 * A credential storage backend, keyed by API base URL so credentials for
 * different Savia environments (production, staging, a local dev server)
 * never collide (D4). `name` is a short, user-facing label for `savia auth
 * status` (e.g. "keychain (secret-tool)", "file (unencrypted)").
 */
export interface CredentialStore {
  readonly name: string;
  get(account: string): Promise<StoredCredential | undefined>;
  set(account: string, credential: StoredCredential): Promise<void>;
  delete(account: string): Promise<void>;
}

/**
 * The stable key credentials are stored under for a given API base URL:
 * its origin, so `https://api.savia.app/` and `https://api.savia.app` (or
 * any URL differing only by path/query/fragment) resolve to the same
 * account.
 */
export function accountKeyFor(baseUrl: URL): string {
  return baseUrl.origin;
}
