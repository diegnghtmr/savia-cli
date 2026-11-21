import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { deviceAuthHandler, startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync, spawnCli } from "../support/run-cli.mjs";

const DEVICE_CODE = "fake-device-code";
const TOKEN = `svt_${"a".repeat(43)}`;

/**
 * Creates a fresh temp dir, awaits the (possibly async) callback with it,
 * then removes it. Must itself be async and await `fn`: a synchronous
 * version that merely called `fn(dir)` and relied on `finally` would run
 * `rmSync` immediately -- before an async callback's first `await` even
 * settles -- deleting the directory out from under the test while it is
 * still running, and then leaking back in whatever the callback recreated
 * at that same path afterward (item 7).
 */
async function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "savia-auth-login-"));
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

function drainRequest(req, next) {
  req.on("data", () => {});
  req.on("end", next);
}

function sendJsonPayload(res, status, body, contentType = "application/json") {
  res.writeHead(status, { "content-type": contentType });
  res.end(JSON.stringify(body));
}

function notFoundResponse(res) {
  sendJsonPayload(
    res,
    404,
    { type: "about:blank", title: "Not Found", status: 404, code: "not_found", traceId: "x" },
    "application/problem+json",
  );
}

/** Wraps a handler to push `Date.now()` each time a device/token poll request arrives, for interval-growth assertions. */
function withPollTimestamps(handler, timestamps) {
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/token") timestamps.push(Date.now());
    return handler(req, res);
  };
}

/** Wraps a handler to invoke `onAuthorize` each time the device/authorize endpoint is hit, without altering its response. */
function withAuthorizeTracking(handler, onAuthorize) {
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") onAuthorize();
    return handler(req, res);
  };
}

