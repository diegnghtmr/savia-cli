import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const TOKEN = `svt_${"a".repeat(43)}`;
const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const ROUTE = `/v1/budgets/${ID}`;
const MONEY = { amountMinor: "-000900719925474099312345678901", currency: "USD" };
const ALLOCATION = {
  categoryId: ID,
  planned: MONEY,
  actual: { amountMinor: "0001", currency: "BHD" },
  available: { amountMinor: "-0", currency: "JPY" },
  rolloverPolicy: "to_category",
  rolloverTargetId: null,
};
const BUDGET = {
  id: WORKSPACE,
  name: "Budget — untouched",
  method: "hybrid",
  periodStart: "2024-02-29",
  periodEnd: "2023-01-01",
  currency: "USD",
  allocations: [ALLOCATION],
  version: 2,
};
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;

// Failure-only evidence retains all arrivals; only known paths/agents are printable.
function fixtureDiagnostics() {
  const arrivals = [],
    cli = [];
  let totalArrivals = 0,
    totalCliResults = 0;
  return {
    arrival(req, res) {
      totalArrivals++;
      const path = (req.url ?? "").split("?")[0];
      const event = {
        method: /^(GET|POST|PATCH|PUT|DELETE|HEAD|OPTIONS)$/.test(req.method ?? "") ? req.method : "[redacted]",
        path: ["/", ROUTE].includes(path) ? path : "[redacted]",
        userAgent: /^(Go-http-client\/1\.1|node|undici)$/.test(req.headers["user-agent"] ?? "")
          ? req.headers["user-agent"]
          : "[redacted]",
        bodyBytes: 0,
        status: null,
        headers: Object.fromEntries(
          ["authorization", "x-workspace-id", "idempotency-key", "if-match", "content-type"].map((name) => [
            name,
            req.headers[name] !== undefined,
          ]),
        ),
      };
      if (arrivals.length < 8) arrivals.push(event);
      res.once("finish", () => {
        event.status = res.statusCode;
      });
      return event;
    },
    result(result) {
      totalCliResults++;
      if (cli.length < 8)
        cli.push({
          exit: result.status,
          stdoutBytes: Buffer.byteLength(result.stdout ?? ""),
          stderrBytes: Buffer.byteLength(result.stderr ?? ""),
        });
      return result;
    },
    attach(error, requestCount) {
      if (error instanceof assert.AssertionError) {
        const stack = error.stack;
        const evidence = `\nFixture diagnostics: ${JSON.stringify({ totalArrivals, requestCount, arrivals, totalCliResults, cli })}`;
        error.message += evidence;
        error.stack = stack + evidence;
      }
    },
  };
}

async function fixture(
  fn,
  {
    response = BUDGET,
    status = 200,
    raw,
    contentType = "application/json",
    config = { workspace_id: WORKSPACE },
    credential = "valid",
    reply,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-budget-show-"));
  const requests = [],
    diagnostics = fixtureDiagnostics();
  const api = await startFakeApi(async (req, res) => {
    const event = diagnostics.arrival(req, res);
    let body = "";
    for await (const chunk of req) {
      event.bodyBytes += Buffer.byteLength(chunk);
      body += chunk;
    }
    requests.push({ method: req.method, path: req.url, body, headers: req.headers });
    if (reply) return reply(req, res);
    res.writeHead(status, { "content-type": contentType, etag: '"budget-v2"' });
    res.end(raw ?? JSON.stringify(response));
  });
  try {
    writeFileSync(join(dir, "config.json"), JSON.stringify(config), { mode: 0o600 });
    if (credential !== "absent")
      writeFileSync(
        join(dir, "credentials.json"),
        JSON.stringify({
          [api.baseUrl]: {
            token: TOKEN,
            expiresAt: credential === "expired" ? "2000-01-01T00:00:00Z" : "2999-01-01T00:00:00Z",
            scopes: ["budgets:read"],
          },
        }),
        { mode: 0o600 },
      );
    const env = {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: api.baseUrl,
      SAVIA_CREDENTIAL_STORE: "file",
      SAVIA_TOKEN: undefined,
      SAVIA_API_TIMEOUT_MS: undefined,
      NODE_OPTIONS: SENTINEL,
    };
    const invoke = (args, overrides = {}) =>
      runCliAsync(["budget", "show", ...args], { ...env, ...overrides }).then(diagnostics.result);
    const run = (args = [], overrides = {}) => invoke([ID, ...args], overrides);
    await fn({ run, invoke, requests, dir, apiUrl: api.baseUrl });
  } catch (error) {
    diagnostics.attach(error, requests.length);
    throw error;
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function success(result, response = BUDGET) {
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), response);
}
function rejected(result, requests, exit, diagnostic) {
  assert.equal(result.status, exit);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, diagnostic);
  assert.equal(requests.length, 0);
}

