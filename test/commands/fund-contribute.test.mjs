import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as schema from "../../dist/commands/transaction-schema.mjs";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const TOKEN = `svt_${"a".repeat(43)}`;
const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const ROUTE = `/v1/funds/${ID}/contributions`;
const MONEY = { amountMinor: "-000900719925474099312345678901", currency: "USD" };
const INPUT = { accountId: WORKSPACE, amount: MONEY, occurredAt: "2024-02-29T23:45:01.123456+05:30" };
// A legitimate response is not required to equal the request or have fund_contribution type.
const TRANSACTION = {
  id: KEY,
  accountId: ID,
  type: "refund",
  status: "reconciled",
  amount: { amountMinor: "0001", currency: "BHD" },
  occurredAt: "2026-01-15T23:45:01-05:00",
  createdAt: "2026-01-16T04:45:01Z",
  updatedAt: "2026-01-16T04:45:01+00:00",
  version: 2,
};
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;

// Count every arrival, including unexpected paths/methods. Only metadata enters diagnostics.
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
        userAgent: ["Go-http-client/1.1", "node", "undici"].includes(req.headers["user-agent"])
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
    input = INPUT,
    raw,
    response = TRANSACTION,
    status = 201,
    contentType = "application/json",
    responseRaw,
    config = { workspace_id: WORKSPACE },
    credential = "valid",
    reply,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-fund-contribute-"));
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
            scopes: ["transactions:write", "budgets:write"],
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
      LC_ALL: "en_US.UTF-8",
    };
    const argsFor = (args) => ["fund", "contribute", ID, "--input", path, ...args];
    const run = (args = [], overrides = {}) =>
      runCliAsync(argsFor(args), { ...env, ...overrides }).then(diagnostics.result);
    const invoke = (args) => runCliAsync(["fund", "contribute", ...args], env).then(diagnostics.result);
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
  assert.ok(!result.stderr.includes("invalid invocation"), "must reach command-local validation");
  assert.ok(!result.stderr.includes(TOKEN));
  assert.equal(requests.length, 0);
}
function sent(result, requests, exit = 0) {
  assert.equal(result.status, exit);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, ROUTE);
  assert.equal(requests[0].headers["if-match"], undefined);
}
function validator() {
  assert.equal(
    typeof schema.isCreateFundContributionRequest,
    "function",
    "missing CreateFundContributionRequest validator export",
  );
  return schema.isCreateFundContributionRequest;
}
const validInputs = [
  ["required only", INPUT],
  ["null notes", { ...INPUT, notes: null }],
  ["empty notes", { ...INPUT, notes: "" }],
  ["500 astral code points", { ...INPUT, notes: "😀".repeat(500) }],
  ["unescaped raw notes", { ...INPUT, notes: "Safe\u001b[2J\n\u202ename" }],
  ["uppercase UUID", { ...INPUT, accountId: WORKSPACE.toUpperCase() }],
  ["century leap day", { ...INPUT, occurredAt: "2000-02-29T00:00:00Z" }],
  ["negative offset", { ...INPUT, occurredAt: "2024-02-29T00:00:00.000001-05:30" }],
  ...["0", "-0", "0001", "-0001", "900719925474099312345678901234567890"].map((amountMinor) => [
    `raw integer ${amountMinor}`,
    { ...INPUT, amount: { amountMinor, currency: "ZZZ" } },
  ]),
];
const invalidInputs = [
  ["null", null],
  ["array", []],
  ["boolean", false],
  ["number", 1],
  ["string", "private-input"],
  ["empty", {}],
];
for (const key of Object.keys(INPUT)) {
  const missing = { ...INPUT };
  delete missing[key];
  invalidInputs.push([`missing ${key}`, missing], [`null ${key}`, { ...INPUT, [key]: null }]);
}
for (const [key, values] of [
  ["accountId", [false, 1, {}, "bad", ID.slice(1), `${ID}0`]],
  [
    "occurredAt",
    [
      false,
      1,
      {},
      "2024-01-01",
      "2024-01-01T00:00:00",
      "1900-02-29T00:00:00Z",
      "2023-02-29T00:00:00Z",
      "2024-04-31T00:00:00Z",
      "2024-00-01T00:00:00Z",
      "2024-13-01T00:00:00Z",
      "2024-01-00T00:00:00Z",
      "2024-01-01T24:00:00Z",
      "2024-01-01T00:60:00Z",
      "2024-01-01T00:00:61Z",
      "2024-01-01T00:00:00+24:00",
      "2024-01-01T00:00:00+00:60",
      "2024-01-01T00:00:00.Z",
    ],
  ],
  ["notes", [false, 1, {}, [], "😀".repeat(501)]],
])
  for (const [index, value] of values.entries())
    invalidInputs.push([`${key} invalid ${index}`, { ...INPUT, [key]: value }]);
