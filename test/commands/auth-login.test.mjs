import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deviceAuthHandler, startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync, spawnCli } from "../support/run-cli.mjs";

const DEVICE_CODE = "fake-device-code";
const TOKEN = `svt_${"a".repeat(43)}`;

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "savia-auth-login-"));
  try {
    return fn(dir);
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
            traceId: "x",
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

/** Runs `deviceAuthHandler` and, additionally, a fixed GET /v1/me for the "auth status sees the new token" test. */
function withMe(deviceHandler, meProfileHandler) {
  return (req, res) => {
    if (req.method === "GET" && req.url === "/v1/me") return meProfileHandler(req, res);
    return deviceHandler(req, res);
  };
}

/** Records each /v1/cli/device/authorize request body's `scopes`, ignoring the poll (fixed single-shot success). */
function scopeCapturingHandler(capturedScopes) {
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        capturedScopes.push(JSON.parse(raw).scopes);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            deviceCode: DEVICE_CODE,
            userCode: "ABCD2345",
            verificationUri: "https://example.savia.internal/device",
            expiresIn: 600,
            interval: 1,
          }),
        );
      });
      return;
    }
    if (req.method === "POST" && req.url === "/v1/cli/device/token") {
      req.on("data", () => {});
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ accessToken: TOKEN, tokenType: "Bearer", expiresIn: 2_592_000, scope: "accounts:read" }),
        );
      });
      return;
    }
    res.writeHead(404, { "content-type": "application/problem+json" });
    res.end(JSON.stringify({ type: "about:blank", title: "Not Found", status: 404, code: "not_found", traceId: "x" }));
  };
}

function run(dir, args, env = {}) {
  return runCliAsync(["auth", "login", ...args], {
    SAVIA_CONFIG_DIR: dir,
    SAVIA_CREDENTIAL_STORE: "file",
    SAVIA_AUTH_POLL_INTERVAL_MS: "5",
    ...env,
  });
}

test("auth-login:pending-then-success-stores-a-credential", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(
      deviceAuthHandler({ outcomes: ["pending", "pending", "success"], scope: "accounts:read transactions:read" }),
    );
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.match(result.stderr, /example\.savia\.internal\/device/);
      assert.match(result.stderr, /ABCD2345/);
      assert.match(result.stdout, /^status: logged in\n/);
      assert.match(result.stdout, /store: file \(unencrypted\)/);
      assert.match(result.stdout, /scopes: accounts:read transactions:read/);

      const credentials = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8"));
      assert.equal(credentials[fakeApi.baseUrl].token, TOKEN);
      assert.deepEqual(credentials[fakeApi.baseUrl].scopes, ["accounts:read", "transactions:read"]);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:slow-down-then-success", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(deviceAuthHandler({ outcomes: ["slow_down", "success"] }));
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /^status: logged in\n/);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:rate-limited-429-then-success", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(deviceAuthHandler({ outcomes: [{ rateLimited: 0 }, "success"] }));
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /^status: logged in\n/);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:denied-is-a-clear-error-with-a-distinct-exit-code", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(deviceAuthHandler({ outcomes: ["denied"] }));
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 4);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /denied/i);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:server-signaled-expiry-is-a-clear-error-with-a-distinct-exit-code", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(deviceAuthHandler({ outcomes: ["expired"] }));
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 5);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /expired/i);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:client-side-expiry-fallback-when-the-server-never-signals-it", () =>
  withTempDir(async (dir) => {
    // Mirrors today's real backend: every non-success poll is the exact same
    // flat "pending" response, indistinguishable from a still-pending
    // authorization. The CLI's own device-code expiry (expiresIn) is the only
    // thing that can ever stop this poll loop in that case.
    const fakeApi = await startFakeApi(deviceAuthHandler({ outcomes: ["pending"], expiresIn: 1 }));
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 5);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /expired/i);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:never-prints-the-device-code-or-the-access-token", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(deviceAuthHandler({ outcomes: ["pending", "success"] }));
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(`${result.stdout}${result.stderr}`.includes(DEVICE_CODE), false);
      assert.equal(`${result.stdout}${result.stderr}`.includes(TOKEN), false);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:invalid-scope-is-rejected-before-any-request", () =>
  withTempDir(async (dir) => {
    const result = await run(dir, ["--scope", "bogus:scope"], { SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /--scope must be one of/);
  }));

test("auth-login:unknown-flag-is-rejected", () =>
  withTempDir(async (dir) => {
    const result = await run(dir, ["--bogus"], { SAVIA_API_URL: "http://127.0.0.1:1" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown argument/);
  }));

test("auth-login:default-scopes-are-the-four-read-scopes", () =>
  withTempDir(async (dir) => {
    const capturedScopes = [];
    const fakeApi = await startFakeApi(scopeCapturingHandler(capturedScopes));
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.deepEqual(capturedScopes, [["accounts:read", "transactions:read", "budgets:read", "reports:read"]]);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:explicit-scope-flags-are-forwarded-in-order", () =>
  withTempDir(async (dir) => {
    const capturedScopes = [];
    const fakeApi = await startFakeApi(scopeCapturingHandler(capturedScopes));
    try {
      const result = await run(dir, ["--scope", "workspace:admin", "--scope", "budgets:write"], {
        SAVIA_API_URL: fakeApi.baseUrl,
      });
      assert.equal(result.status, 0);
      assert.deepEqual(capturedScopes, [["workspace:admin", "budgets:write"]]);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:sigint-cancels-cleanly-and-stores-nothing", () =>
  withTempDir(
    (dir) =>
      new Promise((resolve, reject) => {
        startFakeApi(deviceAuthHandler({ outcomes: ["pending"] }))
          .then((fakeApi) => {
            const child = spawnCli(["auth", "login"], {
              SAVIA_CONFIG_DIR: dir,
              SAVIA_CREDENTIAL_STORE: "file",
              SAVIA_AUTH_POLL_INTERVAL_MS: "20",
              SAVIA_API_URL: fakeApi.baseUrl,
            });
            let stderr = "";
            let sentInterrupt = false;
            child.stderr.on("data", (chunk) => {
              stderr += chunk;
              if (!sentInterrupt && stderr.includes("ABCD2345")) {
                sentInterrupt = true;
                child.kill("SIGINT");
              }
            });
            child.once("error", reject);
            child.once("close", async (status) => {
              await fakeApi.close();
              try {
                assert.equal(status, 130);
                assert.match(stderr, /[Cc]ancelled/);
                assert.equal(statSyncOrUndefined(join(dir, "credentials.json")), undefined);
                resolve();
              } catch (error) {
                reject(error);
              }
            });
          })
          .catch(reject);
      }),
  ));

test("auth-login:after-login-auth-status-sees-the-new-token", () =>
  withTempDir(async (dir) => {
    const profile = {
      id: "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      email: "user@example.com",
      displayName: "Ada Lovelace",
      locale: "es-CO",
      timezone: "America/Bogota",
      defaultCurrency: "COP",
    };
    const fakeApi = await startFakeApi(withMe(deviceAuthHandler({ outcomes: ["success"] }), meHandler(TOKEN, profile)));
    try {
      const login = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(login.status, 0);
      const status = await runCliAsync(["auth", "status"], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_CREDENTIAL_STORE: "file",
        SAVIA_API_URL: fakeApi.baseUrl,
      });
      assert.equal(status.status, 0);
      assert.match(status.stdout, /^status: authenticated\n/);
    } finally {
      await fakeApi.close();
    }
  }));

function statSyncOrUndefined(path) {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}