/** Authorizes immediately, then answers every device/token poll with a 503 problem+json (a transient server failure). */
function transientPollFailureHandler({ expiresIn = 600, interval = 1 } = {}) {
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") {
      drainRequest(req, () =>
        sendJsonPayload(res, 200, {
          deviceCode: DEVICE_CODE,
          userCode: "ABCD2345",
          verificationUri: "https://example.savia.internal/device",
          expiresIn,
          interval,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/v1/cli/device/token") {
      drainRequest(req, () =>
        sendJsonPayload(
          res,
          503,
          { type: "about:blank", title: "Service Unavailable", status: 503, code: "service_unavailable", traceId: "x" },
          "application/problem+json",
        ),
      );
      return;
    }
    notFoundResponse(res);
  };
}

/** Authorizes immediately, fails the first `failuresBeforeSuccess` polls with a 503, then succeeds. */
function transientThenSuccessTokenHandler(failuresBeforeSuccess, tokenResponse, interval = 1) {
  let cursor = 0;
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") {
      drainRequest(req, () =>
        sendJsonPayload(res, 200, {
          deviceCode: DEVICE_CODE,
          userCode: "ABCD2345",
          verificationUri: "https://example.savia.internal/device",
          expiresIn: 600,
          interval,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/v1/cli/device/token") {
      drainRequest(req, () => {
        if (cursor < failuresBeforeSuccess) {
          cursor++;
          sendJsonPayload(
            res,
            503,
            {
              type: "about:blank",
              title: "Service Unavailable",
              status: 503,
              code: "service_unavailable",
              traceId: "x",
            },
            "application/problem+json",
          );
          return;
        }
        sendJsonPayload(res, 200, tokenResponse);
      });
      return;
    }
    notFoundResponse(res);
  };
}

/** Authorizes immediately with a 403 problem+json instead of a device-poll 400, to prove non-retryable 4xx still fails fast. */
function forbiddenPollHandler() {
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") {
      drainRequest(req, () =>
        sendJsonPayload(res, 200, {
          deviceCode: DEVICE_CODE,
          userCode: "ABCD2345",
          verificationUri: "https://example.savia.internal/device",
          expiresIn: 600,
          interval: 1,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/v1/cli/device/token") {
      drainRequest(req, () =>
        sendJsonPayload(
          res,
          403,
          { type: "about:blank", title: "Forbidden", status: 403, code: "forbidden", traceId: "x" },
          "application/problem+json",
        ),
      );
      return;
    }
    notFoundResponse(res);
  };
}

/** Returns a device authorization response missing required fields, to exercise the "unexpected response" path. */
function malformedDeviceAuthorizeHandler() {
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") {
      drainRequest(req, () => sendJsonPayload(res, 200, { deviceCode: DEVICE_CODE, userCode: "ABCD2345" }));
      return;
    }
    notFoundResponse(res);
  };
}

/** Authorizes normally, then returns a device token response missing required fields. */
function malformedDeviceTokenHandler() {
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") {
      drainRequest(req, () =>
        sendJsonPayload(res, 200, {
          deviceCode: DEVICE_CODE,
          userCode: "ABCD2345",
          verificationUri: "https://example.savia.internal/device",
          expiresIn: 600,
          interval: 1,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/v1/cli/device/token") {
      drainRequest(req, () => sendJsonPayload(res, 200, { accessToken: TOKEN }));
      return;
    }
    notFoundResponse(res);
  };
}

/** Authorizes immediately, then delays every device/token poll response by `delayMs` before answering with `tokenResponse`. */
function slowTokenHandler(delayMs, tokenResponse) {
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") {
      drainRequest(req, () =>
        sendJsonPayload(res, 200, {
          deviceCode: DEVICE_CODE,
          userCode: "ABCD2345",
          verificationUri: "https://example.savia.internal/device",
          expiresIn: 600,
          interval: 1,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/v1/cli/device/token") {
      drainRequest(req, () => setTimeout(() => sendJsonPayload(res, 200, tokenResponse), delayMs));
      return;
    }
    notFoundResponse(res);
  };
}

/** Delays the device/authorize response itself by `delayMs`, to exercise cancellation of that in-flight request. */
function slowAuthorizeHandler(delayMs) {
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") {
      drainRequest(req, () =>
        setTimeout(
          () =>
            sendJsonPayload(res, 200, {
              deviceCode: DEVICE_CODE,
              userCode: "ABCD2345",
              verificationUri: "https://example.savia.internal/device",
              expiresIn: 600,
              interval: 1,
            }),
          delayMs,
        ),
      );
      return;
    }
    notFoundResponse(res);
  };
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
    // Fixed 20ms base (via SAVIA_AUTH_POLL_INTERVAL_MS below) and the same
    // override reused for the slow_down increment: interval starts at 20ms,
    // becomes 40ms after the first slow_down, then 60ms after the second --
    // each gap large relative to scheduling jitter, so the growth assertion
    // below is not flaky.
    const pollTimestamps = [];
    const fakeApi = await startFakeApi(
      withPollTimestamps(deviceAuthHandler({ outcomes: ["slow_down", "slow_down", "success"] }), pollTimestamps),
    );
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl, SAVIA_AUTH_POLL_INTERVAL_MS: "20" });
      assert.equal(result.status, 0);
      assert.match(result.stdout, /^status: logged in\n/);
      assert.equal(pollTimestamps.length, 3);
      const firstGapMs = pollTimestamps[1] - pollTimestamps[0];
      const secondGapMs = pollTimestamps[2] - pollTimestamps[1];
      assert.ok(
        secondGapMs > firstGapMs,
        `expected the poll interval to grow after each slow_down (${firstGapMs}ms -> ${secondGapMs}ms)`,
      );
    } finally {
      await fakeApi.close();
    }
  }));

const LOGIN_INSTRUCTIONS =
  "To finish logging in, open: https://example.savia.internal/device\nAnd enter this code: ABCD2345\nWaiting for approval... (press Ctrl+C to cancel)\n";

// Observe requested poll delays instead of wall-clock gaps. Leave the transport's own timers alone.
function capturePollDelays(file, { advanceClock = false } = {}) {
  const preload = `
    import { appendFileSync } from 'node:fs';
    const schedule = globalThis.setTimeout;
    let clock = Date.now();
    if (${advanceClock}) Date.now = () => clock;
    globalThis.setTimeout = (callback, delay, ...args) => {
      const caller = new Error().stack.split('\\n')[2];
      if (!caller.includes('/dist/commands/auth-login.mjs:')) return schedule(callback, delay, ...args);
      appendFileSync(${JSON.stringify(file)}, JSON.stringify(delay) + '\\n');
      return schedule(() => {
        clock += delay;
        callback(...args);
      }, 1);
    };
  `;
  return `--import=data:text/javascript,${encodeURIComponent(preload)}`;
}

