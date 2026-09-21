import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { delayedHandler, problemHandler, startFakeApi } from "../support/fake-api.mjs";

const cli = new URL("../../dist/cli.mjs", import.meta.url);
const TOKEN = `svt_${"a".repeat(43)}`;
const PROFILE = {
  id: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  email: "user@example.com",
  displayName: "Ada Lovelace",
  locale: "es-CO",
  timezone: "America/Bogota",
  defaultCurrency: "COP",
};

// `await`-ed even by synchronous callers: `fn` may be async (most tests here
// start a fake API server before touching the temp dir), and awaiting its
// result before `finally` runs is what stops the directory from being
// removed out from under a still-pending callback.
async function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "savia-credentials-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function meHandler(expectedToken, profile) {
  return (req, res) => {
    if (req.method === "GET" && req.url === "/v1/me") {
      if (req.headers.authorization !== `Bearer ${expectedToken}`) {
        res.writeHead(401, { "content-type": "application/problem+json" });
        res.end(
          JSON.stringify({
            type: "about:blank",
            title: "Unauthorized",
            status: 401,
            code: "unauthorized",
            traceId: "fake-trace-401",
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(profile));
      return;
    }
    res.writeHead(404, { "content-type": "application/problem+json" });
    res.end(JSON.stringify({ type: "about:blank", title: "Not Found", status: 404, code: "not_found", traceId: "x" }));
  };
}

function seedCredential(dir, apiUrl, credential) {
  writeFileSync(join(dir, "credentials.json"), `${JSON.stringify({ [apiUrl]: credential })}\n`, { mode: 0o600 });
}

function runSync(args, env = {}) {
  return spawnSync(process.execPath, [cli.pathname, ...args], {
    encoding: "utf8",
    env: { ...process.env, SAVIA_CREDENTIAL_STORE: "file", ...env },
  });
}

const runAsync = (args, env = {}) =>
  new Promise((resolve, reject) => {
    const merged = { ...process.env, SAVIA_CREDENTIAL_STORE: "file", ...env };
    for (const [key, value] of Object.entries(merged)) if (value === undefined) delete merged[key];
    const child = spawn(process.execPath, [cli.pathname, ...args], { env: merged });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (status) => resolve({ status, stdout, stderr }));
  });

test("auth-status:not-authenticated-when-nothing-is-stored", () =>
  withTempDir((dir) => {
    const result = runSync(["auth", "status"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [3, "", "Error: not logged in or token expired — run 'savia auth login'.\n"],
    );
  }));

test("auth-status:invalid-savia-token-format-is-rejected", () =>
  withTempDir((dir) => {
    const result = runSync(["auth", "status"], {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: "http://127.0.0.1:1",
      SAVIA_TOKEN: "not-a-token",
    });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [1, "", "Error: SAVIA_TOKEN is not a valid Savia CLI token\n"],
    );
  }));

test("auth-status:authenticated-via-savia-token-env-override", async () => {
  await withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(meHandler(TOKEN, PROFILE));
    try {
      const result = await runAsync(["auth", "status"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: fakeApi.baseUrl,
        SAVIA_TOKEN: TOKEN,
      });
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.equal(
        result.stdout,
        [
          "status: authenticated",
          "store: env (SAVIA_TOKEN)",
          `api_url: ${fakeApi.baseUrl}`,
          "user_id: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
          "email: user@example.com",
          "display_name: Ada Lovelace",
          "locale: es-CO",
          "timezone: America/Bogota",
          "default_currency: COP",
          "",
        ].join("\n"),
      );
    } finally {
      await fakeApi.close();
    }
  });
});

test("auth-status:env-token-takes-precedence-over-stored-credential", async () => {
  await withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(meHandler(TOKEN, PROFILE));
    try {
      seedCredential(dir, fakeApi.baseUrl, {
        token: `svt_${"b".repeat(43)}`,
        expiresAt: "2999-01-01T00:00:00.000Z",
        scopes: ["transactions:read"],
      });
      const result = await runAsync(["auth", "status"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: fakeApi.baseUrl,
        SAVIA_TOKEN: TOKEN,
      });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /^status: authenticated\nstore: env \(SAVIA_TOKEN\)\n/);
    } finally {
      await fakeApi.close();
    }
  });
});

