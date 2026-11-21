import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { workspacesHandler, startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const TOKEN = `svt_${"a".repeat(43)}`;
const WORKSPACE_A = {
  id: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  name: "Personal",
  kind: "personal",
  baseCurrency: "COP",
  role: "owner",
  createdAt: "2026-01-15T00:00:00.000Z",
  version: 1,
};
const WORKSPACE_B = {
  id: "0c9e4f2a-1111-4b22-9c33-abcdefabcdef",
  name: "Family",
  kind: "family",
  baseCurrency: "USD",
  role: "administrator",
  createdAt: "2026-02-20T00:00:00.000Z",
  version: 2,
};
const WORKSPACE_DUP = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Family",
  kind: "shared",
  baseCurrency: "EUR",
  role: "viewer",
  createdAt: "2026-03-01T00:00:00.000Z",
  version: 1,
};

async function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "savia-workspace-use-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function seedCredential(dir, apiUrl) {
  writeFileSync(
    join(dir, "credentials.json"),
    `${JSON.stringify({ [apiUrl]: { token: TOKEN, expiresAt: "2999-01-01T00:00:00.000Z", scopes: [] } })}\n`,
    { mode: 0o600 },
  );
}

function run(args, env) {
  return runCliAsync(["workspace", "use", ...args], { SAVIA_CREDENTIAL_STORE: "file", ...env });
}

test("workspace-use:resolves-by-id-verifies-it-and-stores-workspace-id", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A, WORKSPACE_B] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run([WORKSPACE_A.id], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /Personal/);
      const config = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
      assert.equal(config.workspace_id, WORKSPACE_A.id);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-use:resolves-by-exact-name", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A, WORKSPACE_B] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run(["Family"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      const config = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
      assert.equal(config.workspace_id, WORKSPACE_B.id);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-use:ambiguous-name-lists-every-match-and-does-not-store-anything", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_B, WORKSPACE_DUP] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const env = { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl };
      const seed = await runCliAsync(["config", "set", "workspace_id", WORKSPACE_A.id], env);
      assert.equal(seed.status, 0);
      const result = await run(["Family"], env);
      assert.deepEqual(
        [result.status, result.stdout, result.stderr],
        [
          1,
          "",
          `Error: ambiguous workspace name "Family", matches:\n  ${WORKSPACE_B.id}  Family\n  ${WORKSPACE_DUP.id}  Family\n`,
        ],
      );
      const stored = await runCliAsync(["config", "get", "workspace_id"], env);
      assert.deepEqual([stored.status, stored.stdout, stored.stderr], [0, `${WORKSPACE_A.id}\n`, ""]);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-use:unknown-name-is-not-found", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run(["Nope"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 7);
      assert.match(result.stderr, /no workspace named "Nope"/);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-use:unknown-id-is-not-found-exits-7", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run(["00000000-0000-4000-8000-000000000000"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: fakeApi.baseUrl,
      });
      assert.equal(result.status, 7);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-use:missing-argument-is-an-invocation-error-exit-2", () =>
  withTempDir(async (dir) => {
    const result = await run([], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 2);
  }));

test("workspace-use:--quiet-prints-just-the-stored-id", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run([WORKSPACE_A.id, "--quiet"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.equal(result.stdout, `${WORKSPACE_A.id}\n`);
    } finally {
      await fakeApi.close();
    }
  }));
