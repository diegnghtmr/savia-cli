import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const schema = await import("../../dist/commands/report-schema.mjs").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND") return {};
  throw error;
});
const TOKEN = `svt_${"a".repeat(43)}`;
const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const ROUTE = "/v1/report-runs";
const RESOURCE_PATH = `${ROUTE}/${ID}`;
const INPUT = { definitionId: WORKSPACE, format: "json" };
const RUN = { id: ID, status: "queued", format: "pdf", createdAt: "2024-02-29T23:45:01.123456+05:30" };
const AUTH_ERROR = "Error: not logged in or token expired — run 'savia auth login'.\n";
const RECOVERY = `Report run ${ID} was accepted; the server continues independently. No automatic retry.\n`;
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;
const PRESETS = [
  "monthly_summary",
  "cash_flow",
  "expenses",
  "income",
  "budget",
  "net_worth",
  "debts",
  "funds",
  "family_workspace",
  "multi_currency",
  "forecast",
  "period_comparison",
];
function validator(name) {
  assert.equal(typeof schema[name], "function", `missing ${name} export`);
  return schema[name];
}
// All arrivals count, even unknown routes. Failure evidence contains metadata only.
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
        path: ["/", ROUTE, RESOURCE_PATH].includes(path) ? path : "[redacted]",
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
async function collectFixtureBody(req, event) {
  const chunks = [];
  for await (const chunk of req) {
    event.bodyBytes += Buffer.byteLength(chunk);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
test("report: fixture preserves multibyte body across split chunks", async () => {
  const expected = '{"text":"é🙂","ok":true}';
  const raw = Buffer.from(expected, "utf8");
  const cases = [
    [raw],
    ...Array.from({ length: raw.length + 1 }, (_, cut) => [raw.subarray(0, cut), raw.subarray(cut)]),
  ];
  for (const parts of cases) {
    const event = { bodyBytes: 0 };
    async function* chunks() {
      yield* parts;
    }
    const body = await collectFixtureBody(chunks(), event);
    assert.equal(body, expected);
    assert.deepEqual(Buffer.from(body, "utf8"), raw);
    assert.equal(Buffer.byteLength(body, "utf8"), raw.length);
    assert.equal(event.bodyBytes, raw.length);
  }
});
async function fixture(
  fn,
  {
    input = INPUT,
    raw,
    response = RUN,
    status = 202,
    contentType = "application/json",
    responseRaw,
    config = { workspace_id: WORKSPACE },
    credential = "valid",
    reply,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-report-run-"));
  const requests = [],
    diagnostics = fixtureDiagnostics();
  const stderrPath = join(dir, "preview.log");
  let fileBacked = false;
  const api = await startFakeApi(async (req, res) => {
    const event = diagnostics.arrival(req, res);
    const body = await collectFixtureBody(req, event);
    requests.push({
      method: req.method,
      path: req.url,
      body,
      headers: req.headers,
      preview: fileBacked ? readFileSync(stderrPath, "utf8") : undefined,
    });
    if (reply) return reply(req, res, requests.length);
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
            scopes: ["reports:read"],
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
    const argsFor = (args) => ["report", "run", "--input", path, ...args];
    const run = (args = [], overrides = {}) =>
      runCliAsync(argsFor(args), { ...env, ...overrides }).then(diagnostics.result);
    const invoke = (args) => runCliAsync(["report", "run", ...args], env).then(diagnostics.result);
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
  assert.ok(!result.stderr.includes("invalid invocation"), "reach report-local validation");
  assert.ok(!result.stderr.includes(TOKEN));
  assert.equal(requests.length, 0);
}
function sent(result, requests, exit = 0, gets = 0) {
  assert.equal(result.status, exit);
  assert.equal(requests.length, gets + 1);
  assert.equal(requests.filter((r) => r.method === "POST").length, 1);
  assert.equal(requests.filter((r) => r.method === "GET").length, gets);
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, ROUTE);
  assert.equal(requests[0].headers["if-match"], undefined);
  for (const request of requests.slice(1)) {
    assert.equal(request.method, "GET");
    assert.equal(request.path, RESOURCE_PATH);
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers["x-workspace-id"], WORKSPACE);
    assert.equal(request.headers["idempotency-key"], undefined);
    assert.equal(request.headers["if-match"], undefined);
    assert.equal(request.body, "");
  }
}
function expectedPreview(key, input = INPUT, workspace = WORKSPACE) {
  return [
    `POST ${ROUTE}`,
    `Workspace: ${workspace}`,
    `Idempotency-Key: ${key}`,
    `Payload: ${JSON.stringify(input, null, 2).replaceAll("\n", "\\u000a")}`,
    "",
  ].join("\n");
}
const validInputs = [
  ["definition", INPUT],
  ["nullable definition present", { definitionId: null, format: "json" }],
  ["nullable preset present", { preset: null, format: "csv" }],
  ["uppercase UUID", { definitionId: WORKSPACE.toUpperCase(), format: "pdf" }],
  [
    "open nested filters",
    {
      ...INPUT,
      filters: { unknown: [null, true, 3, { deeper: "=formula\u001b\n" }], date: "not-a-date", financialLimit: -100 },
    },
  ],
  ["empty filters", { ...INPUT, filters: {} }],
  ...PRESETS.map((preset) => [`preset ${preset}`, { preset, format: "json" }]),
  ...["json", "csv", "pdf"].map((format) => [`format ${format}`, { ...INPUT, format }]),
];
const invalidInputs = [
  ["null", null],
  ["array", []],
  ["scalar", "private-input"],
  ["empty", {}],
  ["missing format", { definitionId: ID }],
  ["neither selector", { format: "json" }],
  ["both values", { ...INPUT, preset: "income" }],
  ["both null", { definitionId: null, preset: null, format: "json" }],
  ["definition null plus preset", { definitionId: null, preset: "income", format: "json" }],
  ["preset null plus definition", { ...INPUT, preset: null }],
  ["extra top property", { ...INPUT, query: {} }],
  ...[null, [], "text", 1, false].map((filters, i) => [`filters ${i}`, { ...INPUT, filters }]),
  ...[null, "JSON", "xlsx", 1, {}, false].map((format, i) => [`invalid format ${i}`, { ...INPUT, format }]),
  ...["unknown", "Income", "", 1, {}, []].map((preset, i) => [`invalid preset ${i}`, { preset, format: "json" }]),
  ...["bad", ID.slice(1), `${ID}0`, ` ${ID}`, false, 1, {}].map((definitionId, i) => [
    `UUID ${i}`,
    { ...INPUT, definitionId },
  ]),
  ...["\n", "\r", "\u2028", "\u2029"].map((suffix, i) => [`UUID suffix ${i}`, { ...INPUT, definitionId: ID + suffix }]),
];
for (const [label, value] of validInputs)
  test(`report request validator: accepts ${label}`, () =>
    assert.equal(validator("isCreateReportRunRequest")(value), true));
for (const [label, value] of invalidInputs)
  test(`report request validator: rejects ${label}`, () =>
    assert.equal(validator("isCreateReportRunRequest")(value), false));
for (const key of ["definitionId", "preset", "filters"])
  test(`report request validator: explicit undefined ${key} is not omission`, () =>
    assert.equal(validator("isCreateReportRunRequest")({ ...INPUT, [key]: undefined }), false));
const richRun = {
  ...RUN,
  definitionId: null,
  snapshotId: KEY,
  preset: '=Private, "preset"\n\u001b[31m\u202e',
  downloadUrl: "https://download.invalid/private?signature=opaque",
  expiresAt: "2000-02-29T00:00:00.000001-05:30",
};
const validRuns = [
  ["required only", RUN],
  ["rich raw record", richRun],
  [
    "all optional null",
    { ...RUN, definitionId: null, snapshotId: null, preset: null, downloadUrl: null, expiresAt: null },
  ],
  ["nonrequest preset", { ...RUN, preset: "future-server-preset" }],
  ["empty response preset", { ...RUN, preset: "" }],
  ["uppercase UUID", { ...RUN, id: ID.toUpperCase() }],
  ["century leap UTC", { ...RUN, createdAt: "2000-02-29T00:00:00Z" }],
  ["RFC3339 lowercase separators", { ...RUN, createdAt: "2024-02-29t00:00:00z" }],
  ["RFC3339 large valid offset", { ...RUN, createdAt: "2024-02-29T00:00:00+23:59" }],
  ...["queued", "processing", "completed", "failed"].map((status) => [`status ${status}`, { ...RUN, status }]),
  ...["json", "csv", "pdf"].map((format) => [`format ${format}`, { ...RUN, format }]),
  ...[
    "https://example.invalid/a",
    "urn:example:report",
    "mailto:report@example.invalid",
    "file:///tmp/report",
    "https://user:pass@example.invalid/a",
  ].map((downloadUrl, i) => [`structural URI ${i}`, { ...RUN, downloadUrl }]),
];
const invalidRuns = [
  ["null", null],
  ["array", []],
  ["extra", { ...RUN, rows: [] }],
  ["generic job", { id: ID, status: "succeeded", createdAt: RUN.createdAt }],
];
for (const key of Object.keys(RUN)) {
  const missing = { ...RUN };
  delete missing[key];
  invalidRuns.push([`missing ${key}`, missing], [`null ${key}`, { ...RUN, [key]: null }]);
}
for (const [key, values] of [
  ["id", [false, 1, {}, "bad", ID.slice(1), ID + "0"]],
  ["definitionId", [false, 1, {}, "bad"]],
  ["snapshotId", [false, 1, {}, "bad"]],
  ["preset", [false, 1, {}, []]],
  ["status", ["succeeded", "cancelled", "unknown", "COMPLETED", {}, 1]],
  ["format", ["JSON", "xlsx", {}, 1]],
  [
    "downloadUrl",
    ["", "relative/path", "/path", "https://", "https://bad host/a", "https://example.invalid/%zz", false, 1, {}],
  ],
  ["expiresAt", ["not-date", false, 1, {}]],
  [
    "createdAt",
    [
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
      false,
      1,
      {},
    ],
  ],
])
  for (const [i, value] of values.entries()) invalidRuns.push([`${key} ${i}`, { ...RUN, [key]: value }]);
// expiresAt has the same calendar, offset and fractional constraints as createdAt.
for (const [label, value] of invalidRuns.slice()) {
  if (label.startsWith("createdAt "))
    invalidRuns.push([label.replace("createdAt", "expiresAt calendar"), { ...RUN, expiresAt: value.createdAt }]);
}
for (const key of ["id", "definitionId", "snapshotId", "createdAt", "expiresAt", "downloadUrl"])
  for (const [i, suffix] of ["\n", "\r", "\u2028", "\u2029"].entries())
    invalidRuns.push([
      `${key} suffix ${i}`,
      {
        ...RUN,
        [key]: (key.endsWith("At") ? RUN.createdAt : key === "downloadUrl" ? "https://example.invalid/a" : ID) + suffix,
      },
    ]);
for (const [label, value] of validRuns)
  test(`report response validator: accepts ${label}`, () => assert.equal(validator("isReportRun")(value), true));
for (const [label, value] of invalidRuns)
  test(`report response validator: rejects ${label}`, () => assert.equal(validator("isReportRun")(value), false));
for (const key of ["definitionId", "snapshotId", "preset", "downloadUrl", "expiresAt"])
  test(`report response validator: undefined ${key} is not omission`, () =>
    assert.equal(validator("isReportRun")({ ...RUN, [key]: undefined }), false));
test("report response error: bounded named variant", () => {
  assert.equal(typeof schema.ReportRunResponseError, "function", "missing ReportRunResponseError export");
  assert.ok(new schema.ReportRunResponseError("unexpected report run") instanceof Error);
});

test("report: exact one keyed POST, raw payload, flushed preview and unchanged local state", () =>
  fixture(async ({ recorded, requests, dir }) => {
    const paths = ["config.json", "credentials.json"].map((name) => join(dir, name));
    const before = paths.map((path) => readFileSync(path));
    const result = await recorded(["--yes", "--workspace", KEY, "--idempotency-key", KEY, "--output", "json"]);
    sent(result, requests);
    assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(requests[0].headers["x-workspace-id"], KEY);
    assert.equal(requests[0].headers["idempotency-key"], KEY);
    assert.equal(requests[0].headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(requests[0].body), INPUT);
    assert.equal(requests[0].preview, expectedPreview(KEY, INPUT, KEY));
    assert.equal(result.stderr, requests[0].preview);
    assert.deepEqual(JSON.parse(result.stdout), RUN);
    assert.deepEqual(
      paths.map((path) => readFileSync(path)),
      before,
    );
  }));
for (const output of ["table", "json", "csv"])
  test(`report: quiet ${output} keeps preview and a single generated UUID key`, () =>
    fixture(async ({ recorded, requests }) => {
      const result = await recorded(["--yes", "--quiet", "--output", output]);
      sent(result, requests);
      assert.equal(result.stdout, `${ID}\n`);
      const key = requests[0].headers["idempotency-key"];
      assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.equal(requests[0].preview, expectedPreview(key));
      assert.equal(result.stderr, requests[0].preview);
    }));
test("report: nonTTY requires consent and counts zero ALL arrivals", () =>
  fixture(async ({ run, requests }) => {
    const result = await run(["--quiet"]);
    rejected(result, requests, /noninteractive writes require --yes/);
    assert.match(result.stderr, /^POST \/v1\/report-runs\n/);
  }));
for (const args of [[], ["--yes"], ["--input"], ["--input", ""], [ID, "--input", "unused", "--yes"]])
  test(`report: missing input or positional id ${JSON.stringify(args)}`, () =>
    fixture(async ({ invoke, requests }) =>
      rejected(await invoke(args), requests, /input|positional|arguments|requires/i),
    ));
for (const args of [
  [ID],
  ["--preset", "income"],
  ["--if-match", "etag"],
  ["--poll-interval", "1"],
  ["--wait-timeout", "1"],
  ["--output", "xml"],
  ["--wait=true"],
])
  test(`report: rejects invented invocation ${JSON.stringify(args)}`, () =>
    fixture(async ({ run, requests }) =>
      rejected(await run(["--yes", ...args]), requests, /flag|argument|positional|output|duplicate/i),
    ));
for (const flag of ["--workspace", "--idempotency-key"])
  for (const value of ["bad", ID + "\n", ID + "\r", ID + "\u2028", ID + "\u2029"])
    test(`report: whole UUID ${flag} ${JSON.stringify(value)}`, () =>
      fixture(async ({ run, requests }) => rejected(await run(["--yes", flag, value]), requests, /UUID/)));
for (const flag of ["--workspace", "--idempotency-key", "--output"])
  test(`report: missing ${flag} value`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes", flag]), requests, /value|requires|must/i)));
for (const [label, config, exit, diagnostic] of [
  ["missing workspace", {}, 1, /workspace/i],
  ["invalid persisted workspace", { workspace_id: "bad" }, 1, /UUID/],
])
  test(`report: workspace preflight ${label}`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, diagnostic, exit), { config }));
for (const credential of ["absent", "expired"])
  test(`report: ${credential} auth preflight`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /auth login|expired/, 3), {
      credential,
    }));
