import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import { confirmSensitiveWrite, WriteCancelledError } from "../../dist/cli/sensitive-write.mjs";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const TOKEN = `svt_${"a".repeat(43)}`;
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const INPUT = {
  type: "expense",
  accountId: WORKSPACE,
  amount: { amountMinor: "-0001234", currency: "USD" },
  occurredAt: "2026-01-15T23:45:01.123-05:00",
};
const TRANSACTION = {
  id: KEY,
  ...INPUT,
  status: "confirmed",
  createdAt: "2026-01-16T04:45:01Z",
  updatedAt: "2026-01-16T04:45:01+00:00",
  version: 1,
};
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;

async function fixture(
  fn,
  { input = INPUT, raw, config = { workspace_id: WORKSPACE }, credential = "valid", reply } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-transaction-add-"));
  const requests = [];
  const rootProbes = [];
  const stderrPath = join(dir, "preview.log");
  let fileBacked = false;
  const api = await startFakeApi(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    // Only the already observed empty, unauthenticated Go root GET is excluded.
    if (
      req.method === "GET" &&
      req.url === "/" &&
      body === "" &&
      req.headers["user-agent"] === "Go-http-client/1.1" &&
      req.headers.authorization === undefined &&
      req.headers["x-workspace-id"] === undefined
    ) {
      rootProbes.push(req.url);
      res.writeHead(404);
      res.end();
      return;
    }
    requests.push({
      method: req.method,
      path: req.url,
      body,
      headers: req.headers,
      preview: fileBacked ? readFileSync(stderrPath, "utf8") : undefined,
    });
    if (reply) return reply(req, res, requests);
    res.writeHead(201, { "content-type": "application/json", etag: '"version-1"' });
    res.end(JSON.stringify(TRANSACTION));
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
            scopes: ["transactions:write"],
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
    const argsFor = (args) => ["transaction", "add", "--input", path, ...args];
    const run = (args = [], overrides = {}) => runCliAsync(argsFor(args), { ...env, ...overrides });
    const invoke = (args) => runCliAsync(["transaction", "add", ...args], env);
    // File-backed stderr is observable at request arrival without cross-pipe scheduling assumptions.
    const recorded = async (args) => {
      const fd = openSync(stderrPath, "w", 0o600);
      fileBacked = true;
      try {
        const childEnv = Object.fromEntries(
          Object.entries({ ...process.env, ...env }).filter(([, value]) => value !== undefined),
        );
        return await new Promise((resolve, reject) => {
          const child = spawn(
            process.execPath,
            [new URL("../../dist/cli.mjs", import.meta.url).pathname, ...argsFor(args)],
            {
              env: childEnv,
              stdio: ["ignore", "pipe", fd],
            },
          );
          let stdout = "";
          child.stdout.on("data", (chunk) => {
            stdout += chunk;
          });
          child.once("error", reject);
          child.once("close", (status) => resolve({ status, stdout, stderr: readFileSync(stderrPath, "utf8") }));
        });
      } finally {
        fileBacked = false;
        closeSync(fd);
      }
    };
    await fn({ run, invoke, recorded, requests, rootProbes, path, dir, apiUrl: api.baseUrl });
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("transaction-add: exact single POST, headers/raw body/response and flushed preview at request arrival", () =>
  fixture(async ({ recorded, requests, dir }) => {
    const before = readFileSync(join(dir, "config.json"), "utf8");
    const result = await recorded(["--yes", "--workspace", KEY, "--idempotency-key", KEY, "--output", "json"]);
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), TRANSACTION);
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.method, "POST");
    assert.equal(request.path, "/v1/transactions");
    assert.equal(request.body, JSON.stringify(INPUT));
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers["x-workspace-id"], KEY);
    assert.equal(request.headers["idempotency-key"], KEY);
    assert.equal(request.headers["content-type"], "application/json");
    assert.equal(request.headers["if-match"], undefined);
    assert.equal(request.preview, result.stderr);
    assert.match(request.preview, /^POST \/v1\/transactions\nWorkspace:/);
    assert.ok(request.preview.includes(`Idempotency-Key: ${KEY}`));
    assert.ok(request.preview.includes('"amountMinor": "-0001234"'));
    assert.ok(!result.stderr.includes(TOKEN));
    assert.ok(!result.stdout.includes("ETag"));
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), before);
  }));

