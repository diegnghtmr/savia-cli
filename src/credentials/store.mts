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
  /**
   * Validates that this store is actually usable, without persisting
   * anything. `savia auth login` (T4) calls this before device
   * authorization starts, so an unusable store (e.g. an unwritable
   * credentials directory, or an existing credentials file that fails
   * validation) fails before the user approves anything, rather than only
   * once the flow tries to store the resulting token. Optional: the
   * keychain backends have no separate "directory" concept to pre-flight,
   * and their get/set calls already surface a genuine tool failure on their
   * own, so they simply omit this method.
   */
  validate?(): Promise<void>;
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