for (const [label, input] of invalidInputs)
  test(`report: invalid input ${label} zero arrivals`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /input|CreateReportRunRequest/), {
      input,
    }));
for (const [label, raw] of [
  ["malformed JSON", '{"private-input":'],
  ["fatal UTF8", Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])],
])
  test(`report: ${label} is redacted before network`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        rejected(result, requests, /input|JSON|UTF/i);
        assert.ok(!result.stderr.includes("private-input"));
      },
      { raw },
    ));
for (const [label, input] of validInputs)
  test(`report: sends valid request ${label} unmodified`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--quiet"]);
        sent(result, requests);
        assert.deepEqual(JSON.parse(requests[0].body), input);
      },
      { input },
    ));
for (const bytes of [65536, 65537])
  test(`report: actual multibyte file boundary ${bytes} bytes`, () => {
    const prefix = '{"definitionId":null,"format":"json","filters":{"text":"';
    const suffix = '"}}';
    const remaining = bytes - Buffer.byteLength(prefix + suffix);
    const raw = Buffer.from(prefix + "é".repeat(Math.floor(remaining / 2)) + "x".repeat(remaining % 2) + suffix);
    assert.equal(raw.length, bytes);
    return fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--quiet"]);
        if (bytes === 65536) {
          sent(result, requests);
          assert.equal(Buffer.byteLength(requests[0].body), bytes);
        } else rejected(result, requests, /65536|64|large|size/i);
      },
      { raw },
    );
  });
