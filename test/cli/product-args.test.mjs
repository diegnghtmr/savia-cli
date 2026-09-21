import assert from "node:assert/strict";
import test from "node:test";
import { InvalidOutputFlagError, parseProductArgs } from "../../dist/cli/product-args.mjs";
import { UnknownFlagError } from "../../dist/cli/args.mjs";

// Direct unit coverage for the shared global-flag layer (D5: --output,
// --quiet, --workspace) every product command builds on; wired-up behavior
// is proven end to end by test/commands/workspace-list.test.mjs and
// friends, exactly like test/cli/args.test.mjs below it.

test("product-args:defaults-when-nothing-is-given", () => {
  assert.deepEqual(parseProductArgs([]), {
    positionals: [],
    global: { output: undefined, quiet: false, workspace: undefined },
    extra: {},
  });
});

test("product-args:reads-output-quiet-and-workspace", () => {
  const result = parseProductArgs(["list", "--output", "json", "--quiet", "--workspace", "abc"]);
  assert.deepEqual(result, {
    positionals: ["list"],
    global: { output: "json", quiet: true, workspace: "abc" },
    extra: {},
  });
});

test("product-args:rejects-an-invalid-output-value", () => {
  assert.throws(
    () => parseProductArgs(["--output", "xml"]),
    (error) => {
      assert.ok(error instanceof InvalidOutputFlagError);
      assert.match(error.message, /--output must be one of table\|json\|csv/);
      return true;
    },
  );
});

test("product-args:merges-caller-declared-extra-flags", () => {
  const result = parseProductArgs(["--cursor", "abc", "--all"], {
    cursor: { type: "string" },
    all: { type: "boolean" },
  });
  assert.deepEqual(result, {
    positionals: [],
    global: { output: undefined, quiet: false, workspace: undefined },
    extra: { cursor: "abc", all: true },
  });
});

test("product-args:unknown-flag-still-names-itself", () => {
  assert.throws(() => parseProductArgs(["--bogus"]), UnknownFlagError);
});