test("budget-show: one bodyless scoped GET, complete raw Budget and unchanged config", () =>
  fixture(async ({ run, requests, dir }) => {
    const before = readFileSync(join(dir, "config.json"), "utf8");
    success(await run(["--output", "json", "--workspace", ID]));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].path, ROUTE);
    assert.equal(requests[0].body, "");
    assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(requests[0].headers["x-workspace-id"], ID);
    for (const header of ["idempotency-key", "if-match", "content-type"])
      assert.equal(requests[0].headers[header], undefined);
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), before);
  }));
for (const output of ["table", "json", "csv"])
  test(`budget-show: quiet overrides ${output}, returned ID not request ID`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--quiet", "--output", output]);
      assert.deepEqual([result.status, result.stdout, result.stderr], [0, `${WORKSPACE}\n`, ""]);
      assert.equal(requests.length, 1);
    }));
for (const output of ["table", "csv"])
  test(`budget-show: ${output} singleton summary, no derived allocation columns`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--output", output]);
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      for (const label of ["ID", "NAME", "METHOD", "PERIOD START", "PERIOD END", "CURRENCY", "VERSION"])
        assert.ok(result.stdout.includes(label));
      for (const value of [
        WORKSPACE,
        BUDGET.name,
        BUDGET.method,
        BUDGET.periodStart,
        BUDGET.periodEnd,
        BUDGET.currency,
      ])
        assert.ok(result.stdout.includes(value));
      assert.doesNotMatch(result.stdout, /PLANNED|ACTUAL|AVAILABLE|UTILIZATION|PROJECTION/);
      if (output === "csv")
        assert.equal(
          result.stdout,
          `ID,NAME,METHOD,PERIOD START,PERIOD END,CURRENCY,VERSION\n${WORKSPACE},${BUDGET.name},hybrid,2024-02-29,2023-01-01,USD,2\n`,
        );
      assert.equal(requests.length, 1);
    }));
for (const output of ["table", "csv", "json"])
  test(`budget-show: ${output} safe controls and CSV quoting`, () => {
    const response = { ...BUDGET, name: '=sum("x",1)\n\u001b[31m\u202eevil' };
    return fixture(
      async ({ run, requests }) => {
        const result = await run(["--output", output]);
        assert.equal(result.status, 0);
        if (output === "json") assert.deepEqual(JSON.parse(result.stdout), response);
        else {
          assert.ok(!result.stdout.includes("\u001b"));
          assert.ok(!result.stdout.includes("\u202e"));
          if (output === "csv") assert.ok(result.stdout.includes('"=sum(""x"",1)'));
        }
        assert.equal(requests.length, 1);
      },
      { response },
    );
  });
test("budget-show: config output and workspace fallback", () =>
  fixture(
    async ({ run, requests }) => {
      success(await run());
      assert.equal(requests.length, 1);
      assert.equal(requests[0].headers["x-workspace-id"], WORKSPACE);
    },
    { config: { workspace_id: WORKSPACE, output: "json" } },
  ));
test("budget-show: explicit output wins config", () =>
  fixture(
    async ({ run, requests }) => {
      success(await run(["--output", "json"]));
      assert.equal(requests.length, 1);
    },
    { config: { workspace_id: WORKSPACE, output: "csv" } },
  ));

const invalidArgs = [
  [[], /budget.*UUID/i],
  [[ID, "extra"], /budget.*UUID|exactly one/i],
  ...["bad", `${ID}\n`, ` ${ID}`, `${ID}/allocations`].map((id) => [[id], /budget.*UUID/i]),
  ...["--input", "--cursor", "--limit", "--query", "--all", "--yes", "--if-match", "--idempotency-key"].map((flag) => [
    [ID, flag],
    /unknown flag/i,
  ]),
  [[ID, "--output", "yaml", "--quiet"], /--output must/],
  [[ID, "--output"], /--output/],
  [[ID, "--workspace"], /--workspace/],
  [[ID, "--workspace", "bad"], /--workspace must be a UUID/],
  [[ID, "--workspace", `${WORKSPACE}\n`], /--workspace must be a UUID/],
];
for (const [i, [args, diagnostic]] of invalidArgs.entries())
  test(`budget-show: local invalid invocation ${i}`, () =>
    fixture(async ({ invoke, requests }) => {
      rejected(await invoke(args), requests, 2, diagnostic);
    }));