for (const key of ["type", "status", "id", "fundId", "categoryId", "description", "tagIds", "splits", "extra"])
  invalidInputs.push([`extra ${key}`, { ...INPUT, [key]: "private-input" }]);
for (const [index, amount] of [
  null,
  [],
  {},
  { currency: "USD" },
  { amountMinor: "1" },
  { ...MONEY, extra: true },
  ...[false, 1, "", "+1", "1.0", "1e3", " 1", "١", "１", "−1"].map((amountMinor) => ({ ...MONEY, amountMinor })),
  ...[null, false, 1, "usd", "US", "USDD", "ＵＳＤ"].map((currency) => ({ ...MONEY, currency })),
].entries())
  invalidInputs.push([`Money invalid ${index}`, { ...INPUT, amount }]);
for (const suffix of ["\n", "\r", "\u2028", "\u2029"]) {
  invalidInputs.push(
    [`UUID suffix ${JSON.stringify(suffix)}`, { ...INPUT, accountId: WORKSPACE + suffix }],
    [`time suffix ${JSON.stringify(suffix)}`, { ...INPUT, occurredAt: INPUT.occurredAt + suffix }],
    [`integer suffix ${JSON.stringify(suffix)}`, { ...INPUT, amount: { ...MONEY, amountMinor: "1" + suffix } }],
    [`currency suffix ${JSON.stringify(suffix)}`, { ...INPUT, amount: { ...MONEY, currency: "USD" + suffix } }],
  );
}
for (const [label, input] of validInputs) {
  test(`fund-contribute validator: accepts ${label} without mutation`, () => {
    const before = JSON.stringify(input);
    assert.equal(validator()(input), true);
    assert.equal(JSON.stringify(input), before);
  });
  test(`fund-contribute: sends structural-only ${label} verbatim`, () =>
    fixture(
      async ({ run, requests }) => {
        sent(await run(["--yes", "--output", "json"]), requests);
        assert.equal(requests[0].body, JSON.stringify(input));
      },
      { input },
    ));
}
for (const [label, input] of invalidInputs) {
  test(`fund-contribute validator: rejects ${label}`, () => assert.equal(validator()(input), false));
  test(`fund-contribute: rejects ${label} locally without disclosure`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        rejected(result, requests, /--input|JSON object/i);
        assert.ok(!result.stderr.includes("private-input"));
      },
      { input },
    ));
}
test("fund-contribute validator: explicitly undefined optional notes is not omission", () =>
  assert.equal(validator()({ ...INPUT, notes: undefined }), false));

test("fund-contribute: exact keyed POST, raw JSON, flushed preview and unchanged local state", () =>
  fixture(async ({ recorded, requests, dir }) => {
    const paths = ["config.json", "credentials.json"].map((name) => join(dir, name));
    const before = paths.map((path) => readFileSync(path));
    const result = await recorded(["--yes", "--workspace", KEY, "--idempotency-key", KEY, "--output", "json"]);
    sent(result, requests);
    assert.deepEqual(JSON.parse(result.stdout), TRANSACTION);
    const request = requests[0];
    assert.equal(request.body, JSON.stringify(INPUT));
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers["x-workspace-id"], KEY);
    assert.equal(request.headers["idempotency-key"], KEY);
    assert.equal(request.headers["content-type"], "application/json");
    assert.equal(request.preview, result.stderr);
    assert.ok(result.stderr.startsWith(`POST ${ROUTE}\nWorkspace: ${KEY}\nIdempotency-Key: ${KEY}\n`));
    assert.equal(result.stderr.split(`Idempotency-Key: ${KEY}`).length, 2);
    assert.ok(result.stderr.includes(MONEY.amountMinor));
    assert.ok(!result.stderr.includes(TOKEN));
    assert.deepEqual(
      paths.map((path) => readFileSync(path)),
      before,
    );
  }));
