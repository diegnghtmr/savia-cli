import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { runCli } from "./support/run-cli.mjs";

const root = new URL("../", import.meta.url);
const help =
  'Savia CLI\n\nUsage:\n  savia --help\n  savia --version\n  savia doctor\n  savia api ping\n  savia config get <key>\n  savia config set <key> <value>\n  savia config unset <key>\n  savia config list\n  savia config path\n  savia auth status\n  savia auth logout\n  savia auth login [--scope <scope>]...\n  savia workspace list [--cursor <c>] [--all] [--limit <n>] [--output table|json|csv] [--quiet]\n  savia workspace use <id|name> [--output table|json|csv] [--quiet]\n  savia workspace show [<id>] [--output table|json|csv] [--quiet]\n  savia account list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--status active|archived|closed] [--output table|json|csv] [--quiet]\n  savia account create --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia account update <id> --input <file> [--workspace <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia account close <id> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia transaction list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--account-id <uuid>] [--category-id <uuid>] [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--status draft|pending|confirmed|reconciled|voided] [--query <text>] [--output table|json|csv] [--quiet]\n  savia transaction add --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia transaction update <id> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia transaction void <id> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia transfer create --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia transfer exchange --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia budget show <uuid> [--workspace <uuid>] [--output table|json|csv] [--quiet]\n  savia budget allocate <uuid> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <raw>] [--yes] [--output table|json|csv] [--quiet]\n  savia fund contribute <uuid> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia report run --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]\n  savia report export --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]\n  savia forecast balance --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]\n  savia scenario run <scenarioId> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia import --file <path> [--format-hint csv|xlsx|qif|ofx|qfx] [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia receipt scan --file <path> [--processing savia|external_provider] [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia receipt show <uuid> [--workspace <uuid>] [--output table|json|csv] [--quiet]\n  savia ai provider list [--workspace <uuid>] [--output table|json|csv] [--quiet]\n  savia ai ask "<question>" [--conversation <uuid>] [--workspace <uuid>]\n  savia ai conversation list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--output table|json|csv] [--quiet]\n  savia mcp grant list [--cursor <c>] [--all] [--limit <1..200>] [--output table|json|csv] [--quiet]\n  savia mcp grant revoke <uuid> [--idempotency-key <uuid>] [--yes]\n\nCommands:\n  doctor         Show local runtime diagnostics.\n  api ping       Check API connectivity (GET /health).\n  config get     Print a stored config value.\n  config set     Store a config value.\n  config unset   Remove a stored config value.\n  config list    List stored config values.\n  config path    Print the config file path.\n  auth status    Show whether the CLI is authenticated.\n  auth logout    Remove the stored Savia CLI credential.\n  auth login     Log in via device authorization.\n  workspace list List workspaces the token can see.\n  workspace use  Set the active workspace by id or exact name.\n  workspace show Show the active (or given) workspace.\n  account list   List accounts in the selected workspace.\n  account create Create an account after preview and consent.\n  account update Update account metadata after preview and consent.\n  account close  Close an account after preview and consent.\n  transaction list List transactions in the selected workspace.\n  transaction add Add a transaction after preview and consent.\n  transaction update Update a transaction after preview and consent.\n  transaction void Void a transaction with a reason after preview and consent.\n  transfer create Create a transfer after preview and consent.\n  transfer exchange Exchange currencies after preview and consent.\n  budget show    Show a budget in the selected workspace.\n  budget allocate Write budget allocations after preview and consent.\n  fund contribute Contribute to a fund after preview and consent.\n  report run     Run a report after preview and consent.\n  report export  Create export job metadata after preview and consent.\n  forecast balance Create forecast job metadata after preview and consent.\n  scenario run   Run a scenario after preview and consent.\n  import         Upload a statement after preview and consent.\n  receipt scan   Upload a receipt for OCR after preview and consent.\n  receipt show   Show a receipt and its OCR result.\n  ai provider list List supported AI providers.\n  ai ask         Ask the Savia agent; approve actions in the web or mobile app.\n  ai conversation list List agent conversations in the selected workspace.\n  mcp grant list List MCP authorization grants.\n  mcp grant revoke Revoke an MCP grant after preview and consent.\n\nReport run options:\n  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.\n\nReport export options:\n  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.\n\nForecast balance options:\n  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.\n';
const invalid = "Error: invalid invocation.\nRun 'savia --help' for usage.\n";
const run = (args, options = {}) => runCli(args, options.env ?? {});
const equal = (args, expected, options) =>
  assert.deepEqual([run(args, options).status, run(args, options).stdout, run(args, options).stderr], expected);

test("process:help-bytes", () => equal(["--help"], [0, help, ""]));
test("process:version-bytes", () =>
  equal(
    ["--version"],
    [0, `savia ${JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version}\n`, ""],
  ));
