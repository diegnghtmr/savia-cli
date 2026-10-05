import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const TOKEN = `svt_${"a".repeat(43)}`;
const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const ROUTE = `/v1/budgets/${ID}/allocations`;
const MONEY = { amountMinor: "-000900719925474099312345678901", currency: "USD" };
const ENTRY = { categoryId: ID, planned: MONEY, rolloverPolicy: "to_category", rolloverTargetId: null };
const INPUT = { allocations: [ENTRY, { ...ENTRY, planned: { amountMinor: "-0", currency: "ZZZ" } }] };
const BUDGET = {
  id: WORKSPACE,
  name: "Budget — untouched",
  method: "hybrid",
  periodStart: "2024-02-29",
  periodEnd: "2023-01-01",
  currency: "USD",
  version: 2,
  allocations: [
    { ...ENTRY, actual: { amountMinor: "0001", currency: "BHD" }, available: { amountMinor: "-0", currency: "JPY" } },
  ],
};
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;

// Every arrival counts. Failure evidence is bounded and never includes raw values.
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
    input = INPUT,
    raw,
    response = BUDGET,
    status = 200,
    contentType = "application/json",
    responseRaw,
    config = { workspace_id: WORKSPACE },
    credential = "valid",
    reply,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-budget-allocate-"));
  const requests = [],
    diagnostics = fixtureDiagnostics();
  const stderrPath = join(dir, "preview.log");
  let fileBacked = false;
  const api = await startFakeApi(async (req, res) => {
    const event = diagnostics.arrival(req, res);
    let body = "";
    for await (const chunk of req) {
      event.bodyBytes += Buffer.byteLength(chunk);
      body += chunk;
    }
    requests.push({
      method: req.method,
      path: req.url,
      body,
      headers: req.headers,
      preview: fileBacked ? readFileSync(stderrPath, "utf8") : undefined,
    });
    if (reply) return reply(req, res);
    res.writeHead(status, { "content-type": contentType });
    res.end(responseRaw ?? JSON.stringify(response));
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
            scopes: ["budgets:write"],
          },
        }),
        { mode: 0o600 },
      );
    const path = join(dir, "input.json");
    writeFileSync(path, raw ?? JSON.stringify(input));
    const env = {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: api.baseUrl,
      SAVIA_CREDENTIAL_STORE: "file",
      SAVIA_TOKEN: undefined,
      SAVIA_API_TIMEOUT_MS: undefined,
      NODE_OPTIONS: SENTINEL,
    };
    const argsFor = (args) => ["budget", "allocate", ID, "--input", path, ...args];
    const run = (args = [], overrides = {}) =>
      runCliAsync(argsFor(args), { ...env, ...overrides }).then(diagnostics.result);
    const invoke = (args) => runCliAsync(["budget", "allocate", ...args], env).then(diagnostics.result);
    const recorded = async (args) => {
      const fd = openSync(stderrPath, "w", 0o600);
      fileBacked = true;
      try {
        const childEnv = Object.fromEntries(
          Object.entries({ ...process.env, ...env }).filter(([, value]) => value !== undefined),
        );
        return diagnostics.result(
          await new Promise((resolve, reject) => {
            const child = spawn(
              process.execPath,
              [new URL("../../dist/cli.mjs", import.meta.url).pathname, ...argsFor(args)],
              { env: childEnv, stdio: ["ignore", "pipe", fd] },
            );
            let stdout = "";
            child.stdout.on("data", (chunk) => {
              stdout += chunk;
            });
            child.once("error", reject);
            child.once("close", (status) => resolve({ status, stdout, stderr: readFileSync(stderrPath, "utf8") }));
          }),
        );
      } finally {
        fileBacked = false;
        closeSync(fd);
      }
    };
    await fn({ run, invoke, recorded, requests, path, dir, apiUrl: api.baseUrl });
  } catch (error) {
    diagnostics.attach(error, requests.length);
    throw error;
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
function rejected(result, requests, diagnostic, exit = 2) {
  assert.equal(result.status, exit);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, diagnostic);
  assert.equal(requests.length, 0);
}
function sent(result, requests, exit = 0) {
  assert.equal(result.status, exit);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "PUT");
  assert.equal(requests[0].path, ROUTE);
}

