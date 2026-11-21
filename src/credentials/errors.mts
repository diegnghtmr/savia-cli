import { CLI_TOKEN_IN_TEXT_PATTERN } from "./token.mjs";

/**
 * A credentials file that could not be trusted: missing permissions safety,
 * invalid JSON, not an object, or an entry that fails schema validation.
 * Always names the file path and never echoes the raw file content or any
 * stored token, mirroring src/config/store.mts's ConfigReadError.
 */
export class CredentialReadError extends Error {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`could not read credentials file at ${path}: ${reason}`);
    this.name = "CredentialReadError";
    this.path = path;
  }
}

/**
 * The credentials directory could not be used safely: it already exists
 * with group- or world-accessible permissions (refused rather than
 * narrowed), or creating/securing it failed with a permission error
 * (EPERM/EACCES). Mirrors src/config/store.mts's ConfigDirectoryError for
 * the same reason: this is a directory, write-time concern, never a
 * corrupt credentials.json.
 */
export class CredentialDirectoryError extends Error {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`could not use credentials directory ${path}: ${reason}`);
    this.name = "CredentialDirectoryError";
    this.path = path;
  }
}

/** SAVIA_CREDENTIAL_STORE was set to something other than "keychain" or "file". */
export class InvalidCredentialStoreOverrideError extends Error {
  constructor(value: string) {
    super(`SAVIA_CREDENTIAL_STORE must be one of keychain|file, got: ${JSON.stringify(value)}`);
    this.name = "InvalidCredentialStoreOverrideError";
  }
}

/**
 * SAVIA_CREDENTIAL_STORE=keychain was requested but no OS keychain backend
 * is available on this platform: no secret-tool/PowerShell on PATH, or
 * running on macOS, whose `security` CLI cannot accept a secret without
 * exposing it via argv or reading it interactively from `/dev/tty`.
 */
export class KeychainUnavailableError extends Error {
  constructor(reason: string) {
    super(
      `no OS keychain is available: ${reason}. Set SAVIA_CREDENTIAL_STORE=file or unset it to fall back automatically.`,
    );
    this.name = "KeychainUnavailableError";
  }
}

/** SAVIA_TOKEN, or a stored credential's token field, is not a well-formed Savia CLI token. */
export class InvalidTokenError extends Error {
  constructor(sourceLabel: string) {
    super(`${sourceLabel} is not a valid Savia CLI token`);
    this.name = "InvalidTokenError";
  }
}

/**
 * An OS keychain command (`secret-tool` on Linux, the PowerShell script on
 * Windows) failed in a way that is not its normal, silent "no matching
 * item" outcome: a genuine tool failure (locked keyring, no D-Bus/PowerShell
 * session, ...) or a stored record that could not be parsed back into a
 * valid StoredCredential. Both must surface here rather than being read as
 * "not stored" -- the two are indistinguishable to a caller otherwise, and
 * only one of them means "not logged in". Use fromProcessFailure for raw
 * helper stderr; the constructor takes a safe detail from the caller.
 */
export class KeychainCommandError extends Error {
  constructor(store: string, action: string, detail: string) {
    super(`${store} ${action} failed: ${detail}`);
    this.name = "KeychainCommandError";
  }

  static fromProcessFailure(
    store: string,
    action: string,
    status: number,
    stderr: string,
    storedToken?: string,
  ): KeychainCommandError {
    const exit = `exit ${status}`;
    for (const line of stderr.split(/[\r\n\u2028\u2029]/)) {
      if (CLI_TOKEN_IN_TEXT_PATTERN.test(line) || (storedToken && line.includes(storedToken))) continue;
      const diagnostic = line.trim();
      if (diagnostic.length > 0) return new KeychainCommandError(store, action, `${exit}: ${diagnostic}`);
    }
    return new KeychainCommandError(store, action, exit);
  }
}