for (const credential of ["absent", "expired"])
  test(`budget-show: ${credential} credential preflight`, () =>
    fixture(
      async ({ run, requests }) => {
        rejected(await run(), requests, 3, /auth login|authenticated|expired/i);
      },
      { credential },
    ));
test("budget-show: missing workspace preflight", () =>
  fixture(
    async ({ run, requests }) => {
      rejected(await run(), requests, 2, /workspace/i);
    },
    { config: {} },
  ));
test("budget-show: invalid stored workspace is a config error", () =>
  fixture(
    async ({ run, requests }) => {
      rejected(await run(), requests, 1, /config/i);
    },
    { config: { workspace_id: "bad" } },
  ));

// Every invalid success must reach the endpoint exactly once and fail as a response error,
// so a generic missing-command rejection cannot masquerade as validator evidence.
const invalidResponses = [];
for (const key of Object.keys(BUDGET)) {
  const missing = structuredClone(BUDGET);
  delete missing[key];
  invalidResponses.push([`missing ${key}`, missing], [`null ${key}`, { ...BUDGET, [key]: null }]);
}
for (const [key, values] of Object.entries({
  id: ["bad", `${ID}\n`, 1],
  name: [3, {}],
  method: ["other", "hybrid\n", 1],
  periodStart: [
    "2023-02-29",
    "1900-02-29",
    "2024-04-31",
    "2024-00-01",
    "2024-13-01",
    "2024-01-00",
    "2024-02-29\n",
    "2024-02-29T00:00:00-05:00",
  ],
  periodEnd: ["2024-01-32", "2024-2-01", "2024-02-30"],
  currency: ["usd", "US", "USDD", "USD\n", 1],
  allocations: [{}, "bad", [null], [[]]],
  version: [0, -1, 1.5, "1"],
}))
  for (const value of values) invalidResponses.push([`${key} ${JSON.stringify(value)}`, { ...BUDGET, [key]: value }]);
invalidResponses.push(
  ["extra budget field", { ...BUDGET, utilization: "local" }],
  ["null root", null],
  ["array root", []],
);
for (const key of ["categoryId", "planned", "actual", "available", "rolloverPolicy"]) {
  const missing = structuredClone(ALLOCATION);
  delete missing[key];
  invalidResponses.push(
    [`allocation missing ${key}`, { ...BUDGET, allocations: [missing] }],
    [`allocation null ${key}`, { ...BUDGET, allocations: [{ ...ALLOCATION, [key]: null }] }],
  );
}
for (const [key, value] of [
  ["categoryId", "bad"],
  ["categoryId", `${ID}\n`],
  ["rolloverPolicy", "other"],
  ["rolloverPolicy", "none\n"],
  ["rolloverTargetId", "bad"],
  ["rolloverTargetId", `${ID}\n`],
  ["rolloverTargetId", 1],
  ["extra", true],
])
  invalidResponses.push([
    `allocation ${key} ${JSON.stringify(value)}`,
    { ...BUDGET, allocations: [{ ...ALLOCATION, [key]: value }] },
  ]);
