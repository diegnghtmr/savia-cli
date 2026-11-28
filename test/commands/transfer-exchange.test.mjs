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
const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const ROUTE = "/v1/currency-exchanges";
const MONEY = { amountMinor: "-000900719925474099312345678901", currency: "USD" };
const INPUT = {
  sourceAccountId: ID,
  destinationAccountId: KEY,
  sourceAmount: MONEY,
  destinationAmount: { amountMinor: "0001", currency: "BHD" },
  executedRate: "-0001.230000000000000001",
  occurredAt: "2024-02-29T23:45:01.123-05:00",
  referenceRate: "0000.000000000000000001",
  fee: { amountMinor: "-0", currency: "JPY" },
  description: "Exchange — preserve values",
};
const TRANSFER = {
  id: WORKSPACE,
  sourceAccountId: KEY,
  destinationAccountId: ID,
  sourceAmount: MONEY,
  destinationAmount: { amountMinor: "0001", currency: "BHD" },
  occurredAt: "2026-01-15T23:45:01.123-05:00",
  status: "reconciled",
  fee: { amountMinor: "0001", currency: "JPY" },
  transactionId: ID,
  exchangeRate: "0009.000000000000000001",
  referenceRate: null,
};
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;

test("fixture diagnostic redacts synthetic extra arrivals without weakening counts", async () => {
  const secret = "private-fixture-secret";
  let original;
  await assert.rejects(
    fixture(async ({ apiUrl, requests }) => {
      for (let i = 0; i < 10; i++)
        await fetch(`${apiUrl}/?token=${secret}`, {
          method: "POST",
          body: secret,
          headers: {
            authorization: secret,
            "x-workspace-id": secret,
            "idempotency-key": secret,
            "if-match": secret,
            "user-agent": `private-agent-${secret}`,
            cookie: secret,
          },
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
      assert.ok(evidence);
      const parsed = JSON.parse(evidence);
      assert.equal(parsed.totalArrivals, 10);
      assert.equal(parsed.arrivals.length, 8);
      assert.equal(parsed.arrivals[0].method, "POST");
      assert.equal(parsed.arrivals[0].path, "/");
      assert.equal(parsed.arrivals[0].status, 201);
      assert.equal(parsed.arrivals[0].bodyBytes, Buffer.byteLength(secret));
      assert.equal(parsed.arrivals[0].headers.authorization, true);
      assert.equal(parsed.arrivals[0].headers["if-match"], true);
      assert.doesNotMatch(evidence, /private-fixture-secret|private-agent|cookie|token=/);
      assert.equal(parsed.requestCount, 10);
      assert.equal(parsed.arrivals[0].userAgent, "[redacted]");
      const diagnostic = fixtureDiagnostics();
      const event = diagnostic.arrival(
        {
          method: `bad-${secret}`,
          url: `/private-${secret}\n?secret=${secret}`,
          headers: { "user-agent": `bad\n${secret}` },
        },
        { once() {} },
      );
      event.status = 404;
      for (let i = 0; i < 10; i++) diagnostic.result({ status: 3, stdout: secret, stderr: secret });
      diagnostic.attach(error, 0);
      const summary = JSON.parse(error.message.split("\nFixture diagnostics: ").at(-1));
      assert.equal(summary.totalCliResults, 10);
      assert.equal(summary.cli.length, 8);
      assert.deepEqual(summary.cli[0], {
        exit: 3,
        stdoutBytes: Buffer.byteLength(secret),
        stderrBytes: Buffer.byteLength(secret),
      });
      assert.equal(summary.arrivals[0].method, "[redacted]");
      assert.equal(summary.arrivals[0].path, "[redacted]");
      assert.equal(summary.arrivals[0].userAgent, "[redacted]");
      assert.doesNotMatch(JSON.stringify(summary), /private-fixture-secret|bad|secret=/);
      return true;
    },
  );
});

// Only allow known routes/agents into evidence; unknown values may themselves contain secrets.
function fixtureDiagnostics() {
  const arrivals = [],
    cli = [];
  let totalArrivals = 0,
    totalCliResults = 0;
  return {
    arrival(req, res) {
      totalArrivals++;
      const path = (req.url ?? "").split("?")[0];
      const ua = req.headers["user-agent"] ?? "";
      const event = {
        method: /^(GET|POST|PATCH|PUT|DELETE|HEAD|OPTIONS)$/.test(req.method ?? "") ? req.method : "[redacted]",
        path: ["/", "/v1/accounts", "/v1/transfers", "/v1/currency-exchanges"].includes(path) ? path : "[redacted]",
        userAgent: /^(Go-http-client\/1\.1|node|undici)$/.test(ua) ? ua : "[redacted]",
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
        // Node's reporter renders the cached assertion stack, not a changed message alone.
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
  { input = INPUT, raw, config = { workspace_id: WORKSPACE }, credential = "valid", reply } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-transfer-exchange-"));
  const requests = [];
  const diagnostics = fixtureDiagnostics();
  const stderrPath = join(dir, "preview.log");
  let fileBacked = false;
  const api = await startFakeApi(async (req, res) => {
    const event = diagnostics.arrival(req, res);
    let body = "";
    for await (const chunk of req) {
      event.bodyBytes += Buffer.byteLength(chunk);
      body += chunk;
    }
    // Retain all traffic, including unauthenticated root GETs; no probe exclusions.
    requests.push({
      method: req.method,
      path: req.url,
      body,
      headers: req.headers,
      preview: fileBacked ? readFileSync(stderrPath, "utf8") : undefined,
    });
    if (reply) return reply(req, res, requests);
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify(TRANSFER));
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
    const argsFor = (args) => ["transfer", "exchange", "--input", path, ...args];
    const run = (args = [], overrides = {}) =>
      runCliAsync(argsFor(args), { ...env, ...overrides }).then(diagnostics.result);
    const invoke = (args) => runCliAsync(["transfer", "exchange", ...args], env).then(diagnostics.result);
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
            { env: childEnv, stdio: ["ignore", "pipe", fd] },
          );
          let stdout = "";
          child.stdout.on("data", (chunk) => {
            stdout += chunk;
          });
          child.once("error", reject);
          child.once("close", (status) =>
            resolve(diagnostics.result({ status, stdout, stderr: readFileSync(stderrPath, "utf8") })),
          );
        });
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

test("transfer-exchange: one keyed JSON POST, verbatim rates/body, raw Transfer and complete preview before arrival", () =>
  fixture(async ({ recorded, requests, dir }) => {
    const before = readFileSync(join(dir, "config.json"), "utf8");
    const result = await recorded(["--yes", "--workspace", KEY, "--idempotency-key", KEY, "--output", "json"]);
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), TRANSFER);
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.method, "POST");
    assert.equal(request.path, ROUTE);
    assert.equal(request.body, JSON.stringify(INPUT));
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers["x-workspace-id"], KEY);
    assert.equal(request.headers["idempotency-key"], KEY);
    assert.equal(request.headers["content-type"], "application/json");
    assert.equal(request.headers["if-match"], undefined);
    assert.equal(request.preview, result.stderr);
    assert.ok(request.preview.startsWith(`POST ${ROUTE}\nWorkspace: ${KEY}\nIdempotency-Key: ${KEY}\n`));
    assert.ok(request.preview.includes(JSON.stringify(INPUT.executedRate)));
    assert.ok(request.preview.includes(JSON.stringify(INPUT.description)));
    assert.ok(!result.stderr.includes(TOKEN));
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), before);
  }));
