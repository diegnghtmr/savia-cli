import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { resolveCredentialStore } from "../../dist/credentials/resolve-store.mjs";

// darwin and win32 are exercised here (platform injected) rather than
// through a spawned `dist/cli.mjs`, exactly like src/config/paths.mts's own
// `platform` option: this repository's CI only ever runs on Linux, so a
// real command spawn can never actually be running on those platforms.
// Detection and fallback logic is genuinely platform-agnostic (it only
// checks PATH), so injecting `platform` here still tests real code, not a
// mock -- only the OS-specific keychain tool it would go on to spawn
// (`security`, PowerShell) is out of reach in CI, which is what
// test/credentials/keychain-store.test.mjs and
// test/credentials/windows-keychain-store.test.mjs work around with a fake
// executable found via PATH instead.

function withEmptyPath(fn) {
  return fn({ ...process.env, PATH: "/does/not/exist" });
}

test("resolve-store:darwin-falls-back-to-file-with-a-warning-by-default", () =>
  withEmptyPath(async (env) => {
    const resolved = await resolveCredentialStore({ env, platform: "darwin" });
    assert.equal(resolved.store.name, "file (unencrypted)");
    assert.match(resolved.fallbackWarning, /no macOS Keychain backend/);
  }));

test("resolve-store:darwin-explicit-keychain-override-is-a-clear-error", () =>
  withEmptyPath(async (env) => {
    await assert.rejects(
      resolveCredentialStore({ env: { ...env, SAVIA_CREDENTIAL_STORE: "keychain" }, platform: "darwin" }),
      /no OS keychain is available: macOS Keychain support is not implemented/,
    );
  }));

test("resolve-store:win32-falls-back-to-file-with-a-warning-when-powershell-is-missing", () =>
  withEmptyPath(async (env) => {
    const resolved = await resolveCredentialStore({ env, platform: "win32" });
    assert.equal(resolved.store.name, "file (unencrypted)");
    assert.match(resolved.fallbackWarning, /no PowerShell was found on PATH/);
  }));

test("resolve-store:win32-explicit-keychain-override-without-powershell-is-a-clear-error", () =>
  withEmptyPath(async (env) => {
    await assert.rejects(
      resolveCredentialStore({ env: { ...env, SAVIA_CREDENTIAL_STORE: "keychain" }, platform: "win32" }),
      /no OS keychain is available: PowerShell was not found on PATH/,
    );
  }));

test("resolve-store:win32-auto-detects-powershell-when-present-on-path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "savia-fake-powershell-"));
  try {
    const binPath = join(dir, "powershell.exe");
    writeFileSync(binPath, "#!/usr/bin/env node\n");
    chmodSync(binPath, 0o755);
    const env = { ...process.env, PATH: `${dir}${delimiter}/does/not/exist` };
    const resolved = await resolveCredentialStore({ env, platform: "win32" });
    assert.equal(resolved.store.name, "keychain (Windows Credential Manager)");
    assert.equal(resolved.fallbackWarning, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolve-store:linux-falls-back-to-file-with-a-warning-when-secret-tool-is-missing", () =>
  withEmptyPath(async (env) => {
    const resolved = await resolveCredentialStore({ env, platform: "linux" });
    assert.equal(resolved.store.name, "file (unencrypted)");
    assert.match(resolved.fallbackWarning, /no secret-tool was found on PATH/);
  }));

test("resolve-store:linux-explicit-keychain-override-without-secret-tool-is-a-clear-error", () =>
  withEmptyPath(async (env) => {
    await assert.rejects(
      resolveCredentialStore({ env: { ...env, SAVIA_CREDENTIAL_STORE: "keychain" }, platform: "linux" }),
      /no OS keychain is available: secret-tool was not found on PATH/,
    );
  }));