for (const field of ["planned", "actual", "available"]) {
  for (const money of [
    null,
    [],
    {},
    { currency: "USD" },
    { amountMinor: "1" },
    { ...MONEY, extra: 1 },
    ...[1, "+1", "1.0", "1e3", " 1", "1\n", ""].map((amountMinor) => ({ ...MONEY, amountMinor })),
    ...["usd", "USD\n", "US", 1].map((currency) => ({ ...MONEY, currency })),
  ])
    invalidResponses.push([
      `${field} ${JSON.stringify(money)}`,
      { ...BUDGET, allocations: [{ ...ALLOCATION, [field]: money }] },
    ]);
}
for (const [label, response] of invalidResponses)
  test(`budget-show: malformed response ${label}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--output", "json"]);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected budget/i);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].path, ROUTE);
      },
      { response },
    ));

const validResponses = [
  ["empty allocations and empty name", { ...BUDGET, allocations: [], name: "" }],
  ["unbounded response name", { ...BUDGET, name: "x".repeat(1000) }],
  ["equal dates and unknown uppercase currency", { ...BUDGET, periodEnd: BUDGET.periodStart, currency: "ZZZ" }],
  ["century leap calendar", { ...BUDGET, periodStart: "2000-02-29" }],
  ...["cash_flow", "zero_based", "envelope", "hybrid"].map((method) => [method, { ...BUDGET, method }]),
  ...["none", "surplus", "deficit", "both", "to_savings", "to_fund", "to_category"].map((rolloverPolicy) => {
    const allocation = { ...ALLOCATION, rolloverPolicy };
    delete allocation.rolloverTargetId;
    return [rolloverPolicy, { ...BUDGET, allocations: [allocation] }];
  }),
  [
    "target UUID and multiple allocations",
    { ...BUDGET, allocations: [{ ...ALLOCATION, rolloverTargetId: WORKSPACE }, ALLOCATION] },
  ],
  ...["0", "-0", "0001", "-0001", "900719925474099312345678901234567890"].map((amountMinor) => [
    amountMinor,
    { ...BUDGET, allocations: [{ ...ALLOCATION, planned: { ...MONEY, amountMinor } }] },
  ]),
];
for (const [label, response] of validResponses)
  test(`budget-show: contract-valid ${label} preserved raw`, () =>
    fixture(
      async ({ run, requests }) => {
        success(await run(["--output", "json"]), response);
        assert.equal(requests.length, 1);
      },
      { response },
    ));
for (const status of [200, 201, 202, 206])
  test(`budget-show: generic JSON ${status} success policy`, () =>
    fixture(
      async ({ run, requests }) => {
        success(await run(["--output", "json"]));
        assert.equal(requests.length, 1);
      },
      { status },
    ));
for (const [status, raw, contentType] of [
  [204, "", "application/json"],
  [200, "{", "application/json"],
  [200, "text", "text/plain"],
])
  test(`budget-show: malformed transport success ${status}/${contentType}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run();
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /Savia API/);
        assert.equal(requests.length, 1);
      },
      { status, raw, contentType },
    ));
for (const [status, exit] of [
  [400, 1],
  [401, 3],
  [403, 6],
  [404, 7],
  [409, 8],
  [412, 8],
  [422, 8],
  [429, 9],
  [500, 10],
  [503, 10],
])
  test(`budget-show: HTTP ${status} maps exit ${exit}, one attempt`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run();
        assert.equal(result.status, exit);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /Error:/);
        assert.ok(!result.stderr.includes(TOKEN));
        assert.equal(requests.length, 1);
        if (status === 403) assert.match(result.stderr, /budgets:read/);
      },
      {
        status,
        contentType: "application/problem+json",
        response: {
          type: "https://example.invalid/problem",
          title: "Synthetic failure",
          status,
          code: "synthetic",
          traceId: "fixture-trace",
          requiredScope: "budgets:read",
        },
      },
    ));

test("budget-show: diagnostics redact secrets, cap evidence only and retain original assertion", async () => {
  const secret = "private-diagnostic-secret";
  let original;
  await assert.rejects(
    fixture(async ({ apiUrl, requests }) => {
      for (let i = 0; i < 10; i++)
        await fetch(`${apiUrl}/?token=${secret}`, {
          method: "POST",
          body: secret,
          headers: { authorization: secret, "user-agent": secret, cookie: secret },
        });
      try {
        assert.equal(requests.length, 0);
      } catch (error) {
        original = error;
        throw error;
      }
    }),
    (error) => {
      assert.equal(error, original);
      const evidence = error.message.split("\nFixture diagnostics: ")[1];
      const summary = JSON.parse(evidence);
      assert.equal(summary.totalArrivals, 10);
      assert.equal(summary.requestCount, 10);
      assert.equal(summary.arrivals.length, 8);
      assert.equal(summary.arrivals[0].path, "/");
      assert.equal(summary.arrivals[0].bodyBytes, Buffer.byteLength(secret));
      assert.equal(summary.arrivals[0].headers.authorization, true);
      assert.equal(summary.arrivals[0].userAgent, "[redacted]");
      assert.ok(error.stack.includes(evidence));
      assert.doesNotMatch(evidence, /private-diagnostic-secret|cookie|token=/);
      const diagnostic = fixtureDiagnostics();
      diagnostic.arrival(
        { method: secret, url: `/${secret}?${secret}`, headers: { "user-agent": secret } },
        { once() {} },
      );
      for (let i = 0; i < 10; i++) diagnostic.result({ status: 3, stdout: secret, stderr: secret });
      diagnostic.attach(error, 1);
      const extra = JSON.parse(error.message.split("\nFixture diagnostics: ").at(-1));
      assert.equal(extra.totalCliResults, 10);
      assert.equal(extra.cli.length, 8);
      assert.equal(extra.arrivals[0].path, "[redacted]");
      assert.equal(extra.arrivals[0].method, "[redacted]");
      assert.doesNotMatch(JSON.stringify(extra), /private-diagnostic-secret/);
      return true;
    },
  );
});
