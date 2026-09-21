import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  delayedHandler,
  healthyHandler,
  malformedHealthHandler,
  nonJsonHandler,
  problemHandler,
  startFakeApi,
} from "../support/fake-api.mjs";

const cli = new URL("../../dist/cli.mjs", import.meta.url);

// The fake API server lives in this same test process. `spawnSync` would
// block this process's event loop for the whole child lifetime, so the fake
// server could never accept the child's connection -- an async `spawn` is
// required here so both processes make progress concurrently.
// `env: { SAVIA_API_URL: undefined, ... }` lets a test explicitly unset a
// variable it might otherwise inherit; Node stringifies `undefined` env
// values to the literal "undefined" rather than dropping the key, so those
// keys are deleted here instead of being spread straight into the child.
function mergedEnv(env) {
  const merged = { ...process.env, ...env };
  for (const [key, value] of Object.entries(merged)) if (value === undefined) delete merged[key];
  return merged;
}

const run = (args, env = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli.pathname, ...args], { env: mergedEnv(env) });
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

test("api-ping:healthy-response", async () => {
  const fakeApi = await startFakeApi(healthyHandler);
  try {
    const result = await run(["api", "ping"], { SAVIA_API_URL: fakeApi.baseUrl });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^status: ok\ntime: .+\n$/);
  } finally {
    await fakeApi.close();
  }
});

test("api-ping:problem-json-error", async () => {
  const fakeApi = await startFakeApi(
    problemHandler(503, {
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      code: "service_unavailable",
      detail: "the database is unreachable",
      traceId: "trace-503",
    }),
  );
  try {
    const result = await run(["api", "ping"], { SAVIA_API_URL: fakeApi.baseUrl });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Error: Service Unavailable (service_unavailable): the database is unreachable\n");
  } finally {
    await fakeApi.close();
  }
});