for (const { label, interval, override, delays } of [
  { label: "grows-the-backoff", interval: 1, override: "100", delays: [200, 400] },
  { label: "never-shortens-the-server-interval", interval: 45, override: undefined, delays: [45_000, 45_000] },
]) {
  test(`auth-login:transient-5xx-${label}`, () =>
    withTempDir(async (dir) => {
      let polls = 0;
      const handler = transientThenSuccessTokenHandler(
        2,
        { accessToken: TOKEN, tokenType: "Bearer", expiresIn: 2_592_000, scope: "accounts:read" },
        interval,
      );
      const fakeApi = await startFakeApi((req, res) => {
        if (req.method === "POST" && req.url === "/v1/cli/device/token") polls++;
        handler(req, res);
      });
      try {
        const log = join(dir, "delays.ndjson");
        const result = await run(dir, [], {
          NODE_OPTIONS: capturePollDelays(log),
          SAVIA_API_URL: fakeApi.baseUrl,
          SAVIA_AUTH_POLL_INTERVAL_MS: override,
        });
        assert.equal(result.status, 0);
        assert.equal(result.stderr, LOGIN_INSTRUCTIONS);
        const { expiresAt } = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8"))[fakeApi.baseUrl];
        assert.equal(
          result.stdout,
          `status: logged in\nstore: file (unencrypted)\napi_url: ${fakeApi.baseUrl}\nexpires_at: ${expiresAt}\nscopes: accounts:read\n`,
        );
        assert.equal(polls, 3, "two failed polls must precede the successful poll");
        assert.deepEqual(readFileSync(log, "utf8").trim().split("\n").map(Number), delays);
      } finally {
        await fakeApi.close();
      }
    }));
}

// This value is intentionally not shaped like a Savia token: knowing the value must still prevent disclosure.
const OPAQUE_TOKEN = "synthetic-value-echoed-by-keychain";
for (const { label, status, message, token = TOKEN, diagnostic = "keyring is locked" } of [
  { label: "reports-keychain-failure", status: 17, message: "secret-tool store failed: exit 17: keyring is locked" },
  {
    label: "redacts-credential-in-diagnostic",
    status: 17,
    token: OPAQUE_TOKEN,
    diagnostic: `helper read ${OPAQUE_TOKEN}\nsvt_${"z".repeat(43)}\nkeyring is locked`,
    message: "secret-tool store failed: exit 17: keyring is locked",
  },
  { label: "rejects-false-success", status: 0, message: "internal failure." },
]) {
  test(`auth-login:early-stdin-close-${label}`, { skip: process.platform !== "linux" }, () =>
    withTempDir(async (dir) => {
      // More than a pipe/socket buffer can hold, so the write fails when the fake closes stdin without reading.
      const fakeApi = await startFakeApi(
        transientThenSuccessTokenHandler(0, {
          accessToken: token,
          tokenType: "Bearer",
          expiresIn: 60,
          scope: "x".repeat(1024 * 1024),
        }),
      );
      try {
        writeFileSync(
          join(dir, "secret-tool"),
          `#!/bin/sh\n[ "$1" = store ] || exit 99\nexec 0<&-\nprintf '%s\\n' "$FAKE_DIAGNOSTIC" >&2\nexit ${status}\n`,
          { mode: 0o700 },
        );
        const result = await run(dir, [], {
          PATH: dir,
          SAVIA_API_URL: fakeApi.baseUrl,
          SAVIA_CREDENTIAL_STORE: "keychain",
          FAKE_DIAGNOSTIC: diagnostic,
        });
        assert.deepEqual(
          [result.status, result.stdout, result.stderr],
          [1, "", `${LOGIN_INSTRUCTIONS}Error: ${message}\n`],
        );
        assertCredentialsAbsent(dir);
      } finally {
        await fakeApi.close();
      }
    }),
  );
}