test("budget-allocate: one keyed PUT, raw payload and Budget, flushed preview before request", () =>
  fixture(async ({ recorded, requests, dir }) => {
    const before = readFileSync(join(dir, "config.json"), "utf8");
    const result = await recorded([
      "--yes",
      "--idempotency-key",
      KEY,
      "--workspace",
      KEY,
      "--if-match",
      'W/"version-1"',
      "--output",
      "json",
    ]);
    sent(result, requests);
    assert.deepEqual(JSON.parse(result.stdout), BUDGET);
    const request = requests[0];
    assert.equal(request.body, JSON.stringify(INPUT));
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers["x-workspace-id"], KEY);
    assert.equal(request.headers["idempotency-key"], KEY);
    assert.equal(request.headers["if-match"], 'W/"version-1"');
    assert.equal(request.headers["content-type"], "application/json");
    assert.equal(request.preview, result.stderr);
    assert.ok(result.stderr.startsWith(`PUT ${ROUTE}\nWorkspace: ${KEY}\nIdempotency-Key: ${KEY}\n`));
    assert.ok(result.stderr.includes(MONEY.amountMinor));
    assert.ok(!result.stderr.includes(TOKEN));
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), before);
  }));
test("budget-allocate: generated UUID matches flushed preview/header with quiet and returned ID", () =>
  fixture(async ({ recorded, requests }) => {
    const result = await recorded(["--yes", "--quiet", "--output", "csv"]);
    sent(result, requests);
    assert.equal(result.stdout, `${WORKSPACE}\n`);
    const key = requests[0].headers["idempotency-key"];
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(result.stderr.split(`Idempotency-Key: ${key}`).length, 2);
    assert.equal(requests[0].preview, result.stderr);
    assert.equal(requests[0].headers["if-match"], undefined);
  }));
for (const ifMatch of ['"7"', 'W/"7"', "*", "unquoted", "café", "a\tb"])
  test(`budget-allocate: raw If-Match ${JSON.stringify(ifMatch)}`, () =>
    fixture(async ({ run, requests }) => {
      sent(await run(["--yes", "--if-match", ifMatch]), requests);
      assert.equal(requests[0].headers["if-match"], ifMatch);
    }));
for (const ifMatch of ["", " ", "a\nb", "a\rb", "a\u007fb", "a\u001bb", "Ā", "😀"])
  test(`budget-allocate: unrepresentable If-Match ${JSON.stringify(ifMatch)}`, () =>
    fixture(async ({ run, requests }) => {
      rejected(await run(["--yes", "--if-match", ifMatch]), requests, /--if-match.*transportable/i);
    }));
for (const [args, diagnostic] of [
  [[], /budget allocate.*UUID/i],
  [[ID, "extra"], /budget allocate.*UUID/i],
  [["bad"], /budget allocate.*UUID/i],
  [[`${ID}\n`], /budget allocate.*UUID/i],
  [[ID], /--input.*required/],
  [[ID, "--input"], /--input/],
  [[ID, "--unknown"], /unknown flag/i],
  [[ID, "--output", "yaml"], /--output must/],
])
  test(`budget-allocate: invocation ${JSON.stringify(args)}`, () =>
    fixture(async ({ invoke, requests }) => rejected(await invoke(args), requests, diagnostic)));
for (const [flag, value, diagnostic] of [
  ["--workspace", "bad", /--workspace.*UUID/],
  ["--idempotency-key", `${KEY}\n`, /--idempotency-key.*UUID/],
])
  test(`budget-allocate: malformed ${flag}`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes", flag, value]), requests, diagnostic)));
for (const credential of ["absent", "expired"])
  test(`budget-allocate: ${credential} credential preflight`, () =>
    fixture(
      async ({ run, requests }) => rejected(await run(["--yes"]), requests, /auth login|authenticated|expired/i, 3),
      { credential },
    ));
test("budget-allocate: missing workspace", () =>
  fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /workspace/i, 1), { config: {} }));