test("api-ping:invalid-base-url", async () => {
  const result = await run(["api", "ping"], { SAVIA_API_URL: "not-a-url" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, 'Error: SAVIA_API_URL must be an absolute http(s) URL, got: "not-a-url"\n');
});

test("api-ping:refuses-non-https-non-loopback", async () => {
  const result = await run(["api", "ping"], { SAVIA_API_URL: "http://example.com" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    "Error: SAVIA_API_URL must use https unless the host is loopback, got: http://example.com/\n",
  );
});

test("api-ping:network-error-on-connection-refused", async () => {
  // Nothing is listening on this loopback port.
  const result = await run(["api", "ping"], { SAVIA_API_URL: "http://127.0.0.1:1" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^Error: could not reach the Savia API: .+\n$/);
});

test("api-ping:unexpected-non-json-response", async () => {
  const fakeApi = await startFakeApi(nonJsonHandler);
  try {
    const result = await run(["api", "ping"], { SAVIA_API_URL: fakeApi.baseUrl });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Error: the Savia API returned an unexpected response (status 200)\n");
  } finally {
    await fakeApi.close();
  }
});

test("api-ping:health-body-empty-object-is-unexpected", async () => {
  const fakeApi = await startFakeApi(malformedHealthHandler({}));
  try {
    const result = await run(["api", "ping"], { SAVIA_API_URL: fakeApi.baseUrl });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Error: the Savia API returned an unexpected response (status 200)\n");
  } finally {
    await fakeApi.close();
  }
});

test("api-ping:health-body-null-is-unexpected", async () => {
  const fakeApi = await startFakeApi(malformedHealthHandler(null));
  try {
    const result = await run(["api", "ping"], { SAVIA_API_URL: fakeApi.baseUrl });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Error: the Savia API returned an unexpected response (status 200)\n");
  } finally {
    await fakeApi.close();
  }
});

test("api-ping:health-body-bare-number-is-unexpected", async () => {
  const fakeApi = await startFakeApi(malformedHealthHandler(42));
  try {
    const result = await run(["api", "ping"], { SAVIA_API_URL: fakeApi.baseUrl });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Error: the Savia API returned an unexpected response (status 200)\n");
  } finally {
    await fakeApi.close();
  }
});

test("api-ping:health-body-wrong-status-value-is-unexpected", async () => {
  const fakeApi = await startFakeApi(malformedHealthHandler({ status: "degraded", time: new Date().toISOString() }));
  try {
    const result = await run(["api", "ping"], { SAVIA_API_URL: fakeApi.baseUrl });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Error: the Savia API returned an unexpected response (status 200)\n");
  } finally {
    await fakeApi.close();
  }
});

test("api-ping:ipv6-bracketed-loopback-accepted", async () => {
  const fakeApi = await startFakeApi(healthyHandler, "::1");
  try {
    const result = await run(["api", "ping"], { SAVIA_API_URL: fakeApi.baseUrl });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^status: ok\ntime: .+\n$/);
  } finally {
    await fakeApi.close();
  }
});

test("api-ping:timeout-env-out-of-range-rejected", async () => {
  for (const raw of ["0", "-100", "NaN", "abc", "999999999", "1.5"]) {
    const result = await run(["api", "ping"], { SAVIA_API_URL: "http://127.0.0.1:1", SAVIA_API_TIMEOUT_MS: raw });
    assert.equal(result.status, 1, raw);
    assert.equal(result.stdout, "", raw);
    assert.equal(
      result.stderr,
      `Error: SAVIA_API_TIMEOUT_MS must be an integer between 1 and 300000 (inclusive), got: ${JSON.stringify(raw)}\n`,
      raw,
    );
  }
});

test("api-ping:timeout-env-boundary-values-accepted", async () => {
  for (const raw of ["1", "300000"]) {
    const result = await run(["api", "ping"], { SAVIA_API_URL: "http://127.0.0.1:1", SAVIA_API_TIMEOUT_MS: raw });
    assert.equal(result.status, 1, raw);
    assert.doesNotMatch(result.stderr, /SAVIA_API_TIMEOUT_MS/, raw);
  }
});

test("api-ping:uses-configured-api-url-when-env-var-is-unset", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "savia-config-"));
  try {
    const fakeApi = await startFakeApi(healthyHandler);
    try {
      const set = await run(["config", "set", "api_url", fakeApi.baseUrl], { SAVIA_CONFIG_DIR: configDir });
      assert.equal(set.status, 0);
      const result = await run(["api", "ping"], { SAVIA_CONFIG_DIR: configDir, SAVIA_API_URL: undefined });
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.match(result.stdout, /^status: ok\ntime: .+\n$/);
    } finally {
      await fakeApi.close();
    }
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("api-ping:env-var-takes-precedence-over-configured-api-url", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "savia-config-"));
  try {
    const fakeApi = await startFakeApi(healthyHandler);
    try {
      // The configured value points nowhere; SAVIA_API_URL must win.
      const set = await run(["config", "set", "api_url", "https://configured.invalid"], {
        SAVIA_CONFIG_DIR: configDir,
      });
      assert.equal(set.status, 0);
      const result = await run(["api", "ping"], { SAVIA_CONFIG_DIR: configDir, SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /^status: ok\ntime: .+\n$/);
    } finally {
      await fakeApi.close();
    }
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("api-ping:corrupt-config-file-is-a-clear-error-not-internal-failure", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "savia-config-"));
  try {
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(configDir, "config.json"), "{not json", { mode: 0o600 });
    const result = await run(["api", "ping"], { SAVIA_CONFIG_DIR: configDir, SAVIA_API_URL: undefined });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Error: could not read config file at .+: invalid JSON\n$/);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("api-ping:times-out", async () => {
  const fakeApi = await startFakeApi(delayedHandler(200, healthyHandler));
  try {
    const result = await run(["api", "ping"], { SAVIA_API_URL: fakeApi.baseUrl, SAVIA_API_TIMEOUT_MS: "50" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Error: request to the Savia API timed out after 50ms\n");
  } finally {
    await fakeApi.close();
  }
});
