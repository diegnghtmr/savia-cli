import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { resolveCredentialStore } from "../../dist/credentials/resolve-store.mjs";

// T3 exception to this repo's black-box-spawn-the-CLI test style: there is
// no CLI verb yet that writes to the credential store (`savia auth login`
// is T4), so the only way to exercise a real keychain backend's "the
// secret only ever leaves this process via stdin, never argv" guarantee is
// to drive the store module directly. It still spawns a genuine, separate
// OS process for every store/lookup/clear call (a fake secret-tool script,
// found via PATH exactly like the real one would be) -- the property under
// test is a real process-boundary guarantee that stdout/exit-code alone
// cannot observe.
async function withFakeSecretToolOnPath(fn) {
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
