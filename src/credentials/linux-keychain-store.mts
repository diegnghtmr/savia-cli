import { CommandNotFoundError, runProcess } from "./process-runner.mjs";
import type { CredentialStore } from "./store.mjs";
import { parseStoredCredential, type StoredCredential } from "./token.mjs";

const SERVICE_ATTRIBUTE = ["service", "savia-cli"] as const;

/**
 * The Linux keychain backend (D4): GNOME Keyring / libsecret via
 * `secret-tool`, driven with `child_process.spawn` argv arrays (never a
 * shell). Attributes are exactly `service=savia-cli account=<account>` per
 * the brief; secret-tool only stores one secret value per item, so the
 * whole StoredCredential record is serialized to JSON and that JSON is what
 * is written to secret-tool's stdin -- the account's expiresAt/scopes/
 * workspaceId travel encrypted inside the same keychain item as the token,
 * and, like the token, never touch argv.
 */
export function createLinuxKeychainStore(env: NodeJS.ProcessEnv): CredentialStore {
  return {
    name: "keychain (secret-tool)",
    async get(account) {
      const result = await runProcess("secret-tool", ["lookup", ...SERVICE_ATTRIBUTE, "account", account], { env });
      if (result.status !== 0) return undefined;
      const secret = result.stdout.replace(/\n$/, "");
      if (secret.length === 0) return undefined;
      let parsed: unknown;
      try {
        parsed = JSON.parse(secret);
      } catch {
        return undefined;
      }
      return parseStoredCredential(parsed);
    },
    async set(account, credential: StoredCredential) {
      const label = `Savia CLI token for ${account}`;
      const result = await runProcess(
        "secret-tool",
        ["store", `--label=${label}`, ...SERVICE_ATTRIBUTE, "account", account],
        { env, stdin: JSON.stringify(credential) },
      );
      if (result.status !== 0) {
        throw new Error(`secret-tool store failed (exit ${result.status}): ${result.stderr.trim()}`);
      }
    },
    async delete(account) {
      // `secret-tool clear` exits non-zero when nothing matches the given
      // attributes -- deletion must stay idempotent (auth logout), so that
      // outcome is not an error here.
      await runProcess("secret-tool", ["clear", ...SERVICE_ATTRIBUTE, "account", account], { env }).catch((error) => {
        if (error instanceof CommandNotFoundError) throw error;
      });
    },
  };
}
