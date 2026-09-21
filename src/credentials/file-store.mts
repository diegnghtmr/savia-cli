import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { type ConfigPathOptions, resolveConfigDir } from "../config/paths.mjs";
import { CredentialDirectoryError, CredentialReadError } from "./errors.mjs";
import type { CredentialStore } from "./store.mjs";
import { type StoredCredential, validateStoredCredential } from "./token.mjs";

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

// The file as parsed from disk, before per-entry validation: each entry is
// validated lazily (only when a caller actually reads that account), so one
// corrupt entry for another API URL can never block reading or deleting an
// unrelated, well-formed account (item 11).
type RawStoredCredentials = Record<string, unknown>;

function resolveCredentialsPath(options: ConfigPathOptions = {}): string {
  return join(resolveConfigDir(options), "credentials.json");
}

async function statOrUndefined(path: string) {
  try {
    return await stat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function describeReadFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "EACCES") return "permission denied";
  if (code === "EISDIR") return "is a directory";
  return error instanceof Error ? error.message : "could not be read";
}

/**
 * Validates one parsed JSON entry against the StoredCredential shape (the
 * single validator shared with every other CredentialStore backend), naming
 * the file and account in the thrown CredentialReadError -- an invalid token
 * format or expiresAt included, per ADR-0019 (a hand-edited or corrupted
 * credential must never be sent as a bearer credential or trusted as
 * unexpired).
 */
function validateEntry(path: string, account: string, value: unknown): StoredCredential {
  return validateStoredCredential(value, (reason) => {
    throw new CredentialReadError(path, `entry for ${account} ${reason}`);
  });
}

/** Reads and parses the file, without validating individual entries yet. */
async function readRawCredentialsFile(path: string): Promise<RawStoredCredentials> {
  const stats = await statOrUndefined(path);
  if (stats === undefined) return {};

  if (process.platform !== "win32" && (stats.mode & 0o077) !== 0) {
    throw new CredentialReadError(path, "file permissions allow group or world access (refusing to read for safety)");
  }

  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new CredentialReadError(path, describeReadFailure(error));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CredentialReadError(path, "invalid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CredentialReadError(path, "must be a JSON object");
  }

  return parsed as RawStoredCredentials;
}

/**
 * Ensures the credentials directory exists and is safe to write into.
 * Never narrows the permissions of a pre-existing directory -- it only
 * refuses to write into one that already allows group/world access -- and
 * wraps a permission failure while creating it (EPERM/EACCES) into
 * CredentialDirectoryError instead of letting a raw fs error surface
 * (mirrors src/config/store.mts's ensureConfigDir fix).
 */
async function ensureCredentialsDir(dir: string): Promise<void> {
  const existing = await statOrUndefined(dir);
  if (existing !== undefined) {
    if (process.platform !== "win32" && (existing.mode & 0o077) !== 0) {
      throw new CredentialDirectoryError(dir, "allows group or world access (refusing to write for safety)");
    }
    return;
  }
  try {
    await mkdir(dir, { recursive: true, mode: DIR_MODE });
    await chmod(dir, DIR_MODE);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      throw new CredentialDirectoryError(dir, (error as Error).message);
    }
    throw error;
  }
}

/**
 * Writes `values` atomically (temp file at 0600 in the same directory, then
 * a rename), identical in spirit to src/config/store.mts's writeConfigFile.
 * Kept as a separate implementation from that one (not a shared helper)
 * because the two files' atomic-write mechanics are coincidentally
 * identical today but serve independent, free-to-diverge schemas (config
 * values vs. credential records). `values` is intentionally the raw,
 * per-entry-unvalidated shape: a write only ever replaces or removes the
 * one account it targets, so every other account's entry is written back
 * exactly as read, valid or not (item 11).
 */
async function writeCredentialsFile(path: string, values: RawStoredCredentials): Promise<void> {
  const dir = dirname(path);
  await ensureCredentialsDir(dir);

  const tempPath = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(values, null, 2)}\n`, { mode: FILE_MODE });
    await chmod(tempPath, FILE_MODE);
    await rename(tempPath, path);
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
  await chmod(path, FILE_MODE);
}

/**
 * The fallback credential store (D4): an unencrypted `credentials.json`
 * file in the same directory as config.json, `0600`, atomic write. Used
 * either explicitly (`SAVIA_CREDENTIAL_STORE=file`) or automatically when
 * no OS keychain tool is available (src/credentials/resolve-store.mts warns
 * on that automatic path, never on an explicit one).
 */
export function createFileCredentialStore(options: ConfigPathOptions = {}): CredentialStore {
  const path = resolveCredentialsPath(options);
  return {
    name: "file (unencrypted)",
    async validate() {
      await ensureCredentialsDir(dirname(path));
      await readRawCredentialsFile(path);
    },
    async get(account) {
      const values = await readRawCredentialsFile(path);
      if (!(account in values)) return undefined;
      return validateEntry(path, account, values[account]);
    },
    async set(account, credential) {
      const values = await readRawCredentialsFile(path);
      await writeCredentialsFile(path, { ...values, [account]: credential });
    },
    async delete(account) {
      const values = await readRawCredentialsFile(path);
      if (!(account in values)) return;
      const { [account]: _removed, ...rest } = values;
      await writeCredentialsFile(path, rest);
    },
  };
}
