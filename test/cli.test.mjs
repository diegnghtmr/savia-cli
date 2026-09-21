import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const root = new URL("../", import.meta.url);
const cli = new URL("../dist/cli.mjs", import.meta.url);
const help =
  "Savia CLI\n\nUsage:\n  savia --help\n  savia --version\n  savia doctor\n  savia api ping\n\nCommands:\n  doctor    Show local runtime diagnostics.\n  api ping  Check API connectivity (GET /health).\n";
const invalid = "Error: invalid invocation.\nRun 'savia --help' for usage.\n";
const run = (args, options = {}) =>
  spawnSync(process.execPath, [cli.pathname, ...args], { encoding: "utf8", ...options });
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
  ])
    equal(args, [2, "", invalid]);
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
