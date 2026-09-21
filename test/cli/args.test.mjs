import assert from "node:assert/strict";
import test from "node:test";
import { MissingFlagValueError, parseArgs, UnknownFlagError } from "../../dist/cli/args.mjs";

// This module is the tiny internal argument parser Part A (D5) introduces
// for `savia workspace ...` and every product command after it. It is
// exercised here directly (like test/credentials/process-runner.test.mjs)
// rather than through a spawned CLI, because no single command surface
// exhausts every combinator (repeatable flags, `--flag=value`, `--` end of
// options) on its own; test/commands/workspace-list.test.mjs and friends
// prove the real, wired-up black-box behavior end to end.

test("args:positionals-only", () => {
  assert.deepEqual(parseArgs(["workspace", "list"], {}), { positionals: ["workspace", "list"], flags: {} });
});

test("args:flag-with-separate-value", () => {
  assert.deepEqual(parseArgs(["list", "--cursor", "abc"], { cursor: { type: "string" } }), {
    positionals: ["list"],
    flags: { cursor: "abc" },
  });
});

test("args:flag-with-equals-value", () => {
  assert.deepEqual(parseArgs(["list", "--cursor=abc"], { cursor: { type: "string" } }), {
    positionals: ["list"],
    flags: { cursor: "abc" },
  });
});

test("args:boolean-flag-takes-no-value", () => {
  assert.deepEqual(parseArgs(["list", "--all", "extra"], { all: { type: "boolean" } }), {
    positionals: ["list", "extra"],
    flags: { all: true },
  });
});

test("args:boolean-flag-rejects-equals-value", () => {
  assert.throws(() => parseArgs(["--all=true"], { all: { type: "boolean" } }), UnknownFlagError);
});

test("args:repeatable-flag-collects-every-occurrence-in-order", () => {
  assert.deepEqual(
    parseArgs(["--scope", "a", "--scope", "b", "--scope=c"], { scope: { type: "string", repeatable: true } }),
    { positionals: [], flags: { scope: ["a", "b", "c"] } },
  );
});

test("args:non-repeatable-flag-keeps-only-the-last-occurrence", () => {
  assert.deepEqual(parseArgs(["--output", "table", "--output", "json"], { output: { type: "string" } }), {
    positionals: [],
    flags: { output: "json" },
  });
});

test("args:double-dash-ends-option-parsing", () => {
  assert.deepEqual(parseArgs(["list", "--", "--cursor", "abc"], { cursor: { type: "string" } }), {
    positionals: ["list", "--cursor", "abc"],
    flags: {},
  });
});

test("args:unknown-flag-names-itself-in-the-error", () => {
  assert.throws(
    () => parseArgs(["--bogus"], { cursor: { type: "string" } }),
    (error) => {
      assert.ok(error instanceof UnknownFlagError);
      assert.equal(error.message, "unknown flag: --bogus");
      return true;
    },
  );
});

test("args:equals-form-of-unknown-flag-still-names-only-the-flag", () => {
  assert.throws(
    () => parseArgs(["--bogus=1"], {}),
    (error) => {
      assert.equal(error.message, "unknown flag: --bogus");
      return true;
    },
  );
});

test("args:string-flag-missing-its-value-is-a-clear-error", () => {
  assert.throws(
    () => parseArgs(["--cursor"], { cursor: { type: "string" } }),
    (error) => {
      assert.ok(error instanceof MissingFlagValueError);
      assert.equal(error.message, "--cursor requires a value");
      return true;
    },
  );
});

test("args:single-dash-tokens-are-positionals-not-flags", () => {
  assert.deepEqual(parseArgs(["-h"], {}), { positionals: ["-h"], flags: {} });
});