test("budget-allocate: nonTTY needs yes after preview and sends nothing", () =>
  fixture(async ({ run, requests }) => {
    const result = await run(["--quiet"]);
    rejected(result, requests, /noninteractive writes require --yes/);
    assert.match(result.stderr, /^PUT \/v1\/budgets\//);
    assert.match(result.stderr, /Idempotency-Key:.*\nPayload:/);
  }));

const invalidInputs = [
  ["null", null],
  ["array", []],
  ["missing allocations", {}],
  ["null allocations", { allocations: null }],
  ["extra root", { ...INPUT, extra: 1 }],
  ["nonarray", { allocations: {} }],
  ["null entry", { allocations: [null] }],
  ["array entry", { allocations: [[]] }],
];
for (const key of ["categoryId", "planned", "rolloverPolicy"]) {
  const missing = { ...ENTRY };
  delete missing[key];
  invalidInputs.push(
    [`missing ${key}`, { allocations: [missing] }],
    [`null ${key}`, { allocations: [{ ...ENTRY, [key]: null }] }],
  );
}
for (const [key, value] of [
  ["categoryId", "bad"],
  ["categoryId", `${ID}\n`],
  ["rolloverPolicy", "other"],
  ["rolloverPolicy", "none\n"],
  ["rolloverTargetId", "bad"],
  ["rolloverTargetId", 1],
  ["actual", MONEY],
  ["extra", true],
])
  invalidInputs.push([`${key} ${JSON.stringify(value)}`, { allocations: [{ ...ENTRY, [key]: value }] }]);
for (const planned of [
  null,
  [],
  {},
  { currency: "USD" },
  { amountMinor: "1" },
  { ...MONEY, extra: 1 },
  ...[1, "+1", "1.0", "1e3", " 1", "1\n", "", "١", "１", "−1"].map((amountMinor) => ({ ...MONEY, amountMinor })),
  ...[null, 1, "usd", "US", "USDD", "USD\n", "ＵＳＤ"].map((currency) => ({ ...MONEY, currency })),
])
  invalidInputs.push([`planned ${JSON.stringify(planned)}`, { allocations: [{ ...ENTRY, planned }] }]);
for (const [label, input] of invalidInputs)
  test(`budget-allocate: strict local input ${label}`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /--input|JSON object/i), { input }));
for (const [label, raw] of [
  ["malformed JSON", "{"],
  ["fatal UTF8", Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])],
])
  test(`budget-allocate: ${label}`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /JSON|UTF-8|UTF8/i), { raw }));
test("budget-allocate: regular input file required", () =>
  fixture(async ({ run, requests, dir }) => rejected(await run(["--yes", "--input", dir]), requests, /regular file/i)));
test("budget-allocate: missing input file", () =>
  fixture(async ({ run, requests, dir }) =>
    rejected(await run(["--yes", "--input", join(dir, "missing")]), requests, /--input|read|file/i),
  ));
