import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = new URL("../../dist/cli.mjs", import.meta.url);

/**
 * Merges `env` over the current process environment for a spawned CLI
 * invocation and, unless the caller already named one, points
 * SAVIA_CONFIG_DIR at a fresh, disposable temp directory. This is what
 * keeps every spawned-CLI test hermetic: a test file that forgets to pass
 * SAVIA_CONFIG_DIR (or that inherits an unset one, e.g. via `SAVIA_CONFIG_DIR:
 * undefined` used to explicitly unset an inherited value) can otherwise
 * silently read or write the developer's real ~/.config/savia/config.json or
 * credentials.json. A fresh temp dir is created per call rather than shared,
 * so two invocations in the same test never accidentally see each other's
 * state through this default. Node stringifies an `undefined` env value to
 * the literal "undefined" instead of dropping the key, so every key
 * explicitly set to `undefined` is deleted here instead of being spread
 * straight into the child.
 */
function mergedEnv(env) {
  const merged = { ...process.env, ...env };
  if (merged.SAVIA_CONFIG_DIR === undefined) {
    merged.SAVIA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "savia-cli-hermetic-"));
  }
  for (const [key, value] of Object.entries(merged)) if (value === undefined) delete merged[key];
  return merged;
}

/** Runs the CLI synchronously against dist/cli.mjs, hermetically (see mergedEnv). */
export function runCli(args, env = {}) {
  return spawnSync(process.execPath, [cli.pathname, ...args], { encoding: "utf8", env: mergedEnv(env) });
}

/**
 * Runs the CLI asynchronously, hermetically (see mergedEnv). Required
 * whenever a fake API server lives in this same test process: `runCli`
 * (spawnSync) would block the event loop for the whole child lifetime, so
 * the fake server could never accept the child's connection.
 */
export function runCliAsync(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli.pathname, ...args], { env: mergedEnv(env) });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (status) => resolve({ status, stdout, stderr }));
  });
}

/** Spawns the CLI with a live handle instead of waiting for it to close -- used to send it signals (e.g. SIGINT). */
export function spawnCli(args, env = {}) {
  return spawn(process.execPath, [cli.pathname, ...args], { env: mergedEnv(env) });
}