test("report: FIFO input rejects without blocking or sending requests", { skip: process.platform === "win32" }, () =>
  fixture(async ({ run, requests, dir }) => {
    const fifo = join(dir, "fifo");
    execFileSync("mkfifo", [fifo]);
    rejected(await run(["--yes", "--input", fifo]), requests, /input|regular|file/i);
  }),
);
test("report: missing and directory input are bounded local failures", () =>
  fixture(async ({ run, requests, dir }) => {
    rejected(await run(["--yes", "--input", join(dir, "missing.json")]), requests, /input|read|file/i);
    rejected(await run(["--yes", "--input", dir]), requests, /input|regular|file/i);
  }));
for (const [label, response] of validRuns)
  test(`report: raw returned record ${label}, nulls and omissions unchanged`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests, response.status === "failed" ? 1 : 0);
        assert.equal(result.stdout, `${JSON.stringify(response, null, 2)}\n`);
      },
      { response },
    ));
for (const status of [200, 201, 202])
  test(`report: inherited JSON success policy accepts ${status}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests);
        assert.deepEqual(JSON.parse(result.stdout), RUN);
      },
      { status },
    ));
for (const status of ["queued", "processing", "completed", "failed"])
  test(`report: default ${status} emits resource without GET`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests, status === "failed" ? 1 : 0);
        assert.deepEqual(JSON.parse(result.stdout), { ...RUN, status });
        if (status === "failed") assert.match(result.stderr, /report run failed/i);
      },
      { response: { ...RUN, status } },
    ));
for (const output of ["table", "csv", "json"])
  test(`report: ${output} returned record preserves raw JSON but summary never exposes download link`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", output]);
        sent(result, requests);
        if (output === "json") assert.equal(result.stdout, `${JSON.stringify(richRun, null, 2)}\n`);
        else {
          assert.ok(!result.stdout.includes("private"));
          assert.ok(!result.stdout.includes("\u001b"));
          assert.ok(!result.stdout.includes("\u202e"));
          assert.ok(result.stdout.includes(ID));
          assert.ok(result.stdout.includes(RUN.createdAt));
          if (output === "csv")
            assert.equal(result.stdout, `ID,STATUS,FORMAT,CREATED AT\n${ID},queued,pdf,${RUN.createdAt}\n`);
          else assert.match(result.stdout, /^ID\s+STATUS\s+FORMAT\s+CREATED AT\n/);
        }
      },
      { response: richRun },
    ));
test("report: configured output and explicit override", () =>
  fixture(
    async ({ run, requests }) => {
      const first = await run(["--yes"]);
      assert.match(first.stdout, /^ID,STATUS,FORMAT,CREATED AT\n/);
      const second = await run(["--yes", "--output", "json"]);
      assert.deepEqual(JSON.parse(second.stdout), RUN);
      assert.equal(requests.length, 2);
    },
    { config: { workspace_id: WORKSPACE, output: "csv" } },
  ));
for (const [label, response] of invalidRuns)
  test(`report: malformed accepted resource ${label} fails without retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected report run|report.*response/i);
      },
      { response },
    ));