for (const output of ["table", "json", "csv"])
  test(`fund-contribute: quiet ${output} retains flushed preview and one generated key`, () =>
    fixture(async ({ recorded, requests }) => {
      const result = await recorded(["--yes", "--quiet", "--output", output]);
      sent(result, requests);
      assert.equal(result.stdout, `${KEY}\n`);
      const key = requests[0].headers["idempotency-key"];
      assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.equal(result.stderr.split(`Idempotency-Key: ${key}`).length, 2);
      assert.equal(requests[0].preview, result.stderr);
    }));
test("fund-contribute: nonTTY previews before rejecting zero arrivals", () =>
  fixture(async ({ run, requests }) => {
    const result = await run(["--quiet"]);
    rejected(result, requests, /noninteractive writes require --yes/);
    assert.match(result.stderr, /^POST \/v1\/funds\//);
    assert.match(result.stderr, /Idempotency-Key:.*\nPayload:/);
  }));
for (const [args, diagnostic] of [
  [[], /fund contribute.*UUID/i],
  [[ID, "extra"], /fund contribute.*UUID/i],
  [["bad"], /fund contribute.*UUID/i],
  [[ID], /--input.*required/],
  [[ID, "--input"], /--input/],
  ...[
    "--if-match",
    "--unknown",
    "--cursor",
    "--all",
    "--limit",
    "--status",
    "--account-id",
    "--category-id",
    "--from",
    "--to",
    "--query",
    "--scope",
    "--reason",
  ].map((flag) => [[ID, flag, "private-flag"], /unknown flag/i]),
  [[ID, "--output", "yaml"], /--output must/],
])
  test(`fund-contribute: command-local invocation ${JSON.stringify(args)}`, () =>
    fixture(async ({ invoke, requests }) => {
      rejected(await invoke(args), requests, diagnostic);
    }));
for (const suffix of ["\n", "\r", "\u2028", "\u2029"])
  test(`fund-contribute: whole positional UUID ${JSON.stringify(suffix)}`, () =>
    fixture(async ({ invoke, requests }) =>
      rejected(await invoke([ID + suffix, "--yes"]), requests, /fund contribute.*UUID/i),
    ));
for (const [flag, value] of [
  ["--workspace", "bad"],
  ["--idempotency-key", "bad"],
  ...["\n", "\r", "\u2028", "\u2029"].flatMap((suffix) => [
    ["--workspace", WORKSPACE + suffix],
    ["--idempotency-key", KEY + suffix],
  ]),
])
  test(`fund-contribute: malformed ${flag} ${JSON.stringify(value)}`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes", flag, value]), requests, /UUID/)));
for (const credential of ["absent", "expired"])
  test(`fund-contribute: ${credential} credentials before network`, () =>
    fixture(
      async ({ run, requests }) => rejected(await run(["--yes"]), requests, /auth login|authenticated|expired/i, 3),
      { credential },
    ));
for (const [label, config, exit, diagnostic] of [
  ["missing workspace", {}, 1, /no active workspace/i],
  ["invalid workspace", { workspace_id: "bad" }, 1, /workspace|config/i],
  ["invalid output", { workspace_id: WORKSPACE, output: "yaml" }, 1, /output|config/i],
])
  test(`fund-contribute: ${label}`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, diagnostic, exit), { config }));
