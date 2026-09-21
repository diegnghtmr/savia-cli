import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cli = new URL("../../dist/cli.mjs", import.meta.url);

// Every test gets its own SAVIA_CONFIG_DIR under the OS tmpdir so the suite
// never reads or writes the real home directory. baseEnv() strips
// XDG_CONFIG_HOME/HOME/APPDATA inherited from the host so a test that wants
// to exercise the fallback path composition controls those precisely.
function baseEnv() {
  const env = { ...process.env };
  for (const key of ["XDG_CONFIG_HOME", "HOME", "APPDATA"]) delete env[key];
  return env;
}

function run(args, env = {}) {
  return spawnSync(process.execPath, [cli.pathname, ...args], { encoding: "utf8", env: { ...baseEnv(), ...env } });
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "savia-config-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("config:path-uses-savia-config-dir-override", () =>
  withTempDir((dir) => {
    const result = run(["config", "path"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, `${join(dir, "config.json")}\n`, ""]);
  }));

test("config:path-uses-xdg-config-home-when-no-override", () =>
  withTempDir((dir) => {
    const result = run(["config", "path"], { XDG_CONFIG_HOME: dir });
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, `${join(dir, "savia", "config.json")}\n`, ""]);
  }));

test("config:path-falls-back-to-dot-config-under-home", () =>
  withTempDir((dir) => {
    const result = run(["config", "path"], { HOME: dir });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [0, `${join(dir, ".config", "savia", "config.json")}\n`, ""],
    );
  }));