test("auth-status:api-401-maps-to-not-authenticated-and-never-leaks-the-token", async () => {
  await withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(meHandler("some-other-token", PROFILE));
    try {
      const result = await runAsync(["auth", "status"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: fakeApi.baseUrl,
        SAVIA_TOKEN: TOKEN,
      });
      assert.deepEqual(
        [result.status, result.stdout, result.stderr],
        [3, "", "Error: not logged in or token expired — run 'savia auth login'.\n"],
      );
      assert.equal(result.stderr.includes(TOKEN), false);
      assert.equal(result.stdout.includes(TOKEN), false);
    } finally {
      await fakeApi.close();
    }
  });
});

test("auth-status:authenticated-via-stored-file-credential", async () => {
  await withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(meHandler(TOKEN, PROFILE));
    try {
      seedCredential(dir, fakeApi.baseUrl, {
        token: TOKEN,
        expiresAt: "2999-01-01T00:00:00.000Z",
        scopes: ["transactions:read", "accounts:read"],
        workspaceId: "1a1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      });
      const result = await runAsync(["auth", "status"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.equal(
        result.stdout,
        [
          "status: authenticated",
          "store: file (unencrypted)",
          `api_url: ${fakeApi.baseUrl}`,
          "expires_at: 2999-01-01T00:00:00.000Z",
          "scopes: transactions:read accounts:read",
          "workspace_id: 1a1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
          "user_id: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
          "email: user@example.com",
          "display_name: Ada Lovelace",
          "locale: es-CO",
          "timezone: America/Bogota",
          "default_currency: COP",
          "",
        ].join("\n"),
      );
    } finally {
      await fakeApi.close();
    }
  });
});

test("auth-status:locally-expired-credential-fails-without-a-network-call", async () => {
  await withTempDir(async (dir) => {
    seedCredential(dir, "http://127.0.0.1:1", {
      token: TOKEN,
      expiresAt: "2000-01-01T00:00:00.000Z",
      scopes: [],
    });
    const result = runSync(["auth", "status"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [3, "", "Error: your Savia CLI token expired — run 'savia auth login'.\n"],
    );
  });
});

test("auth-status:network-failure-is-a-generic-error-not-not-authenticated", async () => {
  await withTempDir(async (dir) => {
    seedCredential(dir, "http://127.0.0.1:1", {
      token: TOKEN,
      expiresAt: "2999-01-01T00:00:00.000Z",
      scopes: [],
    });
    const result = runSync(["auth", "status"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Error: could not reach the Savia API: .+\n$/);
  });
});

test("auth-status:server-error-response-maps-to-exit-10", async () => {
  await withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(
      problemHandler(503, {
        type: "about:blank",
        title: "Service Unavailable",
        status: 503,
        code: "service_unavailable",
        traceId: "trace-503",
      }),
    );
    try {
      seedCredential(dir, fakeApi.baseUrl, { token: TOKEN, expiresAt: "2999-01-01T00:00:00.000Z", scopes: [] });
      const result = await runAsync(["auth", "status"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      // D5 (T5): exit 10 (server error) and the new stderr shape, same as
      // test/commands/api-ping.test.mjs's equivalent case.
      assert.deepEqual(
        [result.status, result.stdout, result.stderr],
        [10, "", "Error: Service Unavailable (code service_unavailable, trace trace-503)\n"],
      );
    } finally {
      await fakeApi.close();
    }
  });
});

test("auth-status:env-api-url-and-env-token-ignore-an-unreadable-config-file", async () => {
  await withTempDir(async (dir) => {
    writeFileSync(join(dir, "config.json"), "{not json", { mode: 0o600 });
    const fakeApi = await startFakeApi(meHandler(TOKEN, PROFILE));
    try {
      const result = await runAsync(["auth", "status"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: fakeApi.baseUrl,
        SAVIA_TOKEN: TOKEN,
      });
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
    } finally {
      await fakeApi.close();
    }
  });
});

test("auth-status:corrupt-credentials-file-is-a-clear-error", () =>
  withTempDir((dir) => {
    writeFileSync(join(dir, "credentials.json"), "{not json", { mode: 0o600 });
    const result = runSync(["auth", "status"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Error: could not read credentials file at .+: invalid JSON\n$/);
  }));

test("auth-status:read-does-not-print-the-fallback-warning", () =>
  withTempDir((dir) => {
    const env = { ...process.env, SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1", PATH: "/does/not/exist" };
    delete env.SAVIA_CREDENTIAL_STORE;
    const result = spawnSync(process.execPath, [cli.pathname, "auth", "status"], { encoding: "utf8", env });
    assert.equal(result.status, 3);
    assert.equal(result.stderr, "Error: not logged in or token expired — run 'savia auth login'.\n");
  }));

// T3 corrective fix (item 7): a non-ISO-8601 expiresAt must be rejected as a
// corrupt credential at read time, never silently treated as "not expired"
// (Date.parse("not-a-date") is NaN, and NaN <= Date.now() is false).
test("auth-status:non-iso-8601-expires-at-is-a-clear-corrupt-credential-error", () =>
  withTempDir((dir) => {
    seedCredential(dir, "http://127.0.0.1:1", { token: TOKEN, expiresAt: "not-a-date", scopes: [] });
    const result = runSync(["auth", "status"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(
      result.stderr,
      /^Error: could not read credentials file at .+: entry for .+ has an invalid expiresAt\n$/,
    );
  }));

// T3 corrective fix (item 11): a corrupt entry for the current account is a
// clear error naming that account, distinct from the file being unreadable.
test("auth-status:corrupt-entry-for-the-current-account-is-a-clear-error", () =>
  withTempDir((dir) => {
    seedCredential(dir, "http://127.0.0.1:1", {
      token: "not-a-token",
      expiresAt: "2999-01-01T00:00:00.000Z",
      scopes: [],
    });
    const result = runSync(["auth", "status"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Error: could not read credentials file at .+: entry for .+ has an invalid token\n$/);
  }));

// T3 corrective fix (item 11): a corrupt entry for a *different* account must
// never block reading the current, well-formed account.
test("auth-status:another-accounts-corrupt-entry-does-not-block-reading-the-current-account", async () => {
  await withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(meHandler(TOKEN, PROFILE));
    try {
      writeFileSync(
        join(dir, "credentials.json"),
        `${JSON.stringify({
          [fakeApi.baseUrl]: { token: TOKEN, expiresAt: "2999-01-01T00:00:00.000Z", scopes: [] },
          "https://other.savia.internal": { token: "corrupt" },
        })}\n`,
        { mode: 0o600 },
      );
      const result = await runAsync(["auth", "status"], { SAVIA_CONFIG_DIR: dir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
    } finally {
      await fakeApi.close();
    }
  });
});

// T3 corrective fix (item 8): `savia auth status` must honor
// SAVIA_API_TIMEOUT_MS exactly like `api ping` does (shared resolver).
test("auth-status:timeout-env-out-of-range-rejected", async () => {
  await withTempDir(async (dir) => {
    for (const raw of ["0", "-100", "NaN", "abc", "999999999", "1.5"]) {
      const result = await runAsync(["auth", "status"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: "http://127.0.0.1:1",
        SAVIA_API_TIMEOUT_MS: raw,
        SAVIA_TOKEN: TOKEN,
      });
      assert.equal(result.status, 1, raw);
      assert.equal(result.stdout, "", raw);
      assert.equal(
        result.stderr,
        `Error: SAVIA_API_TIMEOUT_MS must be an integer between 1 and 300000 (inclusive), got: ${JSON.stringify(raw)}\n`,
        raw,
      );
    }
  });
});

test("auth-status:times-out", async () => {
  await withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(delayedHandler(200, meHandler(TOKEN, PROFILE)));
    try {
      const result = await runAsync(["auth", "status"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: fakeApi.baseUrl,
        SAVIA_API_TIMEOUT_MS: "50",
        SAVIA_TOKEN: TOKEN,
      });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "Error: request to the Savia API timed out after 50ms\n");
    } finally {
      await fakeApi.close();
    }
  });
});

// NOT a defect: src/http/base-url.mts already refuses non-loopback plain
// http. This proves `auth status` refuses it before any network call is
// made, so the token is never sent.
test("auth-status:refuses-non-loopback-plain-http-without-sending-the-token", () =>
  withTempDir((dir) => {
    const result = runSync(["auth", "status"], {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: "http://example.savia.internal",
      SAVIA_TOKEN: TOKEN,
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Error: SAVIA_API_URL must use https unless the host is loopback/);
    assert.equal(result.stderr.includes(TOKEN), false);
  }));
