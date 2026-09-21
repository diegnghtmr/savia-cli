import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

async function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "savia-workspace-show-"));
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

function seedConfig(dir, values) {
  writeFileSync(join(dir, "config.json"), `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
}

function run(args, env) {
  return runCliAsync(["workspace", "show", ...args], { SAVIA_CREDENTIAL_STORE: "file", ...env });
}

test("workspace-show:shows-the-active-workspace-from-config-when-no-id-is-given", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      seedConfig(dir, { workspace_id: WORKSPACE_A.id });
      const result = await run([], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /Personal/);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-show:an-explicit-id-overrides-the-active-workspace", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A, WORKSPACE_B] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      seedConfig(dir, { workspace_id: WORKSPACE_A.id });
      const result = await run([WORKSPACE_B.id], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /Family/);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-show:no-active-workspace-and-no-id-is-a-clear-error", () =>
  withTempDir(async (dir) => {
    const result = await run([], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no active workspace — run 'savia workspace use <id>'/);
  }));

test("workspace-show:unknown-id-exits-7", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [] }));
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

test("workspace-show:extra-argument-is-an-invocation-error-exit-2", () =>
  withTempDir(async (dir) => {
    const result = await run(["a", "b"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 2);
  }));

test("workspace-show:--output-json-prints-the-raw-workspace-object", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      seedConfig(dir, { workspace_id: WORKSPACE_A.id });
      const result = await run(["--output", "json"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout), WORKSPACE_A);
    } finally {
      await fakeApi.close();
    }
  }));
