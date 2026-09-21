import { KeychainCommandError } from "./errors.mjs";
import { runProcess } from "./process-runner.mjs";
import type { CredentialStore } from "./store.mjs";
import { parseStoredCredentialRecord, type StoredCredential } from "./token.mjs";

const SERVICE_ATTRIBUTE = ["service", "savia-cli"] as const;
const STORE_NAME = "secret-tool";

function fail(action: string, detail: string): never {
  throw new KeychainCommandError(STORE_NAME, action, detail);
}

function commandFailureDetail(status: number, stderr: string): string {
  const trimmed = stderr.trim();
  return trimmed.length > 0 ? `exit ${status}: ${trimmed}` : `exit ${status}`;
}

/**
 * The Linux keychain backend (D4): GNOME Keyring / libsecret via
 * `secret-tool`, driven with `child_process.spawn` argv arrays (never a
 * shell). Attributes are exactly `service=savia-cli account=<account>` --
 * the same pair a user would see running `secret-tool lookup` by hand.
 * secret-tool only stores one secret value per item, so the whole
 * StoredCredential record is serialized to JSON and that JSON is what is
 * written to secret-tool's stdin -- the account's expiresAt/scopes/
 * workspaceId travel encrypted inside the same keychain item as the token,
 * and, like the token, never touch argv.
 */
export function createLinuxKeychainStore(env: NodeJS.ProcessEnv): CredentialStore {
  return {
    name: "keychain (secret-tool)",
    async get(account) {
      const result = await runProcess("secret-tool", ["lookup", ...SERVICE_ATTRIBUTE, "account", account], { env });
      if (result.status !== 0) {
        // secret-tool exits non-zero both for its normal "no matching item"
        // outcome (silent, empty stderr) and for a genuine failure (locked
        // keyring, no D-Bus session, ...), which always writes to stderr.
        // Only the former means "not stored"; the latter must not be read
        // as "not logged in".
        if (result.stderr.trim().length === 0) return undefined;
        fail("lookup", commandFailureDetail(result.status, result.stderr));
      }
      const secret = result.stdout.replace(/\n$/, "");
      if (secret.length === 0) return undefined;
      return parseStoredCredentialRecord(secret, (reason) => fail("lookup", `stored record is corrupt (${reason})`));
    },
    async set(account, credential: StoredCredential) {
      const label = `Savia CLI token for ${account}`;
      const result = await runProcess(
        "secret-tool",
        ["store", `--label=${label}`, ...SERVICE_ATTRIBUTE, "account", account],
        { env, stdin: JSON.stringify(credential) },
      );
      if (result.status !== 0) fail("store", commandFailureDetail(result.status, result.stderr));
    },
    async delete(account) {
      const result = await runProcess("secret-tool", ["clear", ...SERVICE_ATTRIBUTE, "account", account], { env });
      // Real secret-tool exits 0 for `clear` whether or not a matching item
      // existed (removing an absent item is not itself an error), so
      // deletion stays idempotent (auth logout) without treating a genuine
      // failure the same way: only a non-zero exit here is one.
      if (result.status !== 0) fail("clear", commandFailureDetail(result.status, result.stderr));
    },
  };
}
