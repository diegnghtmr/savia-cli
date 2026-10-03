import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync, spawnCli } from "../support/run-cli.mjs";

const TOKEN = `svt_${"a".repeat(43)}`;
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const INPUT = { name: "Everyday", type: "checking", currency: "COP" };
const ACCOUNT = {
  id: KEY,
  ...INPUT,
  status: "active",
  includeInNetWorth: true,
  createdAt: "2026-01-15T00:00:00Z",
  updatedAt: "2026-01-15T00:00:00Z",
  version: 1,
};

for (const type of [
  "cash",
  "savings",
  "checking",
  "digital_wallet",
  "credit_card",
  "loan",
  "investment_manual",
  "receivable",
  "generic",
]) {
  test(`create: contract type ${type}, optional bounds, unchanged payload`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 0);
        assert.match(result.stdout, /^ID\s+NAME/);
        assert.deepEqual(requests[0].body, {
          ...INPUT,
          type,
          name: "😀".repeat(120),
          institution: "x".repeat(120),
          maskedNumber: "x".repeat(32),
          description: "x".repeat(500),
          includeInNetWorth: false,
          openingBalanceDate: "2024-02-29",
          openingBalance: { amountMinor: "-000001", currency: "USD" },
        });
      },
      {
        input: {
          ...INPUT,
          type,
          name: "😀".repeat(120),
          institution: "x".repeat(120),
          maskedNumber: "x".repeat(32),
          description: "x".repeat(500),
          includeInNetWorth: false,
          openingBalanceDate: "2024-02-29",
          openingBalance: { amountMinor: "-000001", currency: "USD" },
        },
      },
    ));
}
test("create: configured CSV, quiet overrides JSON, workspace override", () =>
  fixture(
    async ({ run, requests }) => {
      const csv = await run(["--yes", "--workspace", KEY]);
      assert.equal(csv.status, 0);
      assert.match(csv.stdout, /^ID,NAME,TYPE,CURRENCY,STATUS,NET WORTH\n/);
      assert.equal(requests[0].headers["x-workspace-id"], KEY);
      const quiet = await run(["--yes", "--quiet", "--output", "json"]);
      assert.equal(quiet.stdout, `${KEY}\n`);
      assert.match(quiet.stderr, /POST/);
    },
    { config: { workspace_id: WORKSPACE, output: "csv" } },
  ));
test("create: missing workspace is preflight failure", () =>
  fixture(
    async ({ run, requests }) => {
      assert.equal((await run(["--yes"])).status, 1);
      assert.equal(requests.length, 0);
    },
    { config: {} },
  ));
test("create: malformed success account fails without retry", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /unexpected account/);
      assert.equal(requests.length, 1);
    },
    {
      reply: (_req, res) => {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ account: ACCOUNT }));
      },
    },
  ));
test("create: timeout never retries an uncertain write", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "100" });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /timed out/);
      assert.equal(requests.length, 1);
    },
    { reply: () => {} },
  ));

// Only the captured unauthenticated, empty-body Go root GET is a probe.
// Everything else still reaches JSON.parse, including malformed mutations.
function parseFixtureBody(req, body) {
  if (
    req.method === "GET" &&
    req.url === "/" &&
    body === "" &&
    req.headers["user-agent"] === "Go-http-client/1.1" &&
    req.headers.authorization === undefined &&
    req.headers["x-workspace-id"] === undefined
  )
    return undefined;
  return JSON.parse(body);
}

