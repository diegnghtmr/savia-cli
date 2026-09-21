import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { runCliAsync as run } from "../support/run-cli.mjs";

// Root, not the effective UID a container may report; only an actual root
// process can read a file with permission bits removed, which would make
// the EACCES regression test below silently no-op instead of proving
// anything.
const isRoot = process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() === 0;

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
    // D5 (T5): the shared error formatter's exit-code table maps a 5xx
    // problem+json response to exit 10 (server error), and its stderr shape
    // is now `Error: <title>: <detail> (code <code>, trace <traceId>)`.
    assert.equal(result.status, 10);
    assert.equal(result.stdout, "");
    assert.equal(
      result.stderr,
      "Error: Service Unavailable: the database is unreachable (code service_unavailable, trace trace-503)\n",
    );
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

test("api-ping:ipv6-bracketed-loopback-accepted", async (t) => {
  // T2 advisory (R3-ipv6-loopback-rejected): a host without IPv6 enabled
  // (some CI containers, sandboxes) fails this bind with EADDRNOTAVAIL or
  // similar rather than exercising the behavior under test, which is the
  // CLI's own bracketed-IPv6 handling, not this host's networking stack.
  // Skip cleanly instead of failing the suite on an unrelated host limit.
  let fakeApi;
  try {
    fakeApi = await startFakeApi(healthyHandler, "::1");
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    if (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT" || code === "ENOTSUP" || code === "EPROTONOSUPPORT") {
      t.skip(`host cannot bind an IPv6 loopback socket (${code})`);
      return;
    }
    throw error;
  }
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

test("api-ping:env-set-ignores-an-unreadable-config-file", async () => {
  const configDir = mkdtempSync(join(tmpdir(), "savia-config-"));
  try {
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(configDir, "config.json"), "{not json", { mode: 0o600 });
    const fakeApi = await startFakeApi(healthyHandler);
    try {
      const result = await run(["api", "ping"], { SAVIA_CONFIG_DIR: configDir, SAVIA_API_URL: fakeApi.baseUrl });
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

test(
  "api-ping:unreadable-config-file-eacces-is-a-clear-error-not-internal-failure",
  { skip: process.platform === "win32" || isRoot },
  async () => {
    const configDir = mkdtempSync(join(tmpdir(), "savia-config-"));
    const configPath = join(configDir, "config.json");
    try {
      mkdirSync(configDir, { recursive: true, mode: 0o700 });
      writeFileSync(configPath, JSON.stringify({ api_url: "https://example.savia.internal" }), { mode: 0o600 });
      chmodSync(configPath, 0o000);
      const result = await run(["api", "ping"], { SAVIA_CONFIG_DIR: configDir, SAVIA_API_URL: undefined });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /^Error: could not read config file at .+: permission denied\n$/);
    } finally {
      chmodSync(configPath, 0o600);
      rmSync(configDir, { recursive: true, force: true });
    }
  },
);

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