for (const bytes of [65536, 65537]) {
  const json = JSON.stringify({ allocations: [] });
  // Multibyte JSON whitespace is invalid: use valid ASCII whitespace and assert actual bytes.
  const raw = json + " ".repeat(bytes - Buffer.byteLength(json));
  test(`budget-allocate: actual ${bytes} byte input boundary`, () =>
    fixture(
      async ({ run, requests, path }) => {
        assert.equal(readFileSync(path).byteLength, bytes);
        const result = await run(["--yes"]);
        if (bytes === 65536) sent(result, requests);
        else rejected(result, requests, /64|65536|large|size/i);
      },
      { raw },
    ));
}
for (const bytes of [65536, 65537]) {
  const json = JSON.stringify({ allocations: [], é: "😀" });
  const raw = json + " ".repeat(bytes - Buffer.byteLength(json));
  test(`budget-allocate: UTF8 byte count ${bytes}, not character count`, () =>
    fixture(
      async ({ run, requests, path }) => {
        assert.equal(readFileSync(path).byteLength, bytes);
        assert.ok(raw.length < bytes);
        const result = await run(["--yes"]);
        // At the limit decoding succeeds and strict schema rejects the extra field.
        // One byte over must instead fail in the shared bounded reader.
        rejected(
          result,
          requests,
          bytes === 65536 ? /does not match UpsertBudgetAllocationsRequest/ : /at most 64 KiB/,
        );
      },
      { raw },
    ));
}
for (const [label, input] of [
  ["empty", { allocations: [] }],
  ["repeated category, signed huge and mixed currency", INPUT],
  ...["0", "-0", "0001", "-0001", "900719925474099312345678901234567890"].map((amountMinor) => [
    amountMinor,
    { allocations: [{ ...ENTRY, planned: { ...MONEY, amountMinor } }] },
  ]),
  ...["none", "surplus", "deficit", "both", "to_savings", "to_fund", "to_category"].map((rolloverPolicy) => [
    rolloverPolicy,
    { allocations: [{ categoryId: ID, planned: MONEY, rolloverPolicy }] },
  ]),
  ["UUID target", { allocations: [{ ...ENTRY, rolloverTargetId: KEY }] }],
])
  test(`budget-allocate: structural-only valid ${label}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests);
        assert.deepEqual(JSON.parse(requests[0].body), input);
        assert.deepEqual(JSON.parse(result.stdout), BUDGET);
      },
      { input },
    ));

for (const output of ["table", "csv", "json"])
  test(`budget-allocate: ${output} controls and singleton output`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", output]);
        sent(result, requests);
        if (output === "json")
          assert.deepEqual(JSON.parse(result.stdout), { ...BUDGET, name: '=sum("x",1)\n\u001b[31m\u202eevil' });
        else {
          for (const label of ["ID", "NAME", "METHOD", "PERIOD START", "PERIOD END", "CURRENCY", "VERSION"])
            assert.ok(result.stdout.includes(label));
          assert.doesNotMatch(result.stdout, /PLANNED|ACTUAL|AVAILABLE|UTILIZATION|PROJECTION/);
          assert.ok(!result.stdout.includes("\u001b"));
          assert.ok(!result.stdout.includes("\u202e"));
          if (output === "csv") assert.ok(result.stdout.includes('"=sum(""x"",1)'));
        }
      },
      { response: { ...BUDGET, name: '=sum("x",1)\n\u001b[31m\u202eevil' } },
    ));
for (const output of ["table", "csv", "json"])
  test(`budget-allocate: quiet overrides ${output}`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes", "--quiet", "--output", output]);
      sent(result, requests);
      assert.equal(result.stdout, `${WORKSPACE}\n`);
    }));
test("budget-allocate: explicit output wins config", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--output", "json"]);
      sent(result, requests);
      assert.deepEqual(JSON.parse(result.stdout), BUDGET);
    },
    { config: { workspace_id: WORKSPACE, output: "csv" } },
  ));

const invalidResponses = [
  ["null root", null],
  ["array root", []],
  ["extra root", { ...BUDGET, extra: true }],
];
for (const key of Object.keys(BUDGET)) {
  const missing = { ...BUDGET };
  delete missing[key];
  invalidResponses.push([`missing ${key}`, missing], [`null ${key}`, { ...BUDGET, [key]: null }]);
}
for (const [key, value] of [
  ["id", "bad"],
  ["name", 1],
  ["method", "other"],
  ["periodStart", "2023-02-29"],
  ["periodEnd", "2024-01-01\n"],
  ["currency", "usd"],
  ["version", 0],
  ["version", 1.5],
  ["allocations", [null]],
])
  invalidResponses.push([`${key} ${JSON.stringify(value)}`, { ...BUDGET, [key]: value }]);
for (const key of ["categoryId", "planned", "actual", "available", "rolloverPolicy"]) {
  const missing = { ...BUDGET.allocations[0] };
  delete missing[key];
  invalidResponses.push(
    [`entry missing ${key}`, { ...BUDGET, allocations: [missing] }],
    [`entry null ${key}`, { ...BUDGET, allocations: [{ ...BUDGET.allocations[0], [key]: null }] }],
  );
}
for (const field of ["planned", "actual", "available"])
  for (const money of [
    { ...MONEY, extra: true },
    { ...MONEY, amountMinor: 1 },
    { ...MONEY, currency: "usd" },
    { ...MONEY, amountMinor: "1\n" },
  ])
    invalidResponses.push([
      `${field} ${JSON.stringify(money)}`,
      { ...BUDGET, allocations: [{ ...BUDGET.allocations[0], [field]: money }] },
    ]);
for (const [label, response] of invalidResponses)
  test(`budget-allocate: malformed Budget ${label}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected budget/i);
      },
      { response },
    ));