async function fixture(fn, { input = INPUT, raw, config = { workspace_id: WORKSPACE }, token = TOKEN, reply } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "savia-create-"));
  const requests = [];
  const observed = [];
  const rootProbes = [];
  let stderr = "";
  const api = await startFakeApi(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    observed.push({ method: req.method, path: req.url, body, userAgent: req.headers["user-agent"] });
    const parsed = parseFixtureBody(req, body);
    if (parsed === undefined) {
      rootProbes.push(observed.at(-1));
      res.writeHead(404);
      res.end();
      return;
    }
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: parsed, preview: stderr });
    if (reply) return reply(req, res, requests);
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify(ACCOUNT));
  });
  try {
    writeFileSync(join(dir, "config.json"), JSON.stringify(config), { mode: 0o600 });
    const path = join(dir, "input.json");
    writeFileSync(path, raw ?? JSON.stringify(input));
    const env = {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: api.baseUrl,
      SAVIA_TOKEN: token ?? undefined,
      SAVIA_CREDENTIAL_STORE: "file",
      NODE_OPTIONS: `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`,
    };
    const run = (args = [], overrides = {}) =>
      runCliAsync(["account", "create", "--input", path, ...args], { ...env, ...overrides });
    const live = (args) =>
      new Promise((resolve, reject) => {
        const child = spawnCli(["account", "create", "--input", path, ...args], env);
        let stdout = "";
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk;
        });
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });
    await fn({ run, live, requests, observed, rootProbes, path, dir, apiUrl: api.baseUrl });
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("create: observed Go root probe is rejected before JSON parsing and never counted as a write", () =>
  fixture(async ({ run, requests, observed, rootProbes, apiUrl }) => {
    try {
      const response = await fetch(`${apiUrl}/`, {
        headers: { "user-agent": "Go-http-client/1.1" },
        signal: AbortSignal.timeout(1000),
      });
      assert.equal(response.status, 404);
      await response.text();
    } finally {
      const probe = observed.find((request) => request.path === "/");
      assert.deepEqual(probe, { method: "GET", path: "/", body: "", userAgent: "Go-http-client/1.1" });
    }
    assert.equal(requests.length, 0);
    assert.ok(rootProbes.length >= 1);
    const result = await run(["--yes", "--output", "json"]);
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), ACCOUNT);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, "/v1/accounts");
    assert.deepEqual(requests[0].body, INPUT);
  }));

test("create: probe isolation preserves mutations and unexpected routes in request counts", () =>
  fixture(async ({ requests, observed, apiUrl }) => {
    const retained = [
      { method: "POST", path: "/", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "PATCH", path: "/v1/accounts", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "DELETE", path: "/unexpected", headers: { "user-agent": "Go-http-client/1.1" } },
      {
        method: "POST",
        path: "/v1/accounts",
        headers: { "user-agent": "savia-cli/test", authorization: `Bearer ${TOKEN}`, "x-workspace-id": WORKSPACE },
      },
    ];
    for (const request of retained) {
      const response = await fetch(`${apiUrl}${request.path}`, {
        method: request.method,
        headers: request.headers,
        body: JSON.stringify(INPUT),
      });
      assert.equal(response.status, 201);
      await response.text();
    }
    assert.deepEqual(
      requests.map(({ method, url, body }) => ({ method, path: url, body })),
      retained.map(({ method, path }) => ({ method, path, body: INPUT })),
    );
    for (const request of retained) {
      assert.ok(
        observed.some(
          (entry) =>
            entry.method === request.method && entry.path === request.path && entry.body === JSON.stringify(INPUT),
        ),
      );
    }
  }));

test("create: probe predicate cannot suppress authenticated/CLI-like GETs or malformed mutations", () => {
  const base = { method: "GET", url: "/", headers: { "user-agent": "Go-http-client/1.1" } };
  assert.equal(parseFixtureBody(base, ""), undefined);
  const retained = [
    { ...base, headers: { ...base.headers, authorization: `Bearer ${TOKEN}` } },
    { ...base, headers: { ...base.headers, "x-workspace-id": WORKSPACE } },
    { ...base, headers: { "user-agent": "savia-cli/test" } },
    { ...base, url: "/v1/accounts" },
    ...["POST", "PATCH", "DELETE"].map((method) => ({ ...base, method })),
  ];
  for (const request of retained) {
    assert.throws(() => parseFixtureBody(request, ""), {
      name: "SyntaxError",
      message: "Unexpected end of JSON input",
    });
    assert.throws(() => parseFixtureBody(request, "{"), SyntaxError);
    assert.deepEqual(parseFixtureBody(request, JSON.stringify(INPUT)), INPUT);
  }
  assert.throws(() => parseFixtureBody(base, "{"), SyntaxError);
  assert.deepEqual(parseFixtureBody(base, JSON.stringify(INPUT)), INPUT);
});

