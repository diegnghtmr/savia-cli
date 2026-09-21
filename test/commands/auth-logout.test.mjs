import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cli = new URL("../../dist/cli.mjs", import.meta.url);

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "savia-credentials-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(args, env = {}) {
  return spawnSync(process.execPath, [cli.pathname, ...args], {
    encoding: "utf8",
    env: { ...process.env, SAVIA_CREDENTIAL_STORE: "file", ...env },
  });
}

test("auth-logout:no-stored-credential-is-idempotent", () =>
  withTempDir((dir) => {
    const result = run(["auth", "logout"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "https://example.savia.internal" });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [0, "Already logged out of https://example.savia.internal.\n", ""],
    );
  }));

test("auth-logout:removes-a-stored-credential", () =>
  withTempDir((dir) => {
    writeFileSync(
      join(dir, "credentials.json"),
      `${JSON.stringify({
        "https://example.savia.internal": {
          token: `svt_${"a".repeat(43)}`,
          expiresAt: "2999-01-01T00:00:00.000Z",
          scopes: ["transactions:read"],
        },
      })}\n`,
      { mode: 0o600 },
    );
    const result = run(["auth", "logout"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "https://example.savia.internal" });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [0, "Logged out of https://example.savia.internal.\n", ""],
    );
    const stored = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8"));
    assert.deepEqual(stored, {});
  }));

test("auth-logout:corrupt-credentials-file-is-a-clear-error", () =>
  withTempDir((dir) => {
    writeFileSync(join(dir, "credentials.json"), "{not json", { mode: 0o600 });
    const result = run(["auth", "logout"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "https://example.savia.internal" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Error: could not read credentials file at .+: invalid JSON\n$/);
  }));

test("auth-logout:invalid-credential-store-override-is-a-clear-error", () =>
  withTempDir((dir) => {
    const result = run(["auth", "logout"], {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: "https://example.savia.internal",
      SAVIA_CREDENTIAL_STORE: "bogus",
    });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [1, "", 'Error: SAVIA_CREDENTIAL_STORE must be one of keychain|file, got: "bogus"\n'],
    );
  }));

// T3 corrective fix (item 9): logout never writes a token, so the "stored
// unencrypted" fallback warning (truthful only for a write, landing with
// `savia auth login` in T4) must never print here, even when the file
// backend was chosen automatically.
test("auth-logout:falling-back-to-file-prints-no-unencrypted-storage-warning", () =>
  withTempDir((dir) => {
    const env = {
      ...process.env,
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: "https://example.savia.internal",
      PATH: "/does/not/exist",
    };
    delete env.SAVIA_CREDENTIAL_STORE;
    const result = spawnSync(process.execPath, [cli.pathname, "auth", "logout"], { encoding: "utf8", env });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [0, "Already logged out of https://example.savia.internal.\n", ""],
    );
  }));

test("auth-logout:env-api-url-ignores-an-unreadable-config-file", () =>
  withTempDir((dir) => {
    writeFileSync(join(dir, "config.json"), "{not json", { mode: 0o600 });
    const result = run(["auth", "logout"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "https://example.savia.internal" });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [0, "Already logged out of https://example.savia.internal.\n", ""],
    );
  }));

test("auth-logout:only-removes-the-current-api-url-account", () =>
  withTempDir((dir) => {
    writeFileSync(
      join(dir, "credentials.json"),
      `${JSON.stringify({
        "https://example.savia.internal": {
          token: `svt_${"a".repeat(43)}`,
          expiresAt: "2999-01-01T00:00:00.000Z",
          scopes: [],
        },
        "https://other.savia.internal": {
          token: `svt_${"b".repeat(43)}`,
          expiresAt: "2999-01-01T00:00:00.000Z",
          scopes: [],
        },
      })}\n`,
      { mode: 0o600 },
    );
    const result = run(["auth", "logout"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "https://example.savia.internal" });
    assert.equal(result.status, 0);
    const stored = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8"));
    assert.deepEqual(Object.keys(stored), ["https://other.savia.internal"]);
  }));

// T3 corrective fix (item 11): a corrupt entry for the *current* account
// must not block logging out of it -- deletion never needs the entry to be
// valid.
test("auth-logout:removes-a-corrupt-entry-for-the-current-account", () =>
  withTempDir((dir) => {
    writeFileSync(
      join(dir, "credentials.json"),
      `${JSON.stringify({
        "https://example.savia.internal": { token: "not-a-token", expiresAt: "bogus", scopes: "not-an-array" },
      })}\n`,
      { mode: 0o600 },
    );
    const result = run(["auth", "logout"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "https://example.savia.internal" });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [0, "Logged out of https://example.savia.internal.\n", ""],
    );
    const stored = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8"));
    assert.deepEqual(stored, {});
  }));

// T3 corrective fix (item 11): a corrupt entry for a *different* account
// must not block logging out of the current one.
test("auth-logout:removing-the-current-account-does-not-require-other-accounts-to-be-valid", () =>
  withTempDir((dir) => {
    writeFileSync(
      join(dir, "credentials.json"),
      `${JSON.stringify({
        "https://example.savia.internal": {
          token: `svt_${"a".repeat(43)}`,
          expiresAt: "2999-01-01T00:00:00.000Z",
          scopes: [],
        },
        "https://other.savia.internal": { token: "corrupt" },
      })}\n`,
      { mode: 0o600 },
    );
    const result = run(["auth", "logout"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "https://example.savia.internal" });
    assert.equal(result.status, 0);
    const stored = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8"));
    assert.deepEqual(Object.keys(stored), ["https://other.savia.internal"]);
  }));

// T3 corrective fix (item 5): a genuine keychain command failure (surfaced
// through the shared error formatter used by both auth-status and
// auth-logout) must never read as "internal failure".
test("auth-logout:genuine-keychain-failure-is-a-clear-error-not-internal-failure", () =>
  withTempDir((dir) => {
    const scriptDir = mkdtempSync(join(tmpdir(), "savia-fake-secret-tool-"));
    try {
      writeFileSync(join(scriptDir, "secret-tool"), "#!/bin/sh\necho 'simulated failure' >&2\nexit 1\n", {
        mode: 0o755,
      });
      const result = run(["auth", "logout"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: "https://example.savia.internal",
        SAVIA_CREDENTIAL_STORE: "keychain",
        PATH: scriptDir,
      });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "Error: secret-tool clear failed: exit 1: simulated failure\n");
    } finally {
      rmSync(scriptDir, { recursive: true, force: true });
    }
  }));
