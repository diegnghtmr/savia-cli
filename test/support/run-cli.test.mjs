import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { runCli, runCliAsync } from "./run-cli.mjs";

// Real path a config lookup would resolve to if a spawned test ever escaped
// to the developer's real home directory -- every assertion here proves the
// shared helper never lets that happen by default.
const realConfigDir = join(homedir(), ".config", "savia");

test("run-cli:defaults-savia-config-dir-to-a-fresh-temp-dir-when-omitted", () => {
  const first = runCli(["config", "path"]);
  const second = runCli(["config", "path"]);
  assert.equal(first.status, 0);
  assert.equal(second.status, 0);
  assert.equal(first.stdout.startsWith(tmpdir()), true);
  assert.equal(second.stdout.startsWith(tmpdir()), true);
  assert.notEqual(first.stdout, `${join(realConfigDir, "config.json")}\n`);
  // Fresh per call: two invocations that never named SAVIA_CONFIG_DIR must
  // never accidentally share (or write into) the same directory.
  assert.notEqual(first.stdout, second.stdout);
});

test("run-cli:respects-an-explicit-savia-config-dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "savia-run-cli-"));
  try {
    const result = runCli(["config", "path"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${join(dir, "config.json")}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run-cli-async:defaults-savia-config-dir-to-a-fresh-temp-dir-when-omitted", async () => {
  const result = await runCliAsync(["config", "path"]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout.startsWith(tmpdir()), true);
  assert.notEqual(result.stdout, `${join(realConfigDir, "config.json")}\n`);
});

test("run-cli-async:respects-an-explicit-savia-config-dir", async () => {
  const dir = mkdtempSync(join(tmpdir(), "savia-run-cli-"));
  try {
    const result = await runCliAsync(["config", "path"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${join(dir, "config.json")}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run-cli:cleans-up-the-hermetic-temp-dir-it-creates-after-the-process-closes", () => {
  const result = runCli(["config", "path"]);
  assert.equal(result.status, 0);
  const hermeticDir = dirname(result.stdout.trim());
  assert.equal(existsSync(hermeticDir), false);
});

test("run-cli-async:cleans-up-the-hermetic-temp-dir-it-creates-after-the-process-closes", async () => {
  const result = await runCliAsync(["config", "path"]);
  assert.equal(result.status, 0);
  const hermeticDir = dirname(result.stdout.trim());
  assert.equal(existsSync(hermeticDir), false);
});

test("run-cli:deletes-env-keys-explicitly-set-to-undefined", () => {
  // SAVIA_API_URL set to a loopback port nothing listens on: proves an
  // explicit `undefined` never leaks the literal string "undefined" into
  // the child's environment (Node would otherwise stringify it), while
  // never risking a real network call.
  const result = runCli(["api", "ping"], { SAVIA_API_URL: "http://127.0.0.1:1", SAVIA_CONFIG_DIR: undefined });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.includes("undefined"), false);
});