test("auth-login:transient-failures-that-outlast-the-device-code-end-in-a-clear-expiry-not-a-generic-error", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(transientPollFailureHandler({ expiresIn: 1 }));
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 5);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /expired/i);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:expires-before-a-long-transient-retry", () =>
  withTempDir(async (dir) => {
    let polls = 0;
    const handler = transientPollFailureHandler({ expiresIn: 1, interval: 45 });
    const fakeApi = await startFakeApi((req, res) => {
      if (req.method === "POST" && req.url === "/v1/cli/device/token") polls++;
      handler(req, res);
    });
    try {
      const log = join(dir, "delays.ndjson");
      const result = await run(dir, [], {
        SAVIA_API_URL: fakeApi.baseUrl,
        SAVIA_AUTH_POLL_INTERVAL_MS: undefined,
        NODE_OPTIONS: capturePollDelays(log, { advanceClock: true }),
      });
      assert.deepEqual(
        [result.status, result.stdout, result.stderr],
        [
          5,
          "",
          `${LOGIN_INSTRUCTIONS}Error: the device authorization expired before it was approved -- run 'savia auth login' again.\n`,
        ],
      );
      assert.equal(polls, 1);
      assertCredentialsAbsent(dir);
      assert.equal(readFileSync(log, "utf8"), "1000\n");
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:a-non-retryable-4xx-still-fails-fast-while-polling", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(forbiddenPollHandler());
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 6);
      assert.match(result.stderr, /forbidden/i);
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
                assertCredentialsAbsent(dir);
                resolve();
              } catch (error) {
                reject(error);
              }
            });
          })
          .catch(reject);
      }),
  ));

test("auth-login:sigint-during-an-in-flight-authorize-request-cancels-promptly-without-storing", () =>
  withTempDir((dir) => assertInFlightCancellation(dir, slowAuthorizeHandler(2_000), "/v1/cli/device/authorize")));

test("auth-login:sigint-during-an-in-flight-token-poll-cancels-promptly-and-never-stores-even-if-that-poll-then-succeeds", () =>
  withTempDir((dir) =>
    assertInFlightCancellation(
      dir,
      slowTokenHandler(2_000, {
        accessToken: TOKEN,
        tokenType: "Bearer",
        expiresIn: 2_592_000,
        scope: "accounts:read",
      }),
      "/v1/cli/device/token",
    ),
  ));

test("auth-login:an-unusable-credential-store-fails-before-device-authorization-starts", () =>
  withTempDir(async (dir) => {
    chmodSync(dir, 0o777);
    let authorizeCalled = false;
    const fakeApi = await startFakeApi(
      withAuthorizeTracking(deviceAuthHandler({ outcomes: ["success"] }), () => {
        authorizeCalled = true;
      }),
    );
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 1);
      assert.equal(authorizeCalled, false);
      assert.equal(result.stderr.includes("ABCD2345"), false);
      assert.match(result.stderr, /credentials directory/i);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:rejects-a-non-positive-server-poll-interval-as-an-unexpected-response", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(deviceAuthHandler({ intervalSeconds: 0, outcomes: ["success"] }));
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /unexpected/i);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:floors-a-too-small-positive-server-poll-interval-to-a-safe-minimum", () =>
  withTempDir(async (dir) => {
    const pollTimestamps = [];
    const fakeApi = await startFakeApi(
      withPollTimestamps(
        deviceAuthHandler({ intervalSeconds: 0.001, outcomes: ["pending", "success"] }),
        pollTimestamps,
      ),
    );
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl, SAVIA_AUTH_POLL_INTERVAL_MS: undefined });
      assert.equal(result.status, 0);
      assert.equal(pollTimestamps.length, 2);
      const gapMs = pollTimestamps[1] - pollTimestamps[0];
      assert.ok(gapMs >= 900, `expected a real floor under a too-small server interval, got ${gapMs}ms`);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:a-malformed-device-authorization-response-is-a-clear-diagnosable-error", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(malformedDeviceAuthorizeHandler());
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 1);
      assert.notEqual(result.stderr, "Error: internal failure.\n");
      assert.match(result.stderr, /unexpected/i);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:a-malformed-device-token-response-is-a-clear-diagnosable-error", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(malformedDeviceTokenHandler());
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 1);
      assert.notEqual(result.stderr, "Error: internal failure.\n");
      assert.match(result.stderr, /unexpected/i);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login:strips-control-characters-from-server-provided-strings-before-printing", () =>
  withTempDir(async (dir) => {
    const fakeApi = await startFakeApi(
      deviceAuthHandler({
        userCode: "AB\u001b[31mCD",
        verificationUri: "https://example.savia.internal/device\r\nInjected: pwned",
        outcomes: ["success"],
      }),
    );
    try {
      const result = await run(dir, [], { SAVIA_API_URL: fakeApi.baseUrl });
      assert.equal(result.status, 0);
      // The CLI's own output legitimately contains "\n" (line joins); only the server-supplied
      // control bytes injected above (ESC, CR) must never survive into what gets printed.
      assert.equal(result.stderr.includes("\u001b"), false);
      assert.equal(result.stderr.includes("\r"), false);
      // The escape byte itself is stripped; the rest of the (now inert) escape sequence text and
      // the injected line are still printed as plain text, proving nothing else was mangled.
      assert.match(result.stderr, /AB\[31mCD/);
      assert.match(result.stderr, /Injected: pwned/);
    } finally {
      await fakeApi.close();
    }
  }));