for (const status of [200, 201, 202, 206])
  test(`budget-allocate: generic JSON ${status}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests);
        assert.deepEqual(JSON.parse(result.stdout), BUDGET);
      },
      { status },
    ));
for (const [status, responseRaw, contentType] of [
  [204, "", "application/json"],
  [200, "{", "application/json"],
  [200, "text", "text/plain"],
])
  test(`budget-allocate: malformed transport ${status}/${contentType}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /Savia API/);
      },
      { status, responseRaw, contentType },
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
  test(`budget-allocate: HTTP ${status}, one attempt`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, exit);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /Error:/);
        assert.ok(!result.stderr.includes(TOKEN));
        if (status === 401) assert.match(result.stderr, /not logged in or token expired.*auth login/i);
        if (status === 403) assert.match(result.stderr, /budgets:write/);
      },
      {
        status,
        contentType: "application/problem+json",
        response: {
          type: "about:blank",
          title: "Synthetic failure",
          status,
          code: "synthetic",
          traceId: "fixture-trace",
          requiredScope: "budgets:write",
        },
      },
    ));
test("budget-allocate: timeout once after write, no retry", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "100" });
      sent(result, requests, 1);
      assert.match(result.stderr, /timed out/i);
      assert.equal(result.stdout, "");
    },
    {
      reply(_req, res) {
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(BUDGET));
        }, 250);
      },
    },
  ));

test("budget-allocate: failure diagnostics preserve assertion identity and redact/cap only evidence", async () => {
  const secret = "private-diagnostic-secret";
  let original;
  await assert.rejects(
    fixture(async ({ apiUrl, requests }) => {
      for (let i = 0; i < 10; i++)
        await fetch(`${apiUrl}/?token=${secret}`, {
          method: "POST",
          body: secret,
          headers: { authorization: secret, cookie: secret },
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
      assert.equal(error.actual, 10);
      assert.equal(error.expected, 0);
      assert.equal(error.operator, "strictEqual");
      const evidence = error.message.split("\nFixture diagnostics: ")[1];
      const summary = JSON.parse(evidence);
      assert.equal(summary.totalArrivals, 10);
      assert.equal(summary.requestCount, 10);
      assert.equal(summary.arrivals.length, 8);
      assert.equal(summary.arrivals[0].path, "/");
      assert.equal(summary.arrivals[0].bodyBytes, Buffer.byteLength(secret));
      assert.equal(summary.arrivals[0].headers.authorization, true);
      assert.ok(error.stack.includes(evidence));
      assert.doesNotMatch(evidence, /private-diagnostic-secret|cookie|token=/);
      const diagnostics = fixtureDiagnostics();
      diagnostics.arrival({ method: secret, url: `/${secret}?${secret}`, headers: {} }, { once() {} });
      for (let i = 0; i < 10; i++) diagnostics.result({ status: 3, stdout: secret, stderr: secret });
      diagnostics.attach(error, 1);
      const extra = JSON.parse(error.message.split("\nFixture diagnostics: ").at(-1));
      assert.equal(extra.totalCliResults, 10);
      assert.equal(extra.cli.length, 8);
      assert.equal(extra.arrivals[0].path, "[redacted]");
      assert.doesNotMatch(JSON.stringify(extra), /private-diagnostic-secret/);
      return true;
    },
  );
});