for (const name of ["config.json", "credentials.json"])
  test(`fund-contribute: malformed ${name} before zero arrivals`, () =>
    fixture(async ({ run, requests, dir }) => {
      writeFileSync(join(dir, name), '{"private-local-data":', { mode: 0o600 });
      const result = await run(["--yes"]);
      rejected(result, requests, /config|credential/i, 1);
      assert.ok(!result.stderr.includes("private-local-data"));
    }));
for (const flag of ["--workspace", "--idempotency-key", "--output"])
  test(`fund-contribute: missing ${flag} value`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes", flag]), requests, /requires|value|must/i)));
for (const [label, raw] of [
  ["malformed JSON", '{"private-input":'],
  ["fatal UTF8", Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])],
])
  test(`fund-contribute: ${label} file is redacted`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        rejected(result, requests, /JSON|UTF-8|UTF8/i);
        assert.ok(!result.stderr.includes("private-input"));
      },
      { raw },
    ));
test("fund-contribute: regular nonblocking file required", () =>
  fixture(async ({ run, requests, dir }) => rejected(await run(["--yes", "--input", dir]), requests, /regular file/i)));
test("fund-contribute: missing file is a stable local error", () =>
  fixture(async ({ run, requests, dir }) =>
    rejected(await run(["--yes", "--input", join(dir, "missing")]), requests, /--input|read|file/i),
  ));
for (const multibyte of [false, true])
  for (const bytes of [65536, 65537]) {
    const input = multibyte ? { ...INPUT, notes: "é😀" } : INPUT;
    const json = JSON.stringify(input);
    const raw = json + " ".repeat(bytes - Buffer.byteLength(json));
    test(`fund-contribute: exact ${bytes} actual bytes, multibyte ${multibyte}`, () =>
      fixture(
        async ({ run, requests, path }) => {
          assert.equal(Buffer.byteLength(raw), bytes);
          assert.equal(readFileSync(path).byteLength, bytes);
          if (multibyte) assert.ok(raw.length < bytes);
          const result = await run(["--yes"]);
          if (bytes === 65536) {
            sent(result, requests);
            assert.equal(requests[0].body, JSON.stringify(input));
          } else rejected(result, requests, /64 KiB|65536|large|size/i);
        },
        { raw },
      ));
  }
const richResponse = {
  ...TRANSACTION,
  description: 'Daily, "cash"\n\u001b[31m\u202e',
  notes: "😀".repeat(2000),
  categoryId: null,
  payeeId: WORKSPACE,
  receiptId: null,
  reconciliationId: ID,
  tagIds: [KEY, ID],
  source: "cli",
  splits: [
    { amount: { amountMinor: "-0", currency: "JPY" }, categoryId: KEY, notes: "😀".repeat(500), tagIds: [WORKSPACE] },
  ],
  baseCurrencyAmount: {
    original: MONEY,
    converted: { amountMinor: "0002", currency: "COP" },
    rate: "0.000000123456789",
    rateDate: "2024-02-29",
    rateSource: "contract",
  },
};
for (const output of ["table", "json", "csv"])
  test(`fund-contribute: ${output} renders returned strict Transaction, not input`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", output]);
        sent(result, requests);
        if (output === "json") assert.deepEqual(JSON.parse(result.stdout), richResponse);
        else {
          for (const label of ["ID", "TYPE", "STATUS", "ACCOUNT ID", "AMOUNT", "OCCURRED AT", "DESCRIPTION"])
            assert.ok(result.stdout.includes(label));
          assert.ok(result.stdout.includes(TRANSACTION.occurredAt));
          assert.ok(result.stdout.includes("refund"));
          assert.ok(!result.stdout.includes("\u001b"));
          assert.ok(!result.stdout.includes("\u202e"));
          assert.ok(result.stdout.includes("\\u000a\\u001b[31m\\u202e"));
          if (output === "csv") assert.ok(result.stdout.includes('"Daily, ""cash""'));
        }
      },
      { response: richResponse, config: { workspace_id: WORKSPACE, output: "csv" } },
    ));
test("fund-contribute: configured output applies when not overridden", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"]);
      sent(result, requests);
      assert.match(result.stdout, /^ID,TYPE,STATUS,ACCOUNT ID,AMOUNT,OCCURRED AT,DESCRIPTION\n/);
    },
    { config: { workspace_id: WORKSPACE, output: "csv" } },
  ));