test("transfer-exchange: generated UUID appears once and matches header even yes/quiet", () =>
  fixture(async ({ recorded, requests }) => {
    const result = await recorded(["--yes", "--quiet"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${TRANSFER.id}\n`);
    assert.equal(requests.length, 1);
    const key = requests[0].headers["idempotency-key"];
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(result.stderr.split(`Idempotency-Key: ${key}`).length, 2);
    assert.equal(requests[0].preview, result.stderr);
  }));
const minimal = {
  sourceAccountId: ID,
  destinationAccountId: KEY,
  sourceAmount: MONEY,
  destinationAmount: INPUT.destinationAmount,
  executedRate: INPUT.executedRate,
  occurredAt: INPUT.occurredAt,
};
for (const [label, input] of [
  ["omitted optionals", minimal],
  ["null description", { ...minimal, description: null }],
  ["empty description", { ...minimal, description: "" }],
  ["Unicode 500", { ...minimal, description: "😀".repeat(500) }],
  ["same accounts", { ...minimal, destinationAccountId: ID }],
  ["same currencies", { ...minimal, destinationAmount: MONEY }],
  ["unrelated fee currency", { ...minimal, fee: { amountMinor: "-0001", currency: "JPY" } }],
  ...["sourceAmount", "destinationAmount"].flatMap((key) =>
    ["0", "-0", "0001", "-0001", "900719925474099312345678901"].map((amountMinor) => [
      `${key} ${amountMinor}`,
      { ...minimal, [key]: { amountMinor, currency: "JPY" } },
    ]),
  ),
  ...["executedRate", "referenceRate"].flatMap((key) =>
    ["0", "-0", "0001", "-001.230000000000000001"].map((rate) => [`${key} ${rate}`, { ...minimal, [key]: rate }]),
  ),
  ["lowercase date-time markers", { ...minimal, occurredAt: "2024-02-29t00:00:00z" }],
  ["leap second", { ...minimal, occurredAt: "2024-02-29T23:59:60+00:00" }],
])
  test(`transfer-exchange: ${label} preserved without inferred financial restrictions/defaults`, () =>
    fixture(
      async ({ run, requests }) => {
        assert.equal((await run(["--yes"])).status, 0);
        assert.equal(requests.length, 1);
        assert.deepEqual(JSON.parse(requests[0].body), input);
      },
      { input },
    ));
const badMoney = [
  null,
  {},
  [],
  { amountMinor: "1" },
  { currency: "USD" },
  { amountMinor: 1, currency: "USD" },
  { amountMinor: "1.2", currency: "USD" },
  { amountMinor: "+1", currency: "USD" },
  { amountMinor: "1e2", currency: "USD" },
  { amountMinor: "", currency: "USD" },
  { amountMinor: "1\n", currency: "USD" },
  { amountMinor: "1", currency: "usd" },
  { amountMinor: "1", currency: "US" },
  { amountMinor: "1", currency: "USD\n" },
  { ...MONEY, extra: true },
];
const badRates = [null, 1, false, {}, [], "", "+1", "1e2", ".1", "1.", "1\n", " 1", "1.2.3"];
const badDates = [
  null,
  123,
  "2026-02-30T00:00:00Z",
  "1900-02-29T00:00:00Z",
  "2024-02-29",
  "2024-02-29T24:00:00Z",
  "2024-02-29T00:60:00Z",
  "2024-02-29T00:00:61Z",
  "2024-02-29T00:00:00+24:00",
  "2024-02-29T00:00:00+00:60",
  `${INPUT.occurredAt}\n`,
];
const badInputs = [
  ["null", null],
  ["array", []],
  ["boolean", false],
  ["string", "secret-content"],
  ["empty", {}],
  ...Object.keys(minimal).map((key) => {
    const input = { ...minimal };
    delete input[key];
    return [`missing ${key}`, input];
  }),
  ...["sourceAccountId", "destinationAccountId"].flatMap((key) =>
    [null, "bad", `${ID}\n`].map((value, index) => [`${key} ${index}`, { ...minimal, [key]: value }]),
  ),
  ...["sourceAmount", "destinationAmount", "fee"].flatMap((key) =>
    badMoney.map((value, index) => [`${key} ${index}`, { ...minimal, [key]: value }]),
  ),
  ...["executedRate", "referenceRate"].flatMap((key) =>
    badRates.map((value, index) => [`${key} ${index}`, { ...minimal, [key]: value }]),
  ),
  ...badDates.map((occurredAt, index) => [`date ${index}`, { ...minimal, occurredAt }]),
  ...[false, 1, {}, [], "😀".repeat(501)].map((description, index) => [
    `description ${index}`,
    { ...minimal, description },
  ]),
  ...["amount", "exchangeRate", "id", "status", "transactionId", "source", "createdAt", "version", "unknown"].map(
    (key) => [`unknown ${key}`, { ...minimal, [key]: "secret-content" }],
  ),
];
for (const [label, input] of badInputs)
  test(`transfer-exchange: invalid request ${label} blocked with meaningful diagnostic before preview/request`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 2);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /--input/);
        assert.ok(!result.stderr.includes("invalid invocation"));
        assert.ok(!result.stderr.includes("secret-content"));
        assert.ok(!result.stderr.includes(`POST ${ROUTE}`));
        assert.equal(requests.length, 0);
      },
      { input },
    ));
for (const args of [[], ["--input"], ["extra", "--input", "unused"]])
  test(`transfer-exchange: required input/positional error ${JSON.stringify(args)}`, () =>
    fixture(async ({ invoke, requests }) => {
      const result = await invoke(args);
      assert.equal(result.status, 2);
      assert.ok(!result.stderr.includes("invalid invocation"));
      assert.equal(requests.length, 0);
    }));
for (const [args, message] of [
  [["--workspace", "bad"], /--workspace/],
  [["--workspace", `${WORKSPACE}\n`], /--workspace/],
  [["--output", "yaml"], /--output/],
  [["--idempotency-key", "bad"], /--idempotency-key/],
  [["--idempotency-key", `${KEY}\n`], /--idempotency-key/],
  [["--idempotency-key", ""], /--idempotency-key/],
  [["--idempotency-key"], /requires a value/],
  ...["--if-match", "--query", "--cursor", "--all", "--rate", "--status", "--yes=false"].map((flag) => [
    [flag],
    /unknown flag/,
  ]),
])
  test(`transfer-exchange: flag preflight ${JSON.stringify(args)} sends no request`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes", ...args]);
      assert.equal(result.status, 2);
      assert.match(result.stderr, message);
      assert.equal(requests.length, 0);
    }));
for (const [label, options, env, exit, diagnostic] of [
  ["missing workspace", { config: {} }, {}, 1, /no active workspace/],
  [
    "invalid stored workspace",
    { config: { workspace_id: "bad" } },
    {},
    1,
    /could not read config file .*workspace_id must be a UUID/,
  ],
  [
    "newline stored workspace",
    { config: { workspace_id: `${WORKSPACE}\n` } },
    {},
    1,
    /could not read config file .*workspace_id must be a UUID/,
  ],
  ["invalid config output", { config: { output: "yaml" } }, {}, 1, /could not read config file/],
  ["absent credential", { credential: "absent" }, {}, 3, /not logged in/],
  ["expired credential", { credential: "expired" }, {}, 3, /expired/],
  ["invalid token", {}, { SAVIA_TOKEN: "secret-invalid-token" }, 1, /token/i],
  ["unavailable keychain", {}, { SAVIA_CREDENTIAL_STORE: "keychain", PATH: "" }, 1, /keychain|secret-tool/i],
  ["invalid timeout", {}, { SAVIA_API_TIMEOUT_MS: "0" }, 1, /SAVIA_API_TIMEOUT_MS/],
  ["invalid base URL", {}, { SAVIA_API_URL: "http://example.com" }, 1, /https|loopback/i],
])
  test(`transfer-exchange: ${label} preflight`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes"], env);
      assert.equal(result.status, exit);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, diagnostic);
      assert.ok(!result.stderr.includes("secret-invalid-token"));
      assert.equal(requests.length, 0);
    }, options));
test("transfer-exchange: config API fallback and unchanged config", () =>
  fixture(async ({ run, requests, dir, apiUrl }) => {
    const config = JSON.stringify({ workspace_id: WORKSPACE, api_url: apiUrl });
    writeFileSync(join(dir, "config.json"), config, { mode: 0o600 });
    assert.equal((await run(["--yes"], { SAVIA_API_URL: undefined })).status, 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), config);
  }));
test("transfer-exchange: corrupt credential preflight is content-free", () =>
  fixture(async ({ run, requests, dir }) => {
    writeFileSync(join(dir, "credentials.json"), '{"secret-content":', { mode: 0o600 });
    const result = await run(["--yes"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /credential/i);
    assert.ok(!result.stderr.includes("secret-content"));
    assert.equal(requests.length, 0);
  }));
for (const [label, raw] of [
  ["malformed JSON", '{"secret-content":'],
  ["invalid UTF8", Buffer.from([0xff])],
])
  test(`transfer-exchange: ${label} file blocked`, () =>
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
test("transfer-exchange: exact multibyte 65536 bytes accepted, 65537/directory/missing add zero writes", () => {
  const encoded = JSON.stringify(INPUT);
  const exact = encoded + " ".repeat(65536 - Buffer.byteLength(encoded, "utf8"));
  assert.equal(Buffer.byteLength(exact, "utf8"), 65536);
  const oversized = `${exact} `;
  assert.equal(Buffer.byteLength(oversized, "utf8"), 65537);
  return fixture(
    async ({ run, requests, path, dir }) => {
      assert.equal(readFileSync(path).byteLength, 65536);
      assert.equal((await run(["--yes"])).status, 0);
      assert.equal(requests.length, 1);
      assert.deepEqual(JSON.parse(requests[0].body), INPUT);
      writeFileSync(path, oversized);
      assert.equal(readFileSync(path).byteLength, 65537);
      for (const file of [path, dir, join(dir, "missing")]) {
        const result = await run(["--yes", "--input", file]);
        assert.equal(result.status, 2);
        assert.equal(result.stdout, "");
        assert.match(
          result.stderr,
          /--input must be a readable regular file containing a JSON object of at most 64 KiB/,
        );
        assert.equal(requests.length, 1);
      }
    },
    { raw: exact },
  );
});
test("transfer-exchange: nonTTY without yes previews key/body then sends zero writes", () =>
  fixture(async ({ run, requests }) => {
    const result = await run();
    assert.equal(result.status, 2);
    assert.ok(result.stderr.includes(`POST ${ROUTE}`));
    assert.match(result.stderr, /Idempotency-Key:/);
    assert.match(result.stderr, /--yes/);
    assert.equal(requests.length, 0);
  }));
test("transfer-exchange: preview escapes controls/token-free while preserving raw description", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--quiet"]);
      assert.equal(result.status, 0);
      assert.equal(JSON.parse(requests[0].body).description, "Safe\u001b[2J\n\u202e\u0000");
      for (const control of ["\u001b", "\u202e", "\u0000"]) assert.ok(!result.stderr.includes(control));
      assert.ok(result.stderr.includes("\\u001b"));
      assert.ok(!result.stderr.includes(TOKEN));
    },
    { input: { ...minimal, description: "Safe\u001b[2J\n\u202e\u0000" } },
  ));
const responseMinimal = {
  id: ID,
  sourceAccountId: KEY,
  destinationAccountId: WORKSPACE,
  sourceAmount: MONEY,
  destinationAmount: INPUT.destinationAmount,
  occurredAt: TRANSFER.occurredAt,
  status: "confirmed",
};
const validResponses = [
  ["omitted rates and optionals", responseMinimal],
  ...["draft", "pending", "confirmed", "reconciled", "voided"].map((status) => [
    `status ${status}`,
    { ...TRANSFER, status },
  ]),
  ...[null, "0", "-0", "0001", "-001.230000000000000001"].map((rate, index) => [
    `nullable response rates ${index}`,
    { ...responseMinimal, exchangeRate: rate, referenceRate: rate },
  ]),
  [
    "nonnull fee/link",
    { ...responseMinimal, fee: { amountMinor: "-0001", currency: "JPY" }, transactionId: WORKSPACE },
  ],
  [
    "different returned amounts",
    { ...responseMinimal, sourceAmount: { amountMinor: "1", currency: "JPY" }, destinationAmount: MONEY },
  ],
];
for (const [label, returned] of validResponses)
  test(`transfer-exchange: valid response ${label}, no request/rate/status equality assertions`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        assert.equal(result.status, 0);
        assert.deepEqual(JSON.parse(result.stdout), returned);
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify(returned));
        },
      },
    ));
const invalidResponses = [
  ["null", null],
  ["array", []],
  ["empty", {}],
  ["wrapped", { transfer: TRANSFER }],
  ...Object.keys(responseMinimal).map((key) => {
    const value = { ...responseMinimal };
    delete value[key];
    return [`missing ${key}`, value];
  }),
  ...["id", "sourceAccountId", "destinationAccountId", "transactionId"].flatMap((key) =>
    [null, "bad", `${ID}\n`].map((value, index) => [`${key} ${index}`, { ...responseMinimal, [key]: value }]),
  ),
  ...["sourceAmount", "destinationAmount", "fee"].flatMap((key) =>
    badMoney.map((value, index) => [`${key} ${index}`, { ...responseMinimal, [key]: value }]),
  ),
  ...["exchangeRate", "referenceRate"].flatMap((key) =>
    badRates
      .filter((value) => value !== null)
      .map((value, index) => [`${key} ${index}`, { ...responseMinimal, [key]: value }]),
  ),
  ...badDates.map((occurredAt, index) => [`date ${index}`, { ...responseMinimal, occurredAt }]),
  ...[null, "closed", false].map((status, index) => [`status ${index}`, { ...responseMinimal, status }]),
  ...["description", "executedRate", "amount", "source", "createdAt", "version", "baseCurrencyAmount", "unknown"].map(
    (key) => [`unknown ${key}`, { ...responseMinimal, [key]: "bad" }],
  ),
];
for (const [label, returned] of invalidResponses)
  test(`transfer-exchange: invalid response ${label} fails after one POST`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected transfer/);
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify(returned));
        },
      },
    ));
for (const output of ["table", "csv", "json", "quiet"])
  test(`transfer-exchange: ${output} overrides config with returned IDs/exact money/raw offset`, () =>
    fixture(
      async ({ run }) => {
        const result = await run([
          "--yes",
          ...(output === "quiet" ? ["--quiet", "--output", "json"] : ["--output", output]),
        ]);
        assert.equal(result.status, 0);
        assert.ok(result.stderr.includes(`POST ${ROUTE}`));
        if (output === "json") assert.deepEqual(JSON.parse(result.stdout), TRANSFER);
        else if (output === "quiet") assert.equal(result.stdout, `${TRANSFER.id}\n`);
        else {
          assert.ok(result.stdout.includes("-$9,007,199,254,740,993,123,456,789.01"));
          assert.ok(result.stdout.includes("0.001"));
          assert.ok(result.stdout.includes(TRANSFER.occurredAt));
          if (output === "csv") {
            assert.match(
              result.stdout,
              /^ID,STATUS,SOURCE ACCOUNT ID,DESTINATION ACCOUNT ID,SOURCE AMOUNT,DESTINATION AMOUNT,OCCURRED AT\n/,
            );
            assert.ok(result.stdout.includes('"-$9,007,199,254,740,993,123,456,789.01"'));
          } else
            assert.match(
              result.stdout,
              /^ID\s+STATUS\s+SOURCE ACCOUNT ID\s+DESTINATION ACCOUNT ID\s+SOURCE AMOUNT\s+DESTINATION AMOUNT\s+OCCURRED AT\n/,
            );
        }
        const configured = await run(["--yes"]);
        assert.equal(configured.status, 0);
        assert.match(configured.stdout, /^ID,STATUS,SOURCE ACCOUNT ID/);
      },
      { config: { workspace_id: WORKSPACE, output: "csv" } },
    ));
test("transfer-exchange: localized exact money and original timestamp independent of TZ", () =>
  fixture(async ({ run }) => {
    const result = await run(["--yes"], { LC_ALL: "de_DE.UTF-8", TZ: "Pacific/Kiritimati" });
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes("-9.007.199.254.740.993.123.456.789,01 $"));
    assert.ok(result.stdout.includes(TRANSFER.occurredAt));
  }));
for (const [status, exit] of [
  [400, 1],
  [401, 3],
  [403, 6],
  [409, 8],
  [422, 8],
  [503, 10],
])
  test(`transfer-exchange: HTTP ${status} maps to ${exit}, Retry-After does not retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, exit);
        assert.equal(result.stdout, "");
        assert.equal(requests.length, 1);
        assert.ok(!result.stderr.includes(TOKEN));
        if (status === 403) assert.match(result.stderr, /transactions:write/);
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
              traceId: "exchange-test",
              requiredScope: "transactions:write",
            }),
          );
        },
      },
    ));
