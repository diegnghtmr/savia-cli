import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";
import { InvalidBaseUrlError } from "../http/base-url.mjs";
import {
  assertConfigKey,
  type ConfigKey,
  CONFIG_KEYS,
  InvalidConfigValueError,
  UnknownConfigKeyError,
  validateConfigValue,
} from "./schema.mjs";
import { type ConfigPathOptions, resolveConfigPath } from "./paths.mjs";

export type ConfigValues = Partial<Record<ConfigKey, string>>;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * A config file that could not be trusted: missing permissions safety,
 * invalid JSON, not an object, or a key/value that fails schema
 * validation. Always names the file path and never echoes the raw file
 * content, so a hand-edited file never leaks through an error message.
 */
export class ConfigReadError extends Error {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`could not read config file at ${path}: ${reason}`);
    this.name = "ConfigReadError";
    this.path = path;
  }
}

async function statOrUndefined(path: string) {
  try {
    return await stat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function reasonFor(error: unknown): string {
  if (error instanceof InvalidBaseUrlError) return error.message;
  if (error instanceof InvalidConfigValueError) return error.message;
  if (error instanceof UnknownConfigKeyError) return error.message;
  throw error;
}

function validateStoredRecord(path: string, record: Record<string, unknown>): ConfigValues {
  const values: ConfigValues = {};
  for (const [key, value] of Object.entries(record)) {
    try {
      assertConfigKey(key);
      if (typeof value !== "string") throw new ConfigReadError(path, `${key} must be a string`);
      values[key] = validateConfigValue(key, value);
    } catch (error) {
      if (error instanceof ConfigReadError) throw error;
      throw new ConfigReadError(path, reasonFor(error));
    }
  }
  return values;
}

/**
 * Reads and validates the config file, if any. Returns an empty object
 * when the file does not exist yet -- that is not corruption, just an
 * unconfigured CLI. Every other failure (unsafe permissions, invalid
 * JSON, a non-object body, an unknown key, or an invalid value) becomes a
 * ConfigReadError naming this exact path, per the "never internal
 * failure, never the raw file content" contract.
 */
export async function readConfigFile(options: ConfigPathOptions = {}): Promise<{ path: string; values: ConfigValues }> {
  const path = resolveConfigPath(options);
  const stats = await statOrUndefined(path);
  if (stats === undefined) return { path, values: {} };

  if (process.platform !== "win32" && (stats.mode & 0o077) !== 0) {
    throw new ConfigReadError(path, "file permissions allow group or world access (refusing to read for safety)");
  }

  const text = await readFile(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ConfigReadError(path, "invalid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ConfigReadError(path, "must be a JSON object");
  }

  return { path, values: validateStoredRecord(path, parsed as Record<string, unknown>) };
}

async function ensureConfigDir(path: string): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await chmod(dir, DIR_MODE);
}

/**
 * Writes `values` atomically: a temp file (mode 0600 from creation) in
 * the same directory, then a rename over the real path, so a reader never
 * observes a half-written file. Always ends with the directory at 0700
 * and the file at 0600 -- this can only ever narrow permissions relative
 * to a permissive umask, never widen them, since the temp file is created
 * with 0600 up front and re-chmodded after the rename regardless of what
 * was there before.
 */
export async function writeConfigFile(values: ConfigValues, options: ConfigPathOptions = {}): Promise<string> {
  const path = resolveConfigPath(options);
  await ensureConfigDir(path);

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
  return path;
}

export async function getConfigValue(key: ConfigKey, options: ConfigPathOptions = {}): Promise<string | undefined> {
  const { values } = await readConfigFile(options);
  return values[key];
}

export async function setConfigValue(key: ConfigKey, rawValue: string, options: ConfigPathOptions = {}): Promise<void> {
  const normalized = validateConfigValue(key, rawValue);
  const { values } = await readConfigFile(options);
  await writeConfigFile({ ...values, [key]: normalized }, options);
}

export async function unsetConfigValue(key: ConfigKey, options: ConfigPathOptions = {}): Promise<void> {
  const { values } = await readConfigFile(options);
  if (!(key in values)) return;
  const { [key]: _removed, ...rest } = values;
  await writeConfigFile(rest, options);
}

export async function listConfigValues(options: ConfigPathOptions = {}): Promise<ConfigValues> {
  const { values } = await readConfigFile(options);
  const ordered: ConfigValues = {};
  for (const key of CONFIG_KEYS) {
    if (values[key] !== undefined) ordered[key] = values[key];
  }
  return ordered;
}