for (const [status, responseRaw, contentType] of [
  [204, "", "application/json"],
  [200, "{", "application/json"],
  [202, "{", "application/json"],
  [201, "text", "text/plain"],
])
  test(`report: malformed successful transport ${status}/${contentType}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
      },
      { status, responseRaw, contentType },
    ));
const HTTP_EXITS = [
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
];
for (const [status, exit] of HTTP_EXITS)
  test(`report: POST HTTP ${status} mapped ${exit} with exactly one arrival`, () =>
    fixture(
      async ({ recorded, requests }) => {
        const result = await recorded(["--yes"]);
        sent(result, requests, exit);
        assert.equal(result.stdout, "");
        assert.ok(!result.stderr.includes(TOKEN));
        if (status === 401) {
          const preview = requests[0].preview;
          const key = requests[0].headers["idempotency-key"];
          assert.equal(typeof preview, "string");
          assert.equal(preview, expectedPreview(key));
          assert.equal(result.stderr, preview + AUTH_ERROR);
          assert.ok(!result.stderr.includes("private-api-detail"));
        }
      },
      {
        status,
        contentType: "application/problem+json",
        response: {
          type: "about:blank",
          title: "private-api-detail",
          status,
          detail: "private-api-detail",
          code: "synthetic",
          traceId: "test",
          requiredScope: "reports:read",
        },
      },
    ));
for (const failure of ["timeout", "socket drop"])
  test(`report: creation ${failure} never retries`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "100" });
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /timeout|timed out|network|connect|could not reach/i);
      },
      {
        reply: (req, res) => {
          if (failure === "socket drop") req.socket.destroy();
        },
      },
    ));

function respond(res, value, status = 200) {
  res.writeHead(status, { "content-type": status >= 400 ? "application/problem+json" : "application/json" });
  res.end(JSON.stringify(value));
}
for (const status of ["completed", "failed"])
  test(`report: --wait accepted ${status} never GETs`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--wait", "--output", "json"]);
        sent(result, requests, status === "failed" ? 1 : 0);
        assert.deepEqual(JSON.parse(result.stdout), { ...RUN, status });
      },
      { response: { ...RUN, status } },
    ));
for (const terminal of ["completed", "failed"])
  test(`report: --wait queued processing ${terminal} polls returned ID only`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--wait", "--output", "json"]);
        sent(result, requests, terminal === "failed" ? 1 : 0, 2);
        assert.deepEqual(JSON.parse(result.stdout), { ...richRun, status: terminal });
        if (terminal === "failed") assert.match(result.stderr, /report run failed/i);
      },
      {
        reply: (req, res, count) =>
          respond(
            res,
            count === 1 ? RUN : { ...richRun, status: count === 2 ? "processing" : terminal },
            count === 1 ? 202 : 200,
          ),
      },
    ));
for (const [status, exit] of HTTP_EXITS)
  test(`report: waiting GET ${status} fails fast with mapped exit and accepted recovery ID`, () =>
    fixture(
      async ({ recorded, requests }) => {
        const result = await recorded(["--yes", "--wait", "--output", "json"]);
        sent(result, requests, exit, 1);
        assert.deepEqual(JSON.parse(result.stdout), RUN);
        assert.ok(result.stderr.includes(RECOVERY));
        assert.ok(!result.stderr.includes("no write sent"));
        assert.ok(!result.stderr.includes(TOKEN));
        if (status === 401) {
          assert.ok(!result.stderr.includes("private-api-detail"));
          const preview = requests[0].preview;
          assert.equal(preview, expectedPreview(requests[0].headers["idempotency-key"]));
          assert.equal(result.stderr, preview + RECOVERY + AUTH_ERROR);
        }
      },
      {
        reply: (req, res, count) =>
          respond(
            res,
            count === 1
              ? RUN
              : {
                  type: "about:blank",
                  title: "private-api-detail",
                  status,
                  detail: "private-api-detail",
                  code: "synthetic",
                  traceId: "test",
                },
            count === 1 ? 202 : status,
          ),
      },
    ));
test("report: malformed GET preserves last validated resource and stops without replay", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--wait", "--output", "json"]);
      sent(result, requests, 1, 2);
      assert.deepEqual(JSON.parse(result.stdout), { ...RUN, status: "processing" });
      assert.ok(result.stderr.includes(RECOVERY));
    },
    {
      reply: (req, res, count) =>
        respond(
          res,
          count === 1 ? RUN : count === 2 ? { ...RUN, status: "processing" } : { ...RUN, rows: [] },
          count === 1 ? 202 : 200,
        ),
    },
  ));
for (const [status, responseRaw] of [
  [200, "{"],
  [201, "{"],
  [202, "{"],
  [204, ""],
])
  test(`report: malformed waiting transport ${status} retains accepted resource`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--wait", "--output", "json"]);
        sent(result, requests, 1, 1);
        assert.deepEqual(JSON.parse(result.stdout), RUN);
        assert.ok(result.stderr.includes(RECOVERY));
      },
      {
        reply: (req, res, count) => {
          if (count === 1) respond(res, RUN, 202);
          else {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(responseRaw);
          }
        },
      },
    ));
for (const failure of ["timeout", "socket drop"])
  test(`report: waiting ${failure} retains accepted resource; no POST replay or GET retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--wait", "--quiet"], { SAVIA_API_TIMEOUT_MS: "100" });
        sent(result, requests, 1, 1);
        assert.equal(result.stdout, `${ID}\n`);
        assert.ok(result.stderr.includes(RECOVERY));
        assert.ok(!result.stderr.includes("no write sent"));
      },
      {
        reply: (req, res, count) => {
          if (count === 1) respond(res, RUN, 202);
          else if (failure === "socket drop") req.socket.destroy();
        },
      },
    ));
