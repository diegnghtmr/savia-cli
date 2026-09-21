import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { type ConfigPathOptions, resolveConfigDir } from "../config/paths.mjs";
import { CredentialDirectoryError, CredentialReadError } from "./errors.mjs";
import type { CredentialStore } from "./store.mjs";
import { isValidCliToken, type StoredCredential } from "./token.mjs";

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

type StoredCredentials = Record<string, StoredCredential>;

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

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * Validates one parsed JSON entry against the StoredCredential shape,
 * throwing on the first field that does not match -- an invalid token
 * format included, per ADR-0019 (a hand-edited or corrupted token must
 * never be sent as a bearer credential).
 */
function validateEntry(path: string, account: string, value: unknown): StoredCredential {
  if (typeof value !== "object" || value === null) {
    throw new CredentialReadError(path, `entry for ${account} must be an object`);
  }
  const record = value as Record<string, unknown>;
  if (typeof record.token !== "string" || !isValidCliToken(record.token)) {
    throw new CredentialReadError(path, `entry for ${account} has an invalid token`);
  }
  if (typeof record.expiresAt !== "string" || record.expiresAt.length === 0) {
    throw new CredentialReadError(path, `entry for ${account} has an invalid expiresAt`);
  }
  if (!isStringArray(record.scopes)) {
    throw new CredentialReadError(path, `entry for ${account} has an invalid scopes list`);
  }
  if (record.workspaceId !== undefined && typeof record.workspaceId !== "string") {
    throw new CredentialReadError(path, `entry for ${account} has an invalid workspaceId`);
  }
  const credential: StoredCredential = {
    token: record.token,
    expiresAt: record.expiresAt,
    scopes: record.scopes,
  };
  if (record.workspaceId !== undefined) credential.workspaceId = record.workspaceId;
  return credential;
}

async function readCredentialsFile(path: string): Promise<StoredCredentials> {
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

  const values: StoredCredentials = {};
  for (const [account, value] of Object.entries(parsed as Record<string, unknown>)) {
    values[account] = validateEntry(path, account, value);
  }
  return values;
}

/**
 * Writes `values` atomically (temp file at 0600 in the same directory, then
 * a rename), identical in spirit to src/config/store.mts's writeConfigFile.
 * Kept as a separate implementation (not a shared helper) to keep this
 * slice's blast radius limited to new files only -- see DESIGN NOTES.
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
 * a rename), identical in spirit to src/config/store.mts's writeConfigFile,
 * including the same never-narrow-an-existing-directory fix (T4 review
 * finding, applied identically here since this path shares the exact same
 * bug -- see ensureCredentialsDir above and src/config/store.mts's
 * ensureConfigDir).
 */
async function writeCredentialsFile(path: string, values: StoredCredentials): Promise<void> {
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
    async get(account) {
      const values = await readCredentialsFile(path);
      return values[account];
    },
    async set(account, credential) {
      const values = await readCredentialsFile(path);
      await writeCredentialsFile(path, { ...values, [account]: credential });
    },
    async delete(account) {
      const values = await readCredentialsFile(path);
      if (!(account in values)) return;
      const { [account]: _removed, ...rest } = values;
      await writeCredentialsFile(path, rest);
    },
  };
}