test("process:doctor-bytes", () =>
  equal(
    ["doctor"],
    [0, `node: ${process.version}\nplatform: ${process.platform}\narch: ${process.arch}\nnetwork: disabled\n`, ""],
  ));
test("process:doctor-redaction", () => {
  const result = run(["doctor"], { env: { ...process.env, SECRET: "do-not-leak" } });
  assert.equal(`${result.stdout}${result.stderr}`.includes("do-not-leak"), false);
});
test("process:canonical-matrix", () => {
  for (const args of [["--help"], ["--version"], ["doctor"]]) assert.equal(run(args).status, 0);
});
test("process:invalid-generic-matrix", () => {
  for (const args of [
    [],
    ["-h"],
    ["-v"],
    ["unknown"],
    ["--unknown"],
    ["doctor", "extra"],
    ["--help", "extra"],
    ["unknown", "SECRET=do-not-leak"],
    ["api"],
    ["api", "unknown"],
    ["api", "ping", "extra"],
    ["config"],
    ["config", "unknown"],
    ["config", "get"],
    ["config", "get", "a", "extra"],
    ["config", "set", "a"],
    ["config", "set", "a", "b", "extra"],
    ["config", "unset"],
    ["config", "list", "extra"],
    ["config", "path", "extra"],
    ["auth"],
    ["auth", "unknown"],
    ["auth", "status", "extra"],
    ["auth", "logout", "extra"],
    ["account"],
    ["account", "unknown"],
    ["transfer"],
    ["transfer", "unknown"],
    ["budget"],
    ["budget", "unknown"],
    ["fund"],
    ["fund", "unknown"],
    ["fund", "list"],
    ["fund", "show"],
    ["fund", "create"],
    ["report"],
    ["report", "unknown"],
    ["report", "list"],
    ["report", "show"],
    ["report", "download"],
    ["forecast"],
    ["forecast", "unknown"],
    ["forecast", "show"],
    ["scenario"],
    ["scenario", "unknown"],
    ["scenario", "list"],
    ["scenario", "show"],
    ["scenario", "status"],
    ["scenario", "cancel"],
    ["scenario", "download"],
    ["transaction"],
    ["transaction", "unknown"],
  ])
    equal(args, [2, "", invalid]);
});
test("process:report-export-missing-input-is-command-local", () =>
  equal(["report", "export"], [2, "", "Error: --input <file> is required.\n"]));
test("process:forecast-balance-missing-input-is-command-local", () =>
  equal(["forecast", "balance"], [2, "", "Error: --input <file> is required.\n"]));
test("process:scenario-run-missing-id-is-command-local", () => {
  const result = run(["scenario", "run"]);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /invalid invocation/);
  assert.match(result.stderr, /scenarioId|UUID|argument|positional|required/i);
});
for (const args of [
  ["--input", "private-file"],
  ["--wait"],
  ["--if-match", "private-etag"],
  ["--assumptions", "{}"],
  ["--download"],
  ["--output-file", "private-file"],
  ["--poll-interval", "1"],
  ["--wait-timeout", "1"],
])
  test("process:scenario-run-unsupported-flag-is-command-local", () => {
    const result = run(["scenario", "run", "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d", ...args]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /invalid invocation/);
    assert.match(result.stderr, /flag|argument/i);
    assert.ok(!result.stderr.includes("private-file"));
    assert.ok(!result.stderr.includes("private-etag"));
  });

test("process:import-missing-file-is-command-local", () =>
  equal(["import"], [2, "", "Error: --file <path> is required.\n"]));
for (const flags of [
  ["--input", "private-file"],
  ["--wait"],
  ["--if-match", "private-etag"],
  ["--cursor", "private-cursor"],
  ["--all"],
  ["--commit"],
  ["--rollback"],
  ["--format-hint", "pdf"],
  ["--format-hint", "null"],
  ["--format-hint", "CSV"],
])
  test("process:import-unsupported-option-is-command-local", () => {
    const result = run(["import", "--file", "private-file", ...flags]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /invalid invocation/);
    assert.match(result.stderr, /flag|format|argument/i);
    for (const text of ["private-file", "private-etag", "private-cursor"]) assert.ok(!result.stderr.includes(text));
  });

test("process:internal-generic", () => {
  const fixture = mkdtempSync(join(tmpdir(), "savia-cli-"));
  try {
    cpSync(new URL("dist/", root), join(fixture, "dist"), { recursive: true });
    writeFileSync(join(fixture, "package.json"), "{");
    const result = spawnSync(process.execPath, [join(fixture, "dist/cli.mjs"), "--version"], { encoding: "utf8" });
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, "", "Error: internal failure.\n"]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