test("create: missing input is an invocation error", () =>
  fixture(async ({ dir, apiUrl, requests }) => {
    const result = await runCliAsync(["account", "create", "--yes"], {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: apiUrl,
      SAVIA_TOKEN: TOKEN,
      NODE_OPTIONS: `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`,
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--input/);
    assert.equal(requests.length, 0);
  }));
test("create: invalid token is preflight failure without token disclosure", () =>
  fixture(async ({ run, requests }) => {
    const result = await run(["--yes"], { SAVIA_TOKEN: "secret-invalid-token" });
    assert.equal(result.status, 1);
    assert.ok(!result.stderr.includes("secret-invalid-token"));
    assert.equal(requests.length, 0);
  }));
test("create: expired credential never writes", () =>
  fixture(
    async ({ run, requests, dir, apiUrl }) => {
      writeFileSync(
        join(dir, "credentials.json"),
        JSON.stringify({ [apiUrl]: { token: TOKEN, expiresAt: "2000-01-01T00:00:00Z", scopes: ["accounts:write"] } }),
        { mode: 0o600 },
      );
      assert.equal((await run(["--yes"])).status, 3);
      assert.equal(requests.length, 0);
    },
    { token: null },
  ));
test("create: --yes does not broaden a stored read-only token", () =>
  fixture(
    async ({ run, requests, dir, apiUrl }) => {
      const credentials = JSON.stringify({
        [apiUrl]: { token: TOKEN, expiresAt: "2999-01-01T00:00:00Z", scopes: ["accounts:read"] },
      });
      writeFileSync(join(dir, "credentials.json"), credentials, { mode: 0o600 });
      const result = await run(["--yes"]);
      assert.equal(result.status, 6);
      assert.match(result.stderr, /accounts:write/);
      assert.equal(requests.length, 1);
      assert.equal(readFileSync(join(dir, "credentials.json"), "utf8"), credentials);
    },
    {
      token: null,
      reply: (_req, res) => {
        res.writeHead(403, { "content-type": "application/problem+json" });
        res.end(
          JSON.stringify({
            type: "about:blank",
            title: "Missing scope",
            status: 403,
            code: "forbidden",
            traceId: "trace",
            requiredScope: "accounts:write",
          }),
        );
      },
    },
  ));

test("create: exact POST, raw account JSON, preview before write, no token", () =>
  fixture(async ({ live, requests }) => {
    const result = await live(["--yes", "--idempotency-key", KEY, "--output", "json"]);
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), ACCOUNT);
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/accounts");
    assert.deepEqual(request.body, INPUT);
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers["x-workspace-id"], WORKSPACE);
    assert.equal(request.headers["idempotency-key"], KEY);
    assert.equal(request.headers["content-type"], "application/json");
    assert.match(request.preview, /POST \/v1\/accounts/);
    assert.ok(request.preview.includes(WORKSPACE));
    assert.ok(request.preview.includes(KEY));
    assert.ok(request.preview.includes('"name": "Everyday"'));
    assert.ok(!result.stderr.includes(TOKEN));
  }));

test("create: nonTTY requires --yes and sends no writes", () =>
  fixture(async ({ run, requests }) => {
    const result = await run();
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--yes/);
    assert.match(result.stderr, /POST/);
    assert.equal(requests.length, 0);
  }));

test("create: generated UUID, huge signed string and escaped controls", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--quiet"]);
      assert.equal(result.status, 0);
      assert.equal(result.stdout, `${KEY}\n`);
      assert.match(requests[0].headers["idempotency-key"], /^[0-9a-f-]{36}$/);
      assert.ok(result.stderr.includes(requests[0].headers["idempotency-key"]));
      assert.equal(requests[0].body.openingBalance.amountMinor, "-999999999999999999999999999999999");
      assert.ok(!result.stderr.includes("\u001b"));
      assert.ok(result.stderr.includes("\\u001b"));
    },
    {
      input: {
        ...INPUT,
        name: "Safe\u001b[2J\nname",
        openingBalance: { amountMinor: "-999999999999999999999999999999999", currency: "USD" },
      },
    },
  ));

