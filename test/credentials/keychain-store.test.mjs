import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { resolveCredentialStore } from "../../dist/credentials/resolve-store.mjs";
import { runCli } from "../support/run-cli.mjs";

// A fake PowerShell exercises the CLI-to-process status contract on Linux, not Win32 P/Invoke.
const simulateWindows = `--import=data:text/javascript,${encodeURIComponent(
  'Object.defineProperty(process, "platform", { value: "win32" });',
)}`;
for (const { label, status, diagnostic, helperStdout = "", expected } of [
  {
    label: "absent",
    status: 2,
    diagnostic: "",
    expected: [3, "not logged in or token expired — run 'savia auth login'."],
  },
  {
    label: "read-error",
    status: 1,
    diagnostic: "CredRead failed with error 5",
    expected: [1, "Windows Credential Manager get failed: exit 1: CredRead failed with error 5"],
  },
  {
    label: "process-error-with-absence-exit-code",
    status: 2,
    diagnostic: "PowerShell could not load the credential helper",
    expected: [1, "Windows Credential Manager get failed: exit 2: PowerShell could not load the credential helper"],
  },
  {
    label: "read-error-redacts-credential-in-diagnostic",
    status: 1,
    diagnostic: `CredRead failed with error 5\nsvt_${"z".repeat(43)}`,
    expected: [1, "Windows Credential Manager get failed: exit 1: CredRead failed with error 5"],
  },
  {
    label: "process-error-with-redacted-absence-exit-code",
    status: 2,
    diagnostic: `svt_${"z".repeat(43)}`,
    expected: [1, "Windows Credential Manager get failed: exit 2"],
  },
  {
    label: "process-error-with-stdout-only-diagnostic",
    status: 2,
    diagnostic: "",
    helperStdout: "WARNING: credential helper initialization failed",
    expected: [1, "Windows Credential Manager get failed: exit 2"],
  },
  {
    label: "silent-process-error",
    status: 1,
    diagnostic: "",
    expected: [1, "Windows Credential Manager get failed: exit 1"],
  },
]) {
  test(`windows-keychain-store:auth-status-${label}`, { skip: process.platform !== "linux" }, () => {
    const dir = mkdtempSync(join(tmpdir(), "savia-fake-powershell-"));
    try {
      writeFileSync(
        join(dir, "pwsh"),
        '#!/bin/sh\n[ "$SAVIA_CRED_ACTION" = delete ] && exit 0\n[ "$SAVIA_CRED_ACTION" = get ] || exit 99\nprintf "%s" "$FAKE_STDOUT"\nprintf "%s" "$FAKE_DIAGNOSTIC" >&2\nexit "$FAKE_STATUS"\n',
        { mode: 0o700 },
      );
      const env = {
        NODE_OPTIONS: simulateWindows,
        PATH: dir,
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: "http://127.0.0.1:1",
        SAVIA_CREDENTIAL_STORE: "keychain",
        SAVIA_TOKEN: undefined,
        FAKE_DIAGNOSTIC: diagnostic,
        FAKE_STDOUT: helperStdout,
        FAKE_STATUS: String(status),
      };
      const result = runCli(["auth", "status"], env);
      assert.deepEqual([result.status, result.stdout, result.stderr], [expected[0], "", `Error: ${expected[1]}\n`]);
      if (label === "absent" || label === "process-error-with-absence-exit-code") {
        const logout = runCli(["auth", "logout"], env);
        const wording = label === "absent" ? "Already logged out" : "Logged out";
        assert.deepEqual([logout.status, logout.stdout, logout.stderr], [0, `${wording} of http://127.0.0.1:1.\n`, ""]);
      }
      assert.deepEqual(readdirSync(dir), ["pwsh"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// T3 exception to this repo's black-box-spawn-the-CLI test style: there is
// no CLI verb yet that writes to the credential store (`savia auth login`
// is T4), so the only way to exercise a real keychain backend's "the
// secret only ever leaves this process via stdin, never argv" guarantee is
// to drive the store module directly. It still spawns a genuine, separate
// OS process for every store/lookup/clear call (a fake secret-tool script,
// found via PATH exactly like the real one would be) -- the property under
// test is a real process-boundary guarantee that stdout/exit-code alone
// cannot observe.
async function withFakeSecretToolOnPath(fn, { failingCommands = "" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "savia-fake-secret-tool-"));
  const logPath = join(dir, "log.ndjson");
  const statePath = join(dir, "state.json");
  const binPath = join(dir, "secret-tool");
  copyFileSync(new URL("../support/fake-secret-tool.mjs", import.meta.url), binPath);
  chmodSync(binPath, 0o755);
  const env = {
    ...process.env,
    PATH: `${dir}${delimiter}${process.env.PATH}`,
    FAKE_SECRET_TOOL_LOG: logPath,
    FAKE_SECRET_TOOL_STATE: statePath,
    FAKE_SECRET_TOOL_FAIL: failingCommands,
  };
  try {
    const readLog = () =>
      readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    return await fn({ env, readLog });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("linux-keychain-store:auto-detected-when-secret-tool-is-on-path", async () => {
  await withFakeSecretToolOnPath(async ({ env }) => {
    const resolved = await resolveCredentialStore({ env, platform: "linux" });
    assert.equal(resolved.store.name, "keychain (secret-tool)");
    assert.equal(resolved.fallbackWarning, undefined);
  });
});

test("linux-keychain-store:set-never-puts-the-token-in-argv-and-round-trips-through-get", async () => {
  await withFakeSecretToolOnPath(async ({ env, readLog }) => {
    const { store } = await resolveCredentialStore({ env, platform: "linux" });
    const account = "https://api.savia.app";
    const credential = {
      token: `svt_${"a".repeat(43)}`,
      expiresAt: "2999-01-01T00:00:00.000Z",
      scopes: ["transactions:read"],
    };

    await store.set(account, credential);

    const calls = readLog();
    const storeCall = calls.find((call) => call.argv[0] === "store");
    assert.ok(storeCall, "expected a `secret-tool store` invocation");
    assert.equal(storeCall.argv.join(" ").includes(credential.token), false, "token must never appear in argv");
    assert.equal(storeCall.argv.includes("service"), true);
    assert.equal(storeCall.argv.includes("savia-cli"), true);
    assert.equal(storeCall.argv.includes("account"), true);
    assert.equal(storeCall.argv.includes(account), true);
    assert.equal(JSON.parse(storeCall.stdin).token, credential.token, "token must be sent on stdin");

    const fetched = await store.get(account);
    assert.deepEqual(fetched, credential);
  });
});

test("linux-keychain-store:delete-is-idempotent-and-removes-the-account", async () => {
  await withFakeSecretToolOnPath(async ({ env }) => {
    const { store } = await resolveCredentialStore({ env, platform: "linux" });
    const account = "https://api.savia.app";
    const credential = { token: `svt_${"b".repeat(43)}`, expiresAt: "2999-01-01T00:00:00.000Z", scopes: [] };

    await store.set(account, credential);
    await store.delete(account);
    assert.equal(await store.get(account), undefined);

    await store.delete(account); // no-op the second time
    assert.equal(await store.get(account), undefined);
  });
});

// T3 corrective fix (item 1): `secret-tool clear` failing for a real reason
// (locked keyring, no D-Bus session, ...) must surface as a clear keychain
// error, never be swallowed into a false "logged out" success.
test("linux-keychain-store:delete-surfaces-a-genuine-keychain-failure", async () => {
  await withFakeSecretToolOnPath(
    async ({ env }) => {
      const { store } = await resolveCredentialStore({ env, platform: "linux" });
      await assert.rejects(store.delete("https://api.savia.app"), (error) => {
        assert.equal(error.name, "KeychainCommandError");
        assert.match(error.message, /secret-tool clear failed/);
        assert.match(error.message, /keyring is locked/);
        return true;
      });
    },
    { failingCommands: "clear" },
  );
});

// T3 corrective fix (item 2): a genuine `secret-tool lookup` failure must
// not be reported as "not stored" -- it has to surface as a clear error.
test("linux-keychain-store:get-surfaces-a-genuine-keychain-failure-rather-than-not-stored", async () => {
  await withFakeSecretToolOnPath(
    async ({ env }) => {
      const { store } = await resolveCredentialStore({ env, platform: "linux" });
      await assert.rejects(store.get("https://api.savia.app"), (error) => {
        assert.equal(error.name, "KeychainCommandError");
        assert.match(error.message, /secret-tool lookup failed/);
        assert.match(error.message, /keyring is locked/);
        return true;
      });
    },
    { failingCommands: "lookup" },
  );
});

// T3 corrective fix (item 2): a corrupt (unparsable/invalid-shape) stored
// record must surface as a clear error, not be treated as "not stored".
test("linux-keychain-store:get-surfaces-a-corrupt-stored-record", async () => {
  await withFakeSecretToolOnPath(async ({ env, readLog }) => {
    const { store } = await resolveCredentialStore({ env, platform: "linux" });
    // Seed the fake keyring directly with an invalid record (missing scopes)
    // by driving `secret-tool store` with malformed JSON on stdin.
    const { spawnSync } = await import("node:child_process");
    const binPath = `${env.PATH.split(":")[0]}/secret-tool`;
    spawnSync(binPath, ["store", "--label=x", "service", "savia-cli", "account", "https://api.savia.app"], {
      env,
      input: JSON.stringify({ token: `svt_${"c".repeat(43)}` }), // missing expiresAt/scopes
    });
    void readLog; // not needed here, kept for parity with the helper's shape
    await assert.rejects(store.get("https://api.savia.app"), (error) => {
      assert.equal(error.name, "KeychainCommandError");
      assert.match(error.message, /corrupt/);
      return true;
    });
  });
});

// T3 corrective fix (item 5): every keychain error, including a `store`
// failure, must be recognized as a clear keychain error, never fall through
// to "internal failure".
test("linux-keychain-store:set-surfaces-a-genuine-keychain-failure", async () => {
  await withFakeSecretToolOnPath(
    async ({ env }) => {
      const { store } = await resolveCredentialStore({ env, platform: "linux" });
      const credential = { token: `svt_${"d".repeat(43)}`, expiresAt: "2999-01-01T00:00:00.000Z", scopes: [] };
      await assert.rejects(store.set("https://api.savia.app", credential), (error) => {
        assert.equal(error.name, "KeychainCommandError");
        assert.match(error.message, /secret-tool store failed/);
        return true;
      });
    },
    { failingCommands: "store" },
  );
});