test("transaction-add: generated UUID appears once and matches preview/header even with yes/quiet", () =>
  fixture(async ({ recorded, requests }) => {
    const result = await recorded(["--yes", "--quiet"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${KEY}\n`);
    assert.equal(requests.length, 1);
    const key = requests[0].headers["idempotency-key"];
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(result.stderr.split(`Idempotency-Key: ${key}`).length, 2);
    assert.equal(requests[0].preview, result.stderr);
    assert.ok(!result.stderr.includes(TOKEN));
  }));

const richInput = {
  ...INPUT,
  amount: { amountMinor: "900719925474099312345678901", currency: "BHD" },
  categoryId: null,
  payeeId: KEY,
  receiptId: null,
  description: "😀".repeat(500),
  notes: "😀".repeat(2000),
  tagIds: [WORKSPACE, KEY],
  splits: [
    {
      amount: { amountMinor: "-0001", currency: "JPY" },
      categoryId: KEY,
      notes: "😀".repeat(500),
      tagIds: [WORKSPACE],
    },
  ],
};
for (const [label, input] of [
  ["rich nested Unicode/money bounds, mixed currencies and no sum checks", richInput],
  [
    "all nullable optional fields",
    {
      ...INPUT,
      categoryId: null,
      payeeId: null,
      receiptId: null,
      description: null,
      notes: null,
      splits: [{ amount: INPUT.amount, categoryId: KEY, notes: null }],
    },
  ],
  ["empty optional strings/arrays", { ...INPUT, description: "", notes: "", tagIds: [], splits: [] }],
  ["all nullable IDs as UUIDs", { ...INPUT, categoryId: KEY, payeeId: WORKSPACE, receiptId: KEY }],
  [
    "negative huge amount and offset",
    {
      ...INPUT,
      amount: { amountMinor: "-000900719925474099312345678901", currency: "USD" },
      occurredAt: "2024-02-29T00:00:00.000001+05:30",
    },
  ],
  ...["0", "-0", "0001", "-0001"].map((amountMinor) => [
    `signed/zero ${amountMinor}`,
    { ...INPUT, amount: { amountMinor, currency: "USD" } },
  ]),
  ...["income", "expense", "adjustment", "refund", "debt_payment", "fund_contribution"].map((type) => [
    `type ${type}`,
    { ...INPUT, type },
  ]),
  ...["draft", "pending", "confirmed"].map((status) => [`status ${status}`, { ...INPUT, status }]),
])
  test(`transaction-add: accepts ${label} without altering payload or inserting defaults`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        assert.equal(result.status, 0);
        assert.equal(requests.length, 1);
        assert.deepEqual(JSON.parse(requests[0].body), input);
        assert.equal(Object.hasOwn(JSON.parse(requests[0].body), "status"), Object.hasOwn(input, "status"));
      },
      { input },
    ));

for (const output of ["table", "csv", "json", "quiet"])
  test(`transaction-add: configured CSV overridden by ${output}, raw returned values not request equality`, () => {
    const returned = {
      ...TRANSACTION,
      accountId: KEY,
      type: "refund",
      status: "reconciled",
      amount: { amountMinor: "-900719925474099312345678901", currency: "BHD" },
      description: 'Daily, "cash"\n\u001b[31m\u202e',
      baseCurrencyAmount: {
        original: INPUT.amount,
        converted: { amountMinor: "0001", currency: "COP" },
        rate: "0.000000123456789",
        rateDate: "2024-02-29",
        rateSource: "contract",
      },
    };
    return fixture(
      async ({ run }) => {
        const args = output === "quiet" ? ["--quiet", "--output", "json"] : ["--output", output];
        const result = await run(["--yes", ...args]);
        assert.equal(result.status, 0);
        assert.match(result.stderr, /POST \/v1\/transactions/);
        if (output === "json") assert.deepEqual(JSON.parse(result.stdout), returned);
        else if (output === "quiet") assert.equal(result.stdout, `${KEY}\n`);
        else {
          assert.ok(result.stdout.includes("-BHD 900,719,925,474,099,312,345,678.901"));
          assert.ok(result.stdout.includes(INPUT.occurredAt));
          assert.ok(!result.stdout.includes("\u001b"));
          assert.ok(!result.stdout.includes("\u202e"));
          assert.ok(result.stdout.includes("\\u000a\\u001b[31m\\u202e"));
          if (output === "csv") {
            assert.match(result.stdout, /^ID,TYPE,STATUS,ACCOUNT ID,AMOUNT,OCCURRED AT,DESCRIPTION\n/);
            assert.ok(result.stdout.includes('"Daily, ""cash""'));
          } else assert.match(result.stdout, /^ID\s+TYPE\s+STATUS\s+ACCOUNT ID\s+AMOUNT\s+OCCURRED AT\s+DESCRIPTION\n/);
        }
        const configured = await run(["--yes"]);
        assert.equal(configured.status, 0);
        assert.match(configured.stdout, /^ID,TYPE,STATUS/);
      },
      {
        config: { workspace_id: WORKSPACE, output: "csv" },
        reply: (_req, res) => {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify(returned));
        },
      },
    );
  });

test("transaction-add: localized scaled money and original timestamp", () =>
  fixture(async ({ run }) => {
    const result = await run(["--yes"], { LC_ALL: "de_DE.UTF-8", TZ: "Pacific/Kiritimati" });
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes("-12,34 $"));
    assert.ok(result.stdout.includes(INPUT.occurredAt));
  }));

test("transaction-add: escaped preview preserves raw payload controls, no bearer disclosure", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--quiet"]);
      assert.equal(result.status, 0);
      assert.equal(JSON.parse(requests[0].body).description, "Safe\u001b[2J\n\u202ename");
      assert.ok(!result.stderr.includes("\u001b"));
      assert.ok(!result.stderr.includes("\u202e"));
      assert.ok(result.stderr.includes("\\u001b"));
      assert.ok(!result.stderr.includes(TOKEN));
    },
    { input: { ...INPUT, description: "Safe\u001b[2J\n\u202ename" } },
  ));

test("transaction-add: nonTTY previews but requires yes and sends zero writes", () =>
  fixture(async ({ run, requests }) => {
    const result = await run();
    assert.equal(result.status, 2);
    assert.match(result.stderr, /POST \/v1\/transactions/);
    assert.match(result.stderr, /--yes/);
    assert.match(result.stderr, /Idempotency-Key:/);
    assert.equal(result.stdout, "");
    assert.equal(requests.length, 0);
  }));

const malformed = [
  ["null", null],
  ["array", []],
  ["boolean", false],
  ["string", "text"],
  ["empty", {}],
  ...Object.keys(INPUT).map((key) => {
    const value = { ...INPUT };
    delete value[key];
    return [`missing ${key}`, value];
  }),
  ...[
    { type: "transfer" },
    { type: null },
    { accountId: "bad" },
    { accountId: null },
    { amount: null },
    { status: "reconciled" },
    { status: "voided" },
    { status: null },
    { status: false },
    { occurredAt: "2026-02-30T00:00:00Z" },
    { occurredAt: "1900-02-29T00:00:00Z" },
    { occurredAt: "2026-01-01" },
    { occurredAt: "2026-01-01T24:00:00Z" },
    { occurredAt: "2026-01-01T00:60:00Z" },
    { occurredAt: "2026-01-01T00:00:61Z" },
    { occurredAt: "2026-01-01T00:00:00+24:00" },
    { occurredAt: "2026-01-01T00:00:00+00:60" },
    { occurredAt: "2026-01-01T00:00:00" },
    { categoryId: "bad" },
    { payeeId: false },
    { receiptId: 1 },
    { accountId: `${WORKSPACE}\n` },
    { categoryId: `${KEY}\n` },
    { tagIds: [`${KEY}\n`] },
    { occurredAt: `${INPUT.occurredAt}\n` },
    { splits: [{ amount: INPUT.amount, categoryId: `${KEY}\n` }] },
    { description: "😀".repeat(501) },
    { notes: "😀".repeat(2001) },
    { description: false },
    { notes: 1 },
    { tagIds: [WORKSPACE, WORKSPACE] },
    { tagIds: ["bad"] },
    { tagIds: null },
    { splits: null },
    ...["id", "source", "version", "baseCurrencyAmount", "reconciliationId", "createdAt", "updatedAt", "unknown"].map(
      (key) => ({ [key]: "forbidden" }),
    ),
  ].map((fields, index) => [`fields ${index}`, { ...INPUT, ...fields }]),
  ...[
    {},
    { amountMinor: "1" },
    { currency: "USD" },
    { amountMinor: 1, currency: "USD" },
    { amountMinor: "1.2", currency: "USD" },
    { amountMinor: "+1", currency: "USD" },
    { amountMinor: "1e2", currency: "USD" },
    { amountMinor: "", currency: "USD" },
    { amountMinor: " 1", currency: "USD" },
    { amountMinor: "1", currency: "usd" },
    { amountMinor: "1", currency: "US" },
    { amountMinor: "1", currency: "USD", extra: true },
  ].map((amount, index) => [`money ${index}`, { ...INPUT, amount }]),
  ...[
    {},
    { amount: INPUT.amount },
    { categoryId: KEY },
    { amount: INPUT.amount, categoryId: null },
    { amount: INPUT.amount, categoryId: "bad" },
    { amount: INPUT.amount, categoryId: KEY, extra: true },
    { amount: INPUT.amount, categoryId: KEY, notes: false },
    { amount: INPUT.amount, categoryId: KEY, notes: "😀".repeat(501) },
    { amount: INPUT.amount, categoryId: KEY, tagIds: [KEY, KEY] },
    { amount: INPUT.amount, categoryId: KEY, tagIds: null },
    { amount: INPUT.amount, categoryId: KEY, tagIds: ["bad"] },
    { amount: { ...INPUT.amount, extra: true }, categoryId: KEY },
  ].map((split, index) => [`split ${index}`, { ...INPUT, splits: [split] }]),
];
for (const [label, input] of malformed)
  test(`transaction-add: rejects ${label} preflight without content disclosure`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 2);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /--input/);
        assert.ok(!result.stderr.includes("invalid invocation"));
        assert.ok(!result.stderr.includes("forbidden"));
        assert.equal(requests.length, 0);
      },
      { input },
    ));

for (const [label, raw] of [
  ["malformed", '{"secret-content":'],
  ["overflow", " ".repeat(65537)],
  ["invalid UTF8", Buffer.from([0xff])],
]) {
  test(`transaction-add: ${label} file rejected without content`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 2);
        assert.match(result.stderr, /--input/);
        assert.ok(!result.stderr.includes("secret-content"));
        assert.equal(requests.length, 0);
      },
      { raw },
    ));
}
test("transaction-add: exactly 64 KiB JSON accepted unchanged", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"]);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(requests[0].body), INPUT);
    },
    { raw: JSON.stringify(INPUT).padEnd(65536, " ") },
  ));

test("transaction-add: missing/regular-file directory failures", () =>
  fixture(async ({ run, requests, dir }) => {
    for (const input of [dir, join(dir, "missing")]) {
      const result = await run(["--yes", "--input", input]);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /readable regular file/);
      assert.ok(!result.stderr.includes(input));
    }
    assert.equal(requests.length, 0);
  }));
for (const [args, message] of [
  [[], /--input/],
  [["--input"], /requires a value/],
  [["--yes"], /--input/],
  [["--input", "unused", "extra"], /positional/],
  [["--input", "unused", "--idempotency-key", "bad"], /--idempotency-key/],
  [["--input", "unused", "--idempotency-key", ""], /--idempotency-key/],
  [["--input", "unused", "--workspace", "bad"], /--workspace/],
  [["--input", "unused", "--workspace", `${WORKSPACE}\n`], /--workspace/],
  [["--input", "unused", "--idempotency-key", `${KEY}\n`], /--idempotency-key/],
  [["--input", "unused", "--output", "yaml"], /--output/],
  ...[
    "--if-match",
    "--status",
    "--type",
    "--account-id",
    "--cursor",
    "--limit",
    "--all",
    "--query",
    "--from",
    "--to",
    "--category-id",
    "--bogus",
    "--yes=false",
  ].map((flag) => [["--input", "unused", flag], /unknown flag/]),
])
  test(`transaction-add: invalid invocation ${JSON.stringify(args)} makes zero requests`, () =>
    fixture(async ({ invoke, requests }) => {
      const result = await invoke(args);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, message);
      assert.ok(!result.stderr.includes("invalid invocation"));
      assert.equal(requests.length, 0);
    }));

for (const [label, options, env, exit, message] of [
  ["missing workspace", { config: {} }, {}, 1, /no active workspace/],
  ["absent credential", { credential: "absent" }, {}, 3, /not logged in/],
  ["expired credential", { credential: "expired" }, {}, 3, /expired/],
  ["invalid token", {}, { SAVIA_TOKEN: "secret-invalid-token" }, 1, /token/i],
  ["unavailable keychain", {}, { SAVIA_CREDENTIAL_STORE: "keychain", PATH: "" }, 1, /keychain|secret-tool/i],
  ["invalid timeout", {}, { SAVIA_API_TIMEOUT_MS: "0" }, 1, /SAVIA_API_TIMEOUT_MS/],
  ["invalid base URL", {}, { SAVIA_API_URL: "http://example.com" }, 1, /https|loopback/i],
  ["corrupt config", { config: { output: "yaml" } }, {}, 1, /config/i],
])
  test(`transaction-add: ${label} sends zero requests`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes"], env);
      assert.equal(result.status, exit);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, message);
      assert.ok(!result.stderr.includes("secret-invalid-token"));
      assert.equal(requests.length, 0);
    }, options));

test("transaction-add: malformed credentials fail before POST", () =>
  fixture(async ({ run, requests, dir }) => {
    writeFileSync(join(dir, "credentials.json"), '{"secret-content":', { mode: 0o600 });
    const result = await run(["--yes"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /credential/i);
    assert.ok(!result.stderr.includes("secret-content"));
    assert.equal(requests.length, 0);
  }));

test("transaction-add: yes does not grant write scope or change credentials", () =>
  fixture(
    async ({ run, requests, dir, apiUrl }) => {
      const credentials = JSON.stringify({
        [apiUrl]: { token: TOKEN, expiresAt: "2999-01-01T00:00:00Z", scopes: ["transactions:read"] },
      });
      writeFileSync(join(dir, "credentials.json"), credentials, { mode: 0o600 });
      const result = await run(["--yes"]);
      assert.equal(result.status, 6);
      assert.match(result.stderr, /transactions:write/);
      assert.equal(requests.length, 1);
      assert.equal(readFileSync(join(dir, "credentials.json"), "utf8"), credentials);
    },
    {
      reply: (_req, res) => {
        res.writeHead(403, { "content-type": "application/problem+json" });
        res.end(
          JSON.stringify({
            type: "about:blank",
            title: "Missing scope",
            status: 403,
            code: "forbidden",
            traceId: "test",
            requiredScope: "transactions:write",
          }),
        );
      },
    },
  ));

for (const [status, exit] of [
  [401, 3],
  [403, 6],
  [404, 7],
  [409, 8],
  [422, 8],
  [429, 9],
  [503, 10],
]) {
  test(`transaction-add: HTTP ${status} maps to ${exit}, never retries despite Retry-After`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--idempotency-key", KEY]);
        assert.equal(result.status, exit);
        assert.equal(result.stdout, "");
        assert.ok(!result.stderr.includes(TOKEN));
        if (status === 403) assert.match(result.stderr, /transactions:write/);
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(status, { "content-type": "application/problem+json", "retry-after": "1" });
          res.end(
            JSON.stringify({
              type: "about:blank",
              title: "Rejected",
              status,
              code: "rejected",
              traceId: "add-test",
              requiredScope: "transactions:write",
            }),
          );
        },
      },
    ));
}
for (const [label, status, body, contentType] of [
  ["malformed JSON", 201, "{", "application/json"],
  ["empty body", 201, "", "application/json"],
  ["204", 204, "", "application/json"],
  ["non-JSON", 201, "no", "text/plain"],
  ["wrapped response", 201, JSON.stringify({ transaction: TRANSACTION }), "application/json"],
  [
    "invalid schema",
    201,
    JSON.stringify({ ...TRANSACTION, amount: { amountMinor: 12, currency: "USD" } }),
    "application/json",
  ],
])
  test(`transaction-add: ${label} success shape fails without retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected/);
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(status, { "content-type": contentType });
          res.end(body);
        },
      },
    ));

