import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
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
 *
 * Returns the merged env alongside `hermeticDir` -- the auto-created temp
 * dir, or undefined when the caller supplied its own SAVIA_CONFIG_DIR -- so
 * every caller below can remove it once the child process is done with it
 * instead of leaking one fresh directory per hermetic invocation (item 7).
 */
function mergedEnv(env) {
  const merged = { ...process.env, ...env };
  let hermeticDir;
  if (merged.SAVIA_CONFIG_DIR === undefined) {
    hermeticDir = mkdtempSync(join(tmpdir(), "savia-cli-hermetic-"));
    merged.SAVIA_CONFIG_DIR = hermeticDir;
  }
  for (const [key, value] of Object.entries(merged)) if (value === undefined) delete merged[key];
  return { env: merged, hermeticDir };
}

function cleanupHermeticDir(hermeticDir) {
  if (hermeticDir === undefined) return;
  rmSync(hermeticDir, { recursive: true, force: true });
}

/** Runs the CLI synchronously against dist/cli.mjs, hermetically (see mergedEnv). */
export function runCli(args, env = {}) {
  const { env: childEnv, hermeticDir } = mergedEnv(env);
  try {
    return spawnSync(process.execPath, [cli.pathname, ...args], { encoding: "utf8", env: childEnv });
  } finally {
    cleanupHermeticDir(hermeticDir);
  }
}

/**
 * Runs the CLI asynchronously, hermetically (see mergedEnv). Required
 * whenever a fake API server lives in this same test process: `runCli`
 * (spawnSync) would block the event loop for the whole child lifetime, so
 * the fake server could never accept the child's connection.
 */
export function runCliAsync(args, env = {}) {
  const { env: childEnv, hermeticDir } = mergedEnv(env);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli.pathname, ...args], { env: childEnv });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", (error) => {
      cleanupHermeticDir(hermeticDir);
      reject(error);
    });
    child.once("close", (status) => {
      cleanupHermeticDir(hermeticDir);
      resolve({ status, stdout, stderr });
    });
  });
}

/** Spawns the CLI with a live handle instead of waiting for it to close -- used to send it signals (e.g. SIGINT). */
export function spawnCli(args, env = {}) {
  const { env: childEnv, hermeticDir } = mergedEnv(env);
  const child = spawn(process.execPath, [cli.pathname, ...args], { env: childEnv });
  child.once("close", () => cleanupHermeticDir(hermeticDir));
  return child;
}