for (const input of [
  null,
  [],
  1,
  {},
  { ...INPUT, extra: true },
  { ...INPUT, name: "" },
  { ...INPUT, name: "x".repeat(121) },
  { ...INPUT, currency: "usd" },
  { ...INPUT, type: "bank" },
  { ...INPUT, includeInNetWorth: 1 },
  { ...INPUT, institution: "x".repeat(121) },
  { ...INPUT, maskedNumber: "x".repeat(33) },
  { ...INPUT, description: "x".repeat(501) },
  { ...INPUT, openingBalanceDate: "2026-02-30" },
  { ...INPUT, openingBalance: { amountMinor: 12, currency: "USD" } },
  { ...INPUT, openingBalance: { amountMinor: "1.2", currency: "USD" } },
  { ...INPUT, openingBalance: { amountMinor: "1", currency: "USD", extra: true } },
]) {
  test(`create: invalid shape ${JSON.stringify(input)} sends zero writes`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 2);
        assert.equal(result.stdout, "");
        assert.equal(requests.length, 0);
      },
      { input },
    ));
}
for (const raw of ['{"secret-content":', "x".repeat(65537)]) {
  test(`create: content-free malformed/oversized input ${raw.length}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 2);
        assert.ok(!result.stderr.includes("secret-content"));
        assert.equal(requests.length, 0);
      },
      { raw },
    ));
}
for (const args of [
  ["--workspace", "bad"],
  ["--idempotency-key", "bad"],
  ["--output", "bad"],
  ["--unknown"],
  ["positional"],
  ["--input", "/nonexistent-savia-input"],
]) {
  test(`create: flag/file preflight ${args.join(" ")}`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes", ...args]);
      assert.equal(result.status, 2);
      assert.equal(requests.length, 0);
    }));
}
test("create: missing authentication sends zero writes", () =>
  fixture(
    async ({ run, requests }) => {
      assert.equal((await run(["--yes"])).status, 3);
      assert.equal(requests.length, 0);
    },
    { token: null },
  ));

for (const [status, exit] of [
  [401, 3],
  [403, 6],
  [409, 8],
  [422, 8],
  [429, 9],
  [503, 10],
]) {
  test(`create: HTTP ${status}, never retries`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, exit);
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(status, { "content-type": "application/problem+json" });
          res.end(
            JSON.stringify({ type: "about:blank", title: "Rejected", status, code: "rejected", traceId: "trace" }),
          );
        },
      },
    ));
}
test("create: transport failure never retries", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"]);
      assert.equal(result.status, 1);
      assert.equal(requests.length, 1);
    },
    { reply: (req) => req.socket.destroy() },
  ));

test("create: deliberate same-key/body replay, changed body conflicts", () => {
  const seen = new Map();
  return fixture(
    async ({ run, requests, path }) => {
      const args = ["--yes", "--idempotency-key", KEY, "--output", "json"];
      const first = await run(args);
      const replay = await run(args);
      assert.equal(first.status, 0);
      assert.equal(replay.status, 0);
      assert.equal(first.stdout, replay.stdout);
      writeFileSync(path, JSON.stringify({ ...INPUT, name: "Different" }));
      assert.equal((await run(args)).status, 8);
      assert.equal(requests.length, 3);
      assert.deepEqual(requests[0].body, requests[1].body);
    },
    {
      reply: (req, res, requests) => {
        const key = req.headers["idempotency-key"];
        const body = JSON.stringify(requests.at(-1).body);
        const conflict = seen.has(key) && seen.get(key) !== body;
        seen.set(key, body);
        res.writeHead(conflict ? 409 : 201, {
          "content-type": conflict ? "application/problem+json" : "application/json",
        });
        res.end(
          JSON.stringify(
            conflict
              ? { type: "about:blank", title: "Conflict", status: 409, code: "conflict", traceId: "trace" }
              : ACCOUNT,
          ),
        );
      },
    },
  );
});