test("fund-contribute: preview escapes controls without changing notes", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--quiet"]);
      sent(result, requests);
      assert.equal(JSON.parse(requests[0].body).notes, "Safe\u001b[2J\n\u202ename");
      assert.ok(!result.stderr.includes("\u001b"));
      assert.ok(!result.stderr.includes("\u202e"));
      assert.ok(!result.stderr.includes(TOKEN));
    },
    { input: { ...INPUT, notes: "Safe\u001b[2J\n\u202ename" } },
  ));
for (const type of ["income", "expense", "adjustment", "refund", "debt_payment", "fund_contribution"])
  test(`fund-contribute: legitimate returned type ${type}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests);
        assert.deepEqual(JSON.parse(result.stdout), { ...TRANSACTION, type });
      },
      { response: { ...TRANSACTION, type } },
    ));
const invalidResponses = [
  ["null", null],
  ["array", []],
  ["envelope", { transaction: TRANSACTION }],
  ["extra root", { ...TRANSACTION, extra: true }],
];
for (const key of Object.keys(TRANSACTION)) {
  const missing = { ...TRANSACTION };
  delete missing[key];
  invalidResponses.push([`missing ${key}`, missing], [`null ${key}`, { ...TRANSACTION, [key]: null }]);
}
for (const [key, value] of [
  ["id", "bad"],
  ["accountId", false],
  ["type", "transfer"],
  ["status", "other"],
  ["version", 0],
  ["version", 1.5],
  ["amount", { ...MONEY, extra: true }],
  ["amount", { ...MONEY, amountMinor: 1 }],
  ["amount", { ...MONEY, currency: "usd" }],
  ["occurredAt", "2023-02-29T00:00:00Z"],
  ["createdAt", 1],
  ["updatedAt", "yesterday"],
  ["notes", "😀".repeat(2001)],
  ["description", "😀".repeat(501)],
  ["categoryId", "bad"],
  ["source", "other"],
  ["tagIds", [KEY, KEY]],
  ["splits", [null]],
  ["splits", [{ amount: MONEY, categoryId: KEY, extra: true }]],
  ["baseCurrencyAmount", { ...richResponse.baseCurrencyAmount, rateDate: "2023-02-29" }],
])
  invalidResponses.push([`field ${key} ${invalidResponses.length}`, { ...TRANSACTION, [key]: value }]);
for (const [label, response] of invalidResponses)
  test(`fund-contribute: malformed Transaction ${label}, no retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected transaction/i);
      },
      { response },
    ));