test("auth-login-test-helper:with-temp-dir-keeps-the-directory-alive-for-the-whole-async-callback-and-cleans-up-after", async () => {
  let sawDirDuringCallback;
  const dir = await withTempDir(async (d) => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    sawDirDuringCallback = existsSync(d);
    // Simulate the CLI recreating the directory partway through (e.g. while
    // writing a credentials file) after some other code already removed it.
    if (!sawDirDuringCallback) mkdirSync(d);
    return d;
  });
  assert.equal(sawDirDuringCallback, true);
  assert.equal(existsSync(dir), false);
});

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

test("auth-login-test-helper:credential-absence-requires-enoent-not-another-read-error", () =>
  withTempDir(async (dir) => {
    assertCredentialsAbsent(dir);
    // A directory at the credential path produces EISDIR, not ENOENT.
    // The absence assertion must reject it rather than swallow that error.
    mkdirSync(join(dir, "credentials.json"));
    assert.throws(() => assertCredentialsAbsent(dir), { code: "ERR_ASSERTION" });
  }));

function assertCredentialsAbsent(dir) {
  assert.throws(() => readFileSync(join(dir, "credentials.json")), { code: "ENOENT" });
}

/** Interrupt only after the server drains the target request, while its delayed response is still pending. */
async function assertInFlightCancellation(dir, handler, requestPath) {
  let child;
  let requestCount = 0;
  let sentInterruptAt;
  let interruptSent = false;
  let responsePending = false;
  const fakeApi = await startFakeApi((req, res) => {
    handler(req, res);
    if (req.method !== "POST" || req.url !== requestPath) return;
    requestCount++;
    req.once("end", () => {
      if (sentInterruptAt !== undefined) return;
      responsePending = !res.headersSent && !res.writableEnded;
      sentInterruptAt = performance.now();
      interruptSent = child.kill("SIGINT");
    });
  });
  let watchdog;
  try {
    child = spawnCli(["auth", "login"], {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_CREDENTIAL_STORE: "file",
      SAVIA_AUTH_POLL_INTERVAL_MS: "5",
      SAVIA_API_URL: fakeApi.baseUrl,
    });
    // Bound failures such as never reaching the expected endpoint without
    // using a startup timer as the successful cancellation trigger.
    watchdog = setTimeout(() => child.kill("SIGTERM"), 5_000);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const status = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    const elapsedMs = performance.now() - sentInterruptAt;
    assert.equal(requestCount, 1, "the server must receive exactly one target request");
    assert.equal(interruptSent, true, "SIGINT must be sent after target request arrival");
    assert.equal(responsePending, true, "the delayed response must still be pending at SIGINT");
    assert.equal(status, 130);
    assert.equal(stdout, "");
    assert.match(stderr, /[Cc]ancelled/);
    assert.ok(elapsedMs < 1_000, `expected cancellation before the 2000ms response, took ${elapsedMs}ms`);
    assertCredentialsAbsent(dir);
  } finally {
    clearTimeout(watchdog);
    await fakeApi.close();
  }
}
