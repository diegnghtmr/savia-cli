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
  const dir = mkdtempSync(join(tmpdir(), "savia-workspace-list-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function seedCredential(dir, apiUrl, credential = { token: TOKEN, expiresAt: "2999-01-01T00:00:00.000Z", scopes: [] }) {
  writeFileSync(join(dir, "credentials.json"), `${JSON.stringify({ [apiUrl]: credential })}\n`, { mode: 0o600 });
}

function seedConfig(dir, values) {
  writeFileSync(join(dir, "config.json"), `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
}

function run(args, env) {
  return runCliAsync(["workspace", ...args], { SAVIA_CREDENTIAL_STORE: "file", ...env });
}

test("workspace-list:table-output-marks-the-active-workspace", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A, WORKSPACE_B] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      seedConfig(dir, { workspace_id: WORKSPACE_B.id });
      const result = await run(["list"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      const lines = result.stdout.trim().split("\n");
      assert.match(lines[0], /^ID\s+NAME\s+ROLE\s+CURRENCY\s+ACTIVE$/);
      assert.match(lines[1], new RegExp(`^${WORKSPACE_A.id}\\s+Personal\\s+owner\\s+COP\\s*$`));
      assert.match(lines[2], new RegExp(`^${WORKSPACE_B.id}\\s+Family\\s+administrator\\s+USD\\s+\\*$`));
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-list:--output-json-prints-the-raw-api-items-unformatted", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run(["list", "--output", "json"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout), [WORKSPACE_A]);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-list:--output-csv-quotes-per-rfc-4180", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run(["list", "--output", "csv"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      const lines = result.stdout.split("\n");
      assert.equal(lines[0], "ID,NAME,ROLE,CURRENCY,ACTIVE");
      assert.equal(lines[1], `${WORKSPACE_A.id},Personal,owner,COP,`);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-list:--quiet-prints-just-ids-one-per-line", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A, WORKSPACE_B] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run(["list", "--quiet"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.equal(result.stdout, `${WORKSPACE_A.id}\n${WORKSPACE_B.id}\n`);
      assert.equal(result.stderr, "");
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-list:without---all-prints-the-next-cursor-to-stderr-when-more-pages-exist", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A, WORKSPACE_B] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run(["list", "--limit", "1", "--quiet"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: fakeApi.baseUrl,
      });
      assert.equal(result.status, 0);
      assert.equal(result.stdout, `${WORKSPACE_A.id}\n`);
      assert.match(result.stderr, /next cursor: 1/);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-list:---all-follows-every-page", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A, WORKSPACE_B] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run(["list", "--limit", "1", "--all", "--quiet"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: fakeApi.baseUrl,
      });
      assert.equal(result.status, 0);
      assert.equal(result.stdout, `${WORKSPACE_A.id}\n${WORKSPACE_B.id}\n`);
      assert.equal(result.stderr, "");
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-list:--cursor-fetches-exactly-that-one-page", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(workspacesHandler({ token: TOKEN, workspaces: [WORKSPACE_A, WORKSPACE_B] }));
    try {
      seedCredential(dir, fakeApi.baseUrl);
      const result = await run(["list", "--limit", "1", "--cursor", "1", "--quiet"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: fakeApi.baseUrl,
      });
      assert.equal(result.status, 0);
      assert.equal(result.stdout, `${WORKSPACE_B.id}\n`);
    } finally {
      await fakeApi.close();
    }
  }));

test("workspace-list:not-authenticated-exits-3", () =>
  withTempDir(async (dir) => {
    const result = await run(["list"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 3);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /not logged in/);
  }));

test("workspace-list:unknown-flag-is-an-invocation-error-exit-2", () =>
  withTempDir(async (dir) => {
    const result = await run(["list", "--bogus"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /unknown flag: --bogus/);
  }));

test("workspace-list:extra-positional-argument-is-an-invocation-error-exit-2", () =>
  withTempDir(async (dir) => {
    const result = await run(["list", "extra"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 2);
  }));