for (const status of [200, 201, 202])
  test(`fund-contribute: inherited successful JSON ${status}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests);
        assert.deepEqual(JSON.parse(result.stdout), TRANSACTION);
      },
      { status },
    ));
for (const [status, responseRaw, contentType] of [
  [204, "", "application/json"],
  [201, "{", "application/json"],
  [201, "text", "text/plain"],
])
  test(`fund-contribute: malformed successful transport ${status}/${contentType}`, () =>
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
  [418, 1],
])
  test(`fund-contribute: HTTP ${status} one arrival and mapped exit ${exit}`, () =>
    fixture(
      async ({ run, recorded, requests }) => {
        const result = status === 401 ? await recorded(["--yes"]) : await run(["--yes"]);
        sent(result, requests, exit);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /Error:/);
        assert.ok(!result.stderr.includes(TOKEN));
        if (status === 403) assert.match(result.stderr, /budgets:write/);
        if (status === 401) {
          const preview = requests[0].preview;
          const key = requests[0].headers["idempotency-key"];
          assert.equal(typeof preview, "string");
          assert.equal(typeof key, "string");
          assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
          const expectedPreview = [
            `POST ${ROUTE}`,
            `Workspace: ${WORKSPACE}`,
            `Idempotency-Key: ${key}`,
            `Payload: ${JSON.stringify(INPUT, null, 2).replaceAll("\n", "\\u000a")}`,
            "",
          ].join("\n");
          assert.equal(preview, expectedPreview);
          assert.equal(result.stderr, `${preview}Error: not logged in or token expired — run 'savia auth login'.\n`);
          assert.ok(!result.stderr.includes("private-api-detail"));
        }
      },
      {
        status,
        contentType: "application/problem+json",
        response: {
          type: "about:blank",
          title: "private-api-detail",
          detail: "private-api-detail",
          status,
          code: "synthetic",
          traceId: "test",
          requiredScope: "budgets:write",
        },
      },
    ));
test("fund-contribute: timeout after one arrival without retry", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "100" });
      sent(result, requests, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /timed out/i);
    },
    {
      reply(_req, res) {
        setTimeout(() => {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify(TRANSACTION));
        }, 250);
      },
    },
  ));
test("fund-contribute: socket drop after one arrival without retry", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"]);
      sent(result, requests, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /network|connect|reach|request|fetch/i);
    },
    {
      reply(req) {
        req.socket.destroy();
      },
    },
  ));

test("fund-contribute: bounded diagnostics preserve assertion identity and cached stack", async () => {
  const secret = "private-diagnostic-secret";
  let original, originalMessage, originalStack;
  await assert.rejects(
    fixture(async ({ apiUrl, requests }) => {
      for (let i = 0; i < 10; i++)
        await fetch(`${apiUrl}/?token=${secret}`, {
          method: "POST",
          body: secret,
          headers: { authorization: secret, cookie: secret, "user-agent": secret },
        });
      try {
        assert.equal(requests.length, 0);
      } catch (error) {
        original = error;
        originalMessage = error.message;
        originalStack = error.stack;
        throw error;
      }
    }),
    (error) => {
      assert.equal(error, original);
      assert.equal(error.actual, 10);
      assert.equal(error.expected, 0);
      assert.equal(error.operator, "strictEqual");
      assert.ok(error.message.startsWith(originalMessage));
      assert.ok(error.stack.startsWith(originalStack));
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
      assert.ok(!evidence.includes(secret));
      assert.ok(!evidence.includes("cookie"));
      assert.ok(!evidence.includes("token="));
      const diagnostics = fixtureDiagnostics();
      diagnostics.arrival({ method: secret, url: `/${secret}?${secret}`, headers: {} }, { once() {} });
      for (let i = 0; i < 10; i++) diagnostics.result({ status: 3, stdout: secret, stderr: secret });
      diagnostics.attach(error, 1);
      const extra = JSON.parse(error.message.split("\nFixture diagnostics: ").at(-1));
      assert.equal(extra.totalCliResults, 10);
      assert.equal(extra.cli.length, 8);
      assert.equal(extra.arrivals[0].path, "[redacted]");
      assert.equal(extra.arrivals[0].method, "[redacted]");
      assert.ok(!JSON.stringify(extra).includes(secret));
      return true;
    },
  );
});
test("fund-contribute: enriched failure evidence is visible to the actual Node reporter", async () => {
  const script = `import assert from 'node:assert/strict'; import test from 'node:test';
    const ROUTE = ${JSON.stringify(ROUTE)};
    const fixtureDiagnostics = ${fixtureDiagnostics.toString()};
    test('synthetic count failure', () => {
      const diagnostics = fixtureDiagnostics();
      const event = diagnostics.arrival({ method: 'POST', url: ROUTE + '?token=private-reporter-secret',
        headers: { authorization: 'private-reporter-secret' } }, { once() {} });
      event.bodyBytes = 23;
      try { assert.equal(1, 0); } catch (error) { void error.stack; diagnostics.attach(error, 1); throw error; }
    });`;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", script], {
      env: { ...process.env, NODE_OPTIONS: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.once("error", reject);
    child.once("close", (status) => resolve({ status, output }));
  });
  assert.equal(result.status, 1);
  assert.ok(result.output.includes("Fixture diagnostics:"));
  assert.ok(result.output.includes('"totalArrivals":1'));
  assert.ok(!result.output.includes("private-reporter-secret"));
});