test("report: unsafe URI is structural data, never authority to fetch or save", () =>
  fixture(
    async ({ run, requests, dir }) => {
      const result = await run(["--yes", "--wait", "--output", "json"]);
      sent(result, requests);
      assert.deepEqual(JSON.parse(result.stdout), {
        ...RUN,
        status: "completed",
        downloadUrl: "file:///tmp/never-save-report",
      });
      assert.equal(readFileSync(join(dir, "input.json"), "utf8"), JSON.stringify(INPUT));
    },
    { response: { ...RUN, status: "completed", downloadUrl: "file:///tmp/never-save-report" } },
  ));

test("report fixture: diagnostics enrich original AssertionError without exposing payload", () => {
  const diagnostics = fixtureDiagnostics();
  const error = new assert.AssertionError({
    actual: 1,
    expected: 2,
    operator: "strictEqual",
    message: "metadata-only mismatch",
  });
  const identity = error,
    stack = error.stack;
  diagnostics.attach(error, 12);
  assert.equal(error, identity);
  assert.equal(error.actual, 1);
  assert.equal(error.expected, 2);
  assert.equal(error.operator, "strictEqual");
  assert.ok(error.message.includes("Fixture diagnostics:"));
  assert.ok(error.stack.startsWith(stack));
  assert.ok(error.stack.includes("Fixture diagnostics:"));
});
test("report fixture: real spec reporter sees metadata, not private fixture values", () => {
  const dir = mkdtempSync(join(tmpdir(), "savia-report-diagnostics-"));
  try {
    const path = join(dir, "diagnostics.test.mjs");
    writeFileSync(
      path,
      `import assert from 'node:assert/strict';\nimport test from 'node:test';\nconst ROUTE = ${JSON.stringify(ROUTE)};\nconst RESOURCE_PATH = ${JSON.stringify(RESOURCE_PATH)};\n${fixtureDiagnostics.toString()}\ntest('safe fixture failure', () => {\n const d = fixtureDiagnostics();\n d.arrival({method:'POST', url:'/unexpected?private-query', headers:{authorization:'private-token', 'user-agent':'private-agent'}}, {once(){}});\n d.result({status:1, stdout:'private-output', stderr:'private-error'});\n try { assert.equal(1, 2, 'safe mismatch'); } catch (error) { d.attach(error, 1); throw error; }\n});\n`,
    );
    const env = { ...process.env, NODE_OPTIONS: "" };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=spec", path], { encoding: "utf8", env });
    assert.equal(result.status, 1);
    const output = result.stdout + result.stderr;
    assert.ok(output.includes("safe mismatch"));
    assert.ok(output.includes("Fixture diagnostics:"));
    assert.ok(output.includes('"totalArrivals":1'));
    for (const privateValue of ["private-query", "private-token", "private-agent", "private-output", "private-error"])
      assert.ok(!output.includes(privateValue));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("report fixture: uncapped arrivals, capped samples, stripped query and redacted secrets", () => {
  const diagnostics = fixtureDiagnostics();
  for (let i = 0; i < 12; i++)
    diagnostics.arrival(
      {
        method: "POST",
        url: `${ROUTE}?private-query`,
        headers: { authorization: TOKEN, "user-agent": "private-agent" },
      },
      { once() {} },
    );
  diagnostics.result({ status: 1, stdout: "private-output", stderr: TOKEN });
  const error = new assert.AssertionError({ actual: 1, expected: 2, message: "safe" });
  diagnostics.attach(error, 12);
  const evidence = JSON.parse(error.message.split("Fixture diagnostics: ")[1]);
  assert.equal(evidence.totalArrivals, 12);
  assert.equal(evidence.arrivals.length, 8);
  assert.equal(evidence.totalCliResults, 1);
  for (const privateValue of [TOKEN, "private-query", "private-agent", "private-output"])
    assert.ok(!error.message.includes(privateValue));
});
