import type { CommandResult } from "../command-result.mjs";
import {
  ConfigDirectoryError,
  ConfigReadError,
  getConfigValue,
  listConfigValues,
  setConfigValue,
  unsetConfigValue,
} from "../config/store.mjs";
import { assertConfigKey, InvalidConfigValueError, UnknownConfigKeyError } from "../config/schema.mjs";
import { resolveConfigPath } from "../config/paths.mjs";
import { InvalidBaseUrlError } from "../http/base-url.mjs";

function ok(stdout: string): CommandResult {
  return { stdout, stderr: "", exitCode: 0 };
}

function formatError(error: unknown): string {
  if (error instanceof UnknownConfigKeyError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidConfigValueError) return `Error: ${error.message}\n`;
  if (error instanceof InvalidBaseUrlError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigReadError) return `Error: ${error.message}\n`;
  if (error instanceof ConfigDirectoryError) return `Error: ${error.message}\n`;
  return "Error: internal failure.\n";
}

export async function runConfigGet(key: string): Promise<CommandResult> {
  try {
    assertConfigKey(key);
    const value = await getConfigValue(key);
    if (value === undefined) return { stdout: "", stderr: `Error: ${key} is not set.\n`, exitCode: 1 };
    return ok(`${value}\n`);
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  }
}

export async function runConfigSet(key: string, value: string): Promise<CommandResult> {
  try {
    assertConfigKey(key);
    await setConfigValue(key, value);
    return ok("");
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  }
}

export async function runConfigUnset(key: string): Promise<CommandResult> {
  try {
    assertConfigKey(key);
    await unsetConfigValue(key);
    return ok("");
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  }
}

export async function runConfigList(): Promise<CommandResult> {
  try {
    const values = await listConfigValues();
    const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`);
    return ok(lines.join(""));
  } catch (error) {
    return { stdout: "", stderr: formatError(error), exitCode: 1 };
  }
}

export async function runConfigPath(): Promise<CommandResult> {
  return ok(`${resolveConfigPath()}\n`);
}
