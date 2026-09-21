import type { ConfigPathOptions } from "../config/paths.mjs";
import { InvalidCredentialStoreOverrideError, KeychainUnavailableError } from "./errors.mjs";
import { createFileCredentialStore } from "./file-store.mjs";
import { createLinuxKeychainStore } from "./linux-keychain-store.mjs";
import { commandExistsOnPath } from "./path-lookup.mjs";
import type { CredentialStore } from "./store.mjs";
import { createWindowsKeychainStore } from "./windows-keychain-store.mjs";

export interface ResolveCredentialStoreOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  configPath?: ConfigPathOptions;
}

export interface ResolvedCredentialStore {
  store: CredentialStore;
  /**
   * Set only when the file backend was chosen automatically (no
   * SAVIA_CREDENTIAL_STORE override) because no OS keychain tool is
   * available. A caller that performs a write (set/delete) should surface
   * this once to stderr; a read-only caller (auth status) should not, so
   * checking status does not repeat the warning on every invocation.
   */
  fallbackWarning?: string;
}

/**
 * Resolves the credential store backend (D4). Precedence:
 * SAVIA_CREDENTIAL_STORE=file|keychain (explicit; "keychain" fails clearly
 * if this platform has no keychain backend) > platform auto-detection >
 * the file fallback.
 *
 * macOS has no keychain backend in this slice: `security
 * add-generic-password -w` reads its value from `/dev/tty` when omitted
 * (never stdin) and otherwise requires the secret as a literal argument,
 * which `ps` on the same machine can read -- both confirmed by real-world
 * bug reports (e.g. https://github.com/tnduyh5/agy-tools/issues/1 and
 * https://github.com/edouard-claude/penelope/issues/95). Per the brief,
 * macOS therefore always falls back to the file backend; see DESIGN NOTES
 * in the final report for the `security -i` batch-mode alternative
 * considered and deferred.
 */
export async function resolveCredentialStore(
  options: ResolveCredentialStoreOptions = {},
): Promise<ResolvedCredentialStore> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const override = env.SAVIA_CREDENTIAL_STORE;
  if (override !== undefined && override !== "file" && override !== "keychain") {
    throw new InvalidCredentialStoreOverrideError(override);
  }

  const fileStore = createFileCredentialStore(options.configPath);
  if (override === "file") return { store: fileStore };

  if (platform === "darwin") {
    if (override === "keychain") {
      throw new KeychainUnavailableError(
        "macOS Keychain support is not implemented (security add-generic-password cannot take a secret via stdin)",
      );
    }
    return { store: fileStore, fallbackWarning: "no macOS Keychain backend is available in this version" };
  }

  if (platform === "win32") {
    const available =
      (await commandExistsOnPath("powershell.exe", env)) ||
      (await commandExistsOnPath("pwsh.exe", env)) ||
      (await commandExistsOnPath("pwsh", env));
    if (available) return { store: createWindowsKeychainStore(env) };
    if (override === "keychain") throw new KeychainUnavailableError("PowerShell was not found on PATH");
    return { store: fileStore, fallbackWarning: "no PowerShell was found on PATH" };
  }

  // Linux, and any other platform: libsecret's secret-tool is the only
  // keychain tool this slice knows how to drive.
  const available = await commandExistsOnPath("secret-tool", env);
  if (available) return { store: createLinuxKeychainStore(env) };
  if (override === "keychain") throw new KeychainUnavailableError("secret-tool was not found on PATH");
  return { store: fileStore, fallbackWarning: "no secret-tool was found on PATH" };
}