for (const status of [200, 202])
  test(`transaction-add: valid Transaction ${status} retains generic 2xx policy`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        assert.equal(result.status, 0);
        assert.deepEqual(JSON.parse(result.stdout), { ...TRANSACTION, status: "voided" });
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify({ ...TRANSACTION, status: "voided" }));
        },
      },
    ));

test("transaction-add: socket drop after confirmed POST never retries", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /could not reach/);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].body, JSON.stringify(INPUT));
    },
    { reply: (req) => req.socket.destroy() },
  ));

test("transaction-add: server-confirmed timeout after POST never retries", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "300" });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /timed out/);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].body, JSON.stringify(INPUT));
    },
    { reply: () => {} },
  ));

test("transaction-add: two deliberate same-key/body invocations issue two fake POSTs, not backend replay proof", () =>
  fixture(async ({ run, requests }) => {
    const args = ["--yes", "--idempotency-key", KEY, "--output", "json"];
    const first = await run(args);
    const second = await run(args);
    assert.equal(first.status, 0);
    assert.equal(second.status, 0);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].headers["idempotency-key"], KEY);
    assert.equal(requests[1].headers["idempotency-key"], KEY);
    assert.equal(requests[0].body, requests[1].body);
  }));

// These are injected-stream consent proofs, not full-command native PTY execution.
for (const answer of ["yes", "no", "EOF", "SIGINT"])
  test(`transaction-add consent primitive: ${answer} controls write callback`, async () => {
    const input = new PassThrough();
    let text = "";
    const output = new Writable({
      write(chunk, _encoding, callback) {
        text += chunk;
        callback();
      },
    });
    let writes = 0;
    const action = confirmSensitiveWrite(
      { method: "POST", path: "/v1/transactions", workspaceId: WORKSPACE, idempotencyKey: KEY, payload: INPUT },
      false,
      { input, output, isTTY: true },
    ).then(() => {
      writes++;
    });
    setImmediate(() => {
      if (answer === "SIGINT") process.emit("SIGINT");
      else input.end(answer === "EOF" ? "" : `${answer}\n`);
    });
    if (answer === "yes") await action;
    else await assert.rejects(action, WriteCancelledError);
    assert.equal(writes, answer === "yes" ? 1 : 0);
    assert.ok(text.indexOf("Payload:") < text.indexOf("Type yes or no"));
  });