test("config:get-unknown-key-is-rejected", () =>
  withTempDir((dir) => {
    const result = run(["config", "get", "bogus"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Error: unknown config key: bogus (expected one of: api_url, workspace_id, output)\n");
  }));

test("config:set-unknown-key-is-rejected", () =>
  withTempDir((dir) => {
    const result = run(["config", "set", "bogus", "value"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Error: unknown config key: bogus (expected one of: api_url, workspace_id, output)\n");
  }));

test("config:get-key-not-set-is-a-clear-error", () =>
  withTempDir((dir) => {
    const result = run(["config", "get", "api_url"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, "", "Error: api_url is not set.\n"]);
  }));

test("config:set-then-get-api-url-round-trips", () =>
  withTempDir((dir) => {
    const set = run(["config", "set", "api_url", "https://example.savia.internal"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([set.status, set.stdout, set.stderr], [0, "", ""]);
    const get = run(["config", "get", "api_url"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([get.status, get.stdout, get.stderr], [0, "https://example.savia.internal\n", ""]);
  }));

test("config:set-api-url-rejects-invalid-url", () =>
  withTempDir((dir) => {
    const result = run(["config", "set", "api_url", "not-a-url"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'Error: config api_url must be an absolute http(s) URL, got: "not-a-url"\n');
  }));

test("config:set-api-url-rejects-non-loopback-http", () =>
  withTempDir((dir) => {
    const result = run(["config", "set", "api_url", "http://example.com"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.equal(
      result.stderr,
      "Error: config api_url must use https unless the host is loopback, got: http://example.com/\n",
    );
  }));

test("config:set-api-url-accepts-bracketed-ipv6-loopback", () =>
  withTempDir((dir) => {
    const result = run(["config", "set", "api_url", "http://[::1]:4000"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, "", ""]);
  }));

test("config:set-workspace-id-rejects-non-uuid", () =>
  withTempDir((dir) => {
    const result = run(["config", "set", "workspace_id", "not-a-uuid"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'Error: workspace_id must be a UUID, got: "not-a-uuid"\n');
  }));

test("config:set-workspace-id-round-trips-and-lowercases", () =>
  withTempDir((dir) => {
    const uuid = "9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D";
    const set = run(["config", "set", "workspace_id", uuid], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([set.status, set.stdout, set.stderr], [0, "", ""]);
    const get = run(["config", "get", "workspace_id"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([get.status, get.stdout, get.stderr], [0, `${uuid.toLowerCase()}\n`, ""]);
  }));

test("config:set-output-rejects-invalid-value", () =>
  withTempDir((dir) => {
    const result = run(["config", "set", "output", "xyz"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, 'Error: output must be one of table|json|csv, got: "xyz"\n');
  }));

test("config:set-output-accepts-each-allowed-value", () =>
  withTempDir((dir) => {
    for (const value of ["table", "json", "csv"]) {
      const set = run(["config", "set", "output", value], { SAVIA_CONFIG_DIR: dir });
      assert.deepEqual([set.status, set.stdout, set.stderr], [0, "", ""], value);
      const get = run(["config", "get", "output"], { SAVIA_CONFIG_DIR: dir });
      assert.deepEqual([get.status, get.stdout, get.stderr], [0, `${value}\n`, ""], value);
    }
  }));

test("config:unset-removes-a-set-key", () =>
  withTempDir((dir) => {
    run(["config", "set", "api_url", "https://example.savia.internal"], { SAVIA_CONFIG_DIR: dir });
    const unset = run(["config", "unset", "api_url"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([unset.status, unset.stdout, unset.stderr], [0, "", ""]);
    const get = run(["config", "get", "api_url"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([get.status, get.stdout, get.stderr], [1, "", "Error: api_url is not set.\n"]);
  }));

test("config:unset-on-a-never-set-key-is-a-no-op", () =>
  withTempDir((dir) => {
    const unset = run(["config", "unset", "output"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([unset.status, unset.stdout, unset.stderr], [0, "", ""]);
    assert.equal(statSyncOrUndefined(join(dir, "config.json")), undefined);
  }));

function statSyncOrUndefined(path) {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

test("config:list-shows-only-stored-keys-in-canonical-order", () =>
  withTempDir((dir) => {
    run(["config", "set", "output", "csv"], { SAVIA_CONFIG_DIR: dir });
    run(["config", "set", "workspace_id", "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d"], { SAVIA_CONFIG_DIR: dir });
    const list = run(["config", "list"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual(
      [list.status, list.stdout, list.stderr],
      [0, "workspace_id=9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d\noutput=csv\n", ""],
    );
  }));

test("config:list-on-empty-store-prints-nothing", () =>
  withTempDir((dir) => {
    const list = run(["config", "list"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual([list.status, list.stdout, list.stderr], [0, "", ""]);
  }));

test("config:directory-and-file-get-restrictive-permissions", { skip: process.platform === "win32" }, () =>
  withTempDir((dir) => {
    const configDir = join(dir, "nested");
    run(["config", "set", "output", "table"], { SAVIA_CONFIG_DIR: configDir });
    assert.equal(statSync(configDir).mode & 0o777, 0o700);
    assert.equal(statSync(join(configDir, "config.json")).mode & 0o777, 0o600);
  }),
);

test("config:write-leaves-no-leftover-temp-files", () =>
  withTempDir((dir) => {
    run(["config", "set", "output", "table"], { SAVIA_CONFIG_DIR: dir });
    run(["config", "set", "output", "json"], { SAVIA_CONFIG_DIR: dir });
    assert.deepEqual(readdirSync(dir), ["config.json"]);
  }));

test("config:refuses-group-writable-config-file", { skip: process.platform === "win32" }, () =>
  withTempDir((dir) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "config.json"), JSON.stringify({ output: "table" }));
    chmodSync(join(dir, "config.json"), 0o640);
    const result = run(["config", "get", "output"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, new RegExp(`^Error: could not read config file at ${dir.replace(/[/\\]/g, "\\$&")}`));
    assert.match(result.stderr, /group or world access/);
  }),
);

test(
  "config:refuses-to-write-into-an-existing-world-readable-config-dir-without-narrowing-it",
  { skip: process.platform === "win32" },
  () =>
    withTempDir((dir) => {
      const configDir = join(dir, "shared");
      mkdirSync(configDir, { mode: 0o755 });
      const result = run(["config", "set", "output", "table"], { SAVIA_CONFIG_DIR: configDir });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /^Error: could not use config directory .+ allows group or world access/);
      // The old unconditional `chmod 0700` would have silently narrowed this
      // pre-existing directory; the fixed code must never touch its mode.
      assert.equal(statSync(configDir).mode & 0o777, 0o755);
    }),
);

test("config:an-existing-safe-config-dir-is-never-re-chmoded", { skip: process.platform === "win32" }, () =>
  withTempDir((dir) => {
    const configDir = join(dir, "pre-existing");
    mkdirSync(configDir, { mode: 0o700 });
    const result = run(["config", "set", "output", "table"], { SAVIA_CONFIG_DIR: configDir });
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(statSync(configDir).mode & 0o777, 0o700);
  }),
);

test("config:corrupt-json-file-names-the-path-without-echoing-content", () =>
  withTempDir((dir) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "config.json"), "{not json", { mode: 0o600 });
    const result = run(["config", "get", "output"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Error: could not read config file at .+: invalid JSON\n$/);
    assert.equal(result.stderr.includes("{not json"), false);
  }));

test("config:unknown-key-in-file-is-treated-as-corrupt", () =>
  withTempDir((dir) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "config.json"), JSON.stringify({ bogus: "x" }), { mode: 0o600 });
    const result = run(["config", "list"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /^Error: could not read config file at .+: unknown config key: bogus \(expected one of: api_url, workspace_id, output\)\n$/,
    );
  }));

test("config:invalid-value-in-file-is-treated-as-corrupt", () =>
  withTempDir((dir) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "config.json"), JSON.stringify({ output: "xyz" }), { mode: 0o600 });
    const result = run(["config", "list"], { SAVIA_CONFIG_DIR: dir });
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /^Error: could not read config file at .+: output must be one of table\|json\|csv, got: "xyz"\n$/,
    );
  }));
