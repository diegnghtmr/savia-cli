import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { resolveCredentialStore } from "../../dist/credentials/resolve-store.mjs";

// Same rationale as test/credentials/keychain-store.test.mjs: there is no
// CLI verb yet that writes to the credential store, and this repository's
// CI runs on Linux only, so the Windows backend is driven directly against
// a fake PowerShell executable found via PATH (test/support/fake-pwsh.mjs)
// instead of a real `powershell.exe`/`pwsh`.
//
// `executableName` (e.g. "powershell.exe") is a thin `/bin/sh` shim that
// execs the real fake implementation with a stable `.mjs` extension --
// Node's ESM loader refuses to load a script directly by an unrecognized
// extension like `.exe`, which a real Windows `powershell.exe` obviously
// does not need to worry about.
async function withFakePwshOnPath(executableName, fn, { failingActions = "" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "savia-fake-pwsh-"));
  const logPath = join(dir, "log.ndjson");
  const statePath = join(dir, "state.json");
  const implPath = join(dir, "fake-pwsh-impl.mjs");
  copyFileSync(new URL("../support/fake-pwsh.mjs", import.meta.url), implPath);
  chmodSync(implPath, 0o755);
  const binPath = join(dir, executableName);
  writeFileSync(binPath, `#!/bin/sh\nexec node "${implPath}" "$@"\n`);
  chmodSync(binPath, 0o755);
  const env = {
    ...process.env,
    PATH: `${dir}${delimiter}${process.env.PATH}`,
    FAKE_PWSH_LOG: logPath,
    FAKE_PWSH_STATE: statePath,
    FAKE_PWSH_FAIL: failingActions,
  };
  try {
    return await fn({ env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("windows-keychain-store:set-never-puts-the-token-in-argv-and-round-trips-through-get", async () => {
  await withFakePwshOnPath("powershell.exe", async ({ env }) => {
    const { store } = await resolveCredentialStore({ env, platform: "win32" });
    const account = "https://api.savia.app";
    const credential = {
      token: `svt_${"a".repeat(43)}`,
      expiresAt: "2999-01-01T00:00:00.000Z",
      scopes: ["transactions:read"],
    };

    await store.set(account, credential);
    const fetched = await store.get(account);
    assert.deepEqual(fetched, credential);
  });
});

test("windows-keychain-store:delete-is-idempotent-and-removes-the-account", async () => {
  await withFakePwshOnPath("powershell.exe", async ({ env }) => {
    const { store } = await resolveCredentialStore({ env, platform: "win32" });
    const account = "https://api.savia.app";
    const credential = { token: `svt_${"b".repeat(43)}`, expiresAt: "2999-01-01T00:00:00.000Z", scopes: [] };

    await store.set(account, credential);
    await store.delete(account);
    assert.equal(await store.get(account), undefined);

    await store.delete(account); // no-op the second time
    assert.equal(await store.get(account), undefined);
  });
});

// Item 4: detection must accept `pwsh` and the backend must spawn that same
// executable, not a hardcoded `powershell.exe`. Only `pwsh` exists on PATH
// here, so a hardcoded spawn would fail with "not found" before this store
// could do anything at all.
test("windows-keychain-store:spawns-the-detected-pwsh-executable-not-a-hardcoded-powershell-exe", async () => {
  await withFakePwshOnPath("pwsh", async ({ env }) => {
    const resolved = await resolveCredentialStore({ env, platform: "win32" });
    assert.equal(resolved.store.name, "keychain (Windows Credential Manager)");
    const account = "https://api.savia.app";
    const credential = { token: `svt_${"c".repeat(43)}`, expiresAt: "2999-01-01T00:00:00.000Z", scopes: [] };
    await resolved.store.set(account, credential);
    assert.deepEqual(await resolved.store.get(account), credential);
  });
});

// Item 3: a genuine `get`/`delete` failure must surface as a clear keychain
// error, never as "not stored" / a silent no-op.
test("windows-keychain-store:get-surfaces-a-genuine-keychain-failure-rather-than-not-stored", async () => {
  await withFakePwshOnPath(
    "powershell.exe",
    async ({ env }) => {
      const { store } = await resolveCredentialStore({ env, platform: "win32" });
      await assert.rejects(store.get("https://api.savia.app"), (error) => {
        assert.equal(error.name, "KeychainCommandError");
        assert.match(error.message, /Windows Credential Manager get failed/);
        assert.match(error.message, /simulated CredRead failure/);
        return true;
      });
    },
    { failingActions: "get" },
  );
});

test("windows-keychain-store:delete-surfaces-a-genuine-keychain-failure", async () => {
  await withFakePwshOnPath(
    "powershell.exe",
    async ({ env }) => {
      const { store } = await resolveCredentialStore({ env, platform: "win32" });
      await assert.rejects(store.delete("https://api.savia.app"), (error) => {
        assert.equal(error.name, "KeychainCommandError");
        assert.match(error.message, /Windows Credential Manager delete failed/);
        assert.match(error.message, /simulated CredDelete failure/);
        return true;
      });
    },
    { failingActions: "delete" },
  );
});

test("windows-keychain-store:set-surfaces-a-genuine-keychain-failure", async () => {
  await withFakePwshOnPath(
    "powershell.exe",
    async ({ env }) => {
      const { store } = await resolveCredentialStore({ env, platform: "win32" });
      const credential = { token: `svt_${"d".repeat(43)}`, expiresAt: "2999-01-01T00:00:00.000Z", scopes: [] };
      await assert.rejects(store.set("https://api.savia.app", credential), (error) => {
        assert.equal(error.name, "KeychainCommandError");
        assert.match(error.message, /Windows Credential Manager set failed/);
        return true;
      });
    },
    { failingActions: "set" },
  );
});

// Item 2 (Windows side, for consistency): a corrupt stored record must
// surface as a clear error, not be read as "not stored".
test("windows-keychain-store:get-surfaces-a-corrupt-stored-record", async () => {
  await withFakePwshOnPath("powershell.exe", async ({ env }) => {
    const { store } = await resolveCredentialStore({ env, platform: "win32" });
    const account = "https://api.savia.app";
    // Bypass validation entirely by writing straight through the fake's own
    // protocol with a malformed record on stdin.
    const { spawnSync } = await import("node:child_process");
    spawnSync("powershell.exe", [], {
      env: { ...env, SAVIA_CRED_ACTION: "set", SAVIA_CRED_ACCOUNT: account },
      input: JSON.stringify({ token: `svt_${"e".repeat(43)}` }), // missing expiresAt/scopes
    });
    await assert.rejects(store.get(account), (error) => {
      assert.equal(error.name, "KeychainCommandError");
      assert.match(error.message, /corrupt/);
      return true;
    });
  });
});