test("transaction-add consent primitive: failed preview authorizes zero callbacks", async () => {
  let writes = 0;
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback(new Error("preview failed"));
    },
  });
  output.on("error", () => {});
  await assert.rejects(
    confirmSensitiveWrite(
      { method: "POST", path: "/v1/transactions", workspaceId: WORKSPACE, idempotencyKey: KEY, payload: INPUT },
      true,
      { input: new PassThrough(), output, isTTY: false },
    ).then(() => {
      writes++;
    }),
    /preview failed/,
  );
  assert.equal(writes, 0);
});

test("transaction-add: fixture retains authenticated root requests and every mutation", () =>
  fixture(async ({ apiUrl, requests, rootProbes }) => {
    const shapes = [
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1", authorization: `Bearer ${TOKEN}` } },
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1", "x-workspace-id": WORKSPACE } },
      { method: "POST", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "PATCH", headers: { "user-agent": "Go-http-client/1.1" }, body: "{" },
      { method: "DELETE", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "GET", path: "/v1/transactions", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "GET", headers: { "user-agent": "savia-cli/test" } },
    ];
    for (const { path = "/", ...shape } of shapes) {
      const response = await fetch(`${apiUrl}${path}`, shape);
      await response.text();
    }
    assert.deepEqual(
      requests.map(({ method, path, body }) => ({ method, path, body })),
      shapes.slice(1).map(({ method, path = "/", body = "" }) => ({ method, path, body })),
    );
    assert.ok(rootProbes.length >= 1);
  }));