for (const [label, status, body, contentType] of [
  ["malformed", 201, "{", "application/json"],
  ["empty", 201, "", "application/json"],
  ["204", 204, "", "application/json"],
  ["nonJSON", 201, "no", "text/plain"],
])
  test(`transfer-exchange: ${label} response fails without retry`, () =>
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
  test(`transfer-exchange: valid Transfer ${status} preserves generic 2xx policy`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        assert.equal(result.status, 0);
        assert.deepEqual(JSON.parse(result.stdout), TRANSFER);
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(TRANSFER));
        },
      },
    ));
test("transfer-exchange: socket drop after complete body is one uncertain attempt", () =>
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
test("transfer-exchange: server-confirmed complete body before timeout, one attempt", () =>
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
test("transfer-exchange: deliberate same-key invocations are two fake POSTs, not replay/atomicity proof", () =>
  fixture(async ({ run, requests }) => {
    const args = ["--yes", "--idempotency-key", KEY];
    assert.equal((await run(args)).status, 0);
    assert.equal((await run(args)).status, 0);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].body, requests[1].body);
    assert.ok(
      requests.every(
        (request) => request.method === "POST" && request.path === ROUTE && request.headers["idempotency-key"] === KEY,
      ),
    );
  }));

// Injected-stream primitive proofs, not full-command native PTY evidence.
for (const answer of ["yes", "no", "EOF", "SIGINT"])
  test(`transfer-exchange consent primitive: ${answer} controls callback`, async () => {
    const input = new PassThrough();
    let text = "";
    let writes = 0;
    const output = new Writable({
      write(chunk, _encoding, callback) {
        text += chunk;
        callback();
      },
    });
    const action = confirmSensitiveWrite(
      { method: "POST", path: ROUTE, workspaceId: WORKSPACE, idempotencyKey: KEY, payload: INPUT },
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
    assert.ok(text.indexOf("Idempotency-Key:") < text.indexOf("Type yes or no"));
  });
test("transfer-exchange consent primitive: failed preview permits zero callbacks", async () => {
  let writes = 0;
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback(new Error("preview failed"));
    },
  });
  output.on("error", () => {});
  await assert.rejects(
    confirmSensitiveWrite(
      { method: "POST", path: ROUTE, workspaceId: WORKSPACE, idempotencyKey: KEY, payload: INPUT },
      true,
      { input: new PassThrough(), output, isTTY: false },
    ).then(() => {
      writes++;
    }),
    /preview failed/,
  );
  assert.equal(writes, 0);
});
test("transfer-exchange: fixture isolates only the port probe and retains root traffic and malformed mutations", () =>
  fixture(async ({ apiUrl, requests }) => {
    const shapes = [
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1", authorization: `Bearer ${TOKEN}` } },
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1", "x-workspace-id": WORKSPACE } },
      { method: "POST", headers: { "user-agent": "Go-http-client/1.1" }, body: "{" },
      { method: "DELETE", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "GET", path: ROUTE, headers: { "user-agent": "savia-cli/test" } },
    ];
    const statuses = [];
    for (const { path = "/", ...shape } of shapes) {
      const response = await fetch(`${apiUrl}${path}`, shape);
      statuses.push(response.status);
      await response.text();
    }
    assert.deepEqual(statuses, [404, ...shapes.slice(1).map(() => 201)]);
    assert.deepEqual(
      requests.map(({ method, path, body }) => ({ method, path, body })),
      shapes.slice(1).map(({ method, path = "/", body = "" }) => ({ method, path, body })),
    );
  }));
