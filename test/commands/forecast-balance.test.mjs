import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const schema = await import("../../dist/commands/forecast-schema.mjs").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND") return {};
  throw error;
});
const TOKEN = `svt_${"a".repeat(43)}`;
const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const ROUTE = "/v1/forecasts/balance";
const RESOURCE_PATH = `/v1/jobs/${ID}`;
const INPUT = {};
const JOB = { id: ID, type: "future-server-type", status: "queued", createdAt: "2024-02-29T23:45:01.123456+05:30" };
const PROBLEM = {
  type: "../private-problems/balance",
  title: "private-job-title",
  status: 599,
  code: "private-job-code",
  traceId: "private-job-trace",
  detail: "private-job-detail",
  instance: "file:///tmp/never-follow-job",
  errors: [{ field: "", code: "", message: "=private-message" }],
  retryable: true,
  extra: { nested: [null, true, { url: "https://download.invalid/private?signature=opaque" }] },
};
const RICH_JOB = {
  ...JOB,
  type: '=Private, "type"\n\u001b[31m\u202e',
  progressPercent: 100,
  resultResourceId: KEY,
  error: PROBLEM,
  startedAt: "2026-01-01T00:00:00Z",
  completedAt: "2000-02-29T00:00:00.000001-05:30",
};
const AUTH_ERROR = "Error: not logged in or token expired — run 'savia auth login'.\n";
const RECOVERY = `Forecast job ${ID} was accepted; the server continues independently. No automatic retry.\n`;
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;
const TERMINAL = ["completed", "failed", "cancelled", "dead_letter"];
function validator() {
  assert.equal(typeof schema.isForecastRequest, "function", "missing isForecastRequest export");
  return schema.isForecastRequest;
}
// Ledger records EVERY arrival; only diagnostic samples are capped and sanitized.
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
async function fixture(
  fn,
  {
    input = INPUT,
    raw,
    response = JOB,
    status = 202,
    contentType = "application/json",
    responseRaw,
    config = { workspace_id: WORKSPACE },
    credential = "valid",
    reply,
    interruptOnGet = 0,
    watchOpen = false,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-forecast-balance-"));
  const requests = [],
    diagnostics = fixtureDiagnostics();
  const stderrPath = join(dir, "preview.log");
  let fileBacked = false,
    activeChild;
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
    if (req.method === "GET" && requests.filter((r) => r.method === "GET").length === interruptOnGet) {
      assert.ok(activeChild, "recorded child required for deterministic local SIGINT");
      activeChild.kill("SIGINT");
      return;
    }
    if (reply) return reply(req, res, requests.length);
    res.writeHead(status, { "content-type": contentType });
    res.end(responseRaw ?? JSON.stringify(response));
  });
  try {
    const bin = join(dir, "bin");
    if (watchOpen && process.platform !== "win32") {
      mkdirSync(bin);
      for (const name of ["xdg-open", "open", "gio", "sensible-browser"])
        writeFileSync(join(bin, name), '#!/bin/sh\nprintf "opened\\n" >> "$SAVIA_OPEN_LOG"\n', { mode: 0o700 });
    }
    writeFileSync(join(dir, "config.json"), JSON.stringify(config), { mode: 0o600 });
    // Empty stored scope list deliberately proves there is no client-side grant/login gate.
    if (credential !== "absent")
      writeFileSync(
        join(dir, "credentials.json"),
        JSON.stringify({
          [api.baseUrl]: {
            token: TOKEN,
            expiresAt: credential === "expired" ? "2000-01-01T00:00:00Z" : "2999-01-01T00:00:00Z",
            scopes: [],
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
      PATH: watchOpen && process.platform !== "win32" ? `${bin}:${process.env.PATH}` : process.env.PATH,
      SAVIA_OPEN_LOG: watchOpen ? join(dir, "opened.log") : undefined,
    };
    const argsFor = (args) => ["forecast", "balance", "--input", path, ...args];
    const run = (args = [], overrides = {}) =>
      runCliAsync(argsFor(args), { ...env, ...overrides }).then(diagnostics.result);
    const invoke = (args) => runCliAsync(["forecast", "balance", ...args], env).then(diagnostics.result);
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
            activeChild = child;
            let stdout = "";
            child.stdout.on("data", (chunk) => {
              stdout += chunk;
            });
            child.once("error", reject);
            child.once("close", (status) => resolve({ status, stdout, stderr: readFileSync(stderrPath, "utf8") }));
          }),
        );
      } finally {
        activeChild = undefined;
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
  assert.ok(!result.stderr.includes("invalid invocation"), "reach forecast-local validation");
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
  ["empty object, no inserted defaults", {}],
  ...[1, 90, 730].map((horizonDays) => [`horizon ${horizonDays}`, { horizonDays }]),
  ...[false, true].map((includeScenarios) => [`scenarios ${includeScenarios}`, { includeScenarios }]),
  ["empty accounts", { accountIds: [] }],
  ["one account", { accountIds: [WORKSPACE] }],
  ["unique accounts", { accountIds: [WORKSPACE, KEY] }],
  ["uppercase UUID", { accountIds: [WORKSPACE.toUpperCase()] }],
  ["unique raw spellings, no normalization", { accountIds: [WORKSPACE, WORKSPACE.toUpperCase()] }],
  ["all optional fields", { horizonDays: 730, accountIds: [WORKSPACE, KEY], includeScenarios: true }],
];
const invalidInputs = [
  ["null", null],
  ["array", []],
  ["scalar", false],
  ...[null, 0, 731, -1, 1.5, "90", false, {}, []].map((horizonDays, i) => [`horizon ${i}`, { horizonDays }]),
  ...[null, "false", 0, 1, {}, []].map((includeScenarios, i) => [`scenarios ${i}`, { includeScenarios }]),
  ...[null, false, 1, {}, WORKSPACE, [null], [false], [1], [{}], ["bad"], [WORKSPACE, WORKSPACE]].map(
    (accountIds, i) => [`accounts ${i}`, { accountIds }],
  ),
  ...["from", "to", "format", "resource", "resultResourceId", "unknown"].map((key) => [
    `extra ${key}`,
    { [key]: null },
  ]),
  ...["\n", "\r", "\u2028", "\u2029"].map((suffix, i) => [`UUID suffix ${i}`, { accountIds: [WORKSPACE + suffix] }]),
];
for (const [label, input] of validInputs)
  test(`ForecastRequest guard: accepts ${label}`, () => assert.equal(validator()(input), true));
for (const [label, input] of invalidInputs)
  test(`ForecastRequest guard: rejects ${label}`, () => assert.equal(validator()(input), false));
for (const key of ["horizonDays", "accountIds", "includeScenarios"])
  test(`ForecastRequest guard: undefined ${key} is not omission`, () =>
    assert.equal(validator()({ [key]: undefined }), false));
for (const horizonDays of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])
  test(`ForecastRequest guard: rejects nonfinite horizon ${String(horizonDays)}`, () =>
    assert.equal(validator()({ horizonDays }), false));

test("forecast: exact one keyed POST, empty body without defaults, flushed preview and immutable credentials/config", () =>
  fixture(async ({ recorded, requests, dir }) => {
    const paths = ["config.json", "credentials.json"].map((name) => join(dir, name));
    const before = paths.map((path) => readFileSync(path));
    const result = await recorded(["--yes", "--workspace", KEY, "--idempotency-key", KEY, "--output", "json"]);
    sent(result, requests);
    assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(requests[0].headers["x-workspace-id"], KEY);
    assert.equal(requests[0].headers["idempotency-key"], KEY);
    assert.equal(requests[0].headers["content-type"], "application/json");
    assert.equal(requests[0].body, "{}");
    assert.equal(requests[0].preview, expectedPreview(KEY, INPUT, KEY));
    assert.equal(result.stderr, requests[0].preview);
    assert.equal(result.stdout, `${JSON.stringify(JOB, null, 2)}\n`);
    assert.deepEqual(
      paths.map((path) => readFileSync(path)),
      before,
    );
    assert.deepEqual(readdirSync(dir).sort(), ["config.json", "credentials.json", "input.json", "preview.log"]);
  }));
for (const output of ["table", "json", "csv"])
  test(`forecast: quiet ${output} prints Job ID, not resultResourceId, with one generated preview key`, () =>
    fixture(
      async ({ recorded, requests }) => {
        const result = await recorded(["--yes", "--quiet", "--output", output]);
        sent(result, requests);
        assert.equal(result.stdout, `${ID}\n`);
        const key = requests[0].headers["idempotency-key"];
        assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
        assert.equal(result.stderr, expectedPreview(key));
        assert.equal(requests[0].preview, result.stderr);
      },
      { response: { ...RICH_JOB, status: "completed" } },
    ));
test("forecast: nonTTY without yes previews then counts zero ALL arrivals", () =>
  fixture(async ({ run, requests }) => {
    const result = await run(["--quiet"]);
    rejected(result, requests, /noninteractive writes require --yes/);
    assert.match(result.stderr, /^POST \/v1\/forecasts\/balance\n/);
  }));
for (const args of [[], ["--yes"], ["--input"], ["--input", ""]])
  test(`forecast: input is required even for empty ForecastRequest ${JSON.stringify(args)}`, () =>
    fixture(async ({ invoke, requests }) => rejected(await invoke(args), requests, /input|value|file/i)));
for (const args of [
  [ID],
  ["--if-match", "etag"],
  ["--download"],
  ["--output-file", "file"],
  ["--horizon-days", "90"],
  ["--account-id", WORKSPACE],
  ["--include-scenarios"],
  ["--poll-interval", "1"],
  ["--wait-timeout", "1"],
  ["--wait=true"],
  ["--output", "xml"],
])
  test(`forecast: rejects invented invocation ${JSON.stringify(args)}`, () =>
    fixture(async ({ run, requests }) =>
      rejected(await run(["--yes", ...args]), requests, /flag|argument|positional|output/i),
    ));
for (const flag of ["--workspace", "--idempotency-key"])
  for (const value of ["bad", ID + "\n", ID + "\r", ID + "\u2028", ID + "\u2029"])
    test(`forecast: whole UUID ${flag} ${JSON.stringify(value)}`, () =>
      fixture(async ({ run, requests }) => rejected(await run(["--yes", flag, value]), requests, /UUID/)));
for (const flag of ["--workspace", "--idempotency-key", "--output"])
  test(`forecast: missing ${flag} value`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes", flag]), requests, /value|requires|must/i)));
for (const [label, config] of [
  ["missing workspace", {}],
  ["invalid persisted workspace", { workspace_id: "bad" }],
  ["invalid persisted output", { workspace_id: WORKSPACE, output: "xml" }],
])
  test(`forecast: ${label} zero arrivals`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /workspace|config|output/i, 1), {
      config,
    }));
for (const name of ["config.json", "credentials.json"])
  test(`forecast: corrupt ${name} is redacted`, () =>
    fixture(async ({ run, requests, dir }) => {
      writeFileSync(join(dir, name), '{"private-local-data":', { mode: 0o600 });
      const result = await run(["--yes"]);
      rejected(result, requests, /config|credential/i, 1);
      assert.ok(!result.stderr.includes("private-local-data"));
    }));
for (const credential of ["absent", "expired"])
  test(`forecast: ${credential} auth before malformed input`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /auth login|expired/, 3), {
      credential,
      raw: '{"private-input":',
    }));
for (const [label, input] of invalidInputs)
  test(`forecast: invalid file payload ${label} no arrivals`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /input|ForecastRequest/), { input }));
for (const [label, raw] of [
  ["malformed JSON", '{"private-input":'],
  ["fatal UTF8", Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])],
])
  test(`forecast: ${label} file is redacted`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        rejected(result, requests, /input|JSON|UTF/i);
        assert.ok(!result.stderr.includes("private-input"));
      },
      { raw },
    ));
for (const [label, input] of validInputs)
  test(`forecast: sends ${label} unchanged without account lookup`, () =>
    fixture(
      async ({ run, requests }) => {
        sent(await run(["--yes", "--quiet"]), requests);
        assert.deepEqual(JSON.parse(requests[0].body), input);
      },
      { input },
    ));
for (const bytes of [65536, 65537])
  test(`forecast: actual UTF8 Buffer boundary ${bytes} bytes`, () => {
    const raw = Buffer.from("{}" + " ".repeat(bytes - 2));
    assert.equal(raw.length, bytes);
    return fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--quiet"]);
        if (bytes === 65536) {
          sent(result, requests);
          assert.equal(requests[0].body, "{}");
        } else rejected(result, requests, /65536|64|large|size/i);
      },
      { raw },
    );
  });
test("forecast: FIFO is rejected without blocking", { skip: process.platform === "win32" }, () =>
  fixture(async ({ run, requests, dir }) => {
    const fifo = join(dir, "fifo");
    execFileSync("mkfifo", [fifo]);
    rejected(await run(["--yes", "--input", fifo]), requests, /input|regular|file/i);
  }),
);
test("forecast: missing/directory input reject before requests", () =>
  fixture(async ({ run, requests, dir }) => {
    rejected(await run(["--yes", "--input", join(dir, "missing.json")]), requests, /input|read|file/i);
    rejected(await run(["--yes", "--input", dir]), requests, /input|regular|file/i);
  }));
for (const [index, response] of [
  JOB,
  RICH_JOB,
  { ...JOB, type: "", progressPercent: null, resultResourceId: null, error: null, startedAt: null, completedAt: null },
  { ...JOB, error: { type: "", title: "", status: 100, code: "", traceId: "" } },
].entries())
  test(`forecast: raw Job preserves nested extras/lifecycle/nulls case ${index}`, () =>
    fixture(
      async ({ run, requests, dir }) => {
        const before = readdirSync(dir).sort();
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests);
        assert.equal(result.stdout, `${JSON.stringify(response, null, 2)}\n`);
        assert.deepEqual(readdirSync(dir).sort(), before);
      },
      { response, watchOpen: true },
    ));
for (const progressPercent of [undefined, null, 0, 50, 100])
  for (const output of ["table", "csv"])
    test(`forecast: ${output} safe summary progress ${String(progressPercent)} excludes type/problem/result ID`, () => {
      const response = { ...RICH_JOB };
      if (progressPercent === undefined) delete response.progressPercent;
      else response.progressPercent = progressPercent;
      return fixture(
        async ({ run, requests }) => {
          const result = await run(["--yes", "--output", output]);
          sent(result, requests);
          for (const privateValue of ["Private", "private-job", "signature", KEY, "\u001b", "\u202e"])
            assert.ok(!result.stdout.includes(privateValue));
          const cell = progressPercent == null ? "" : String(progressPercent);
          if (output === "csv")
            assert.equal(result.stdout, `ID,STATUS,PROGRESS,CREATED AT\n${ID},queued,${cell},${JOB.createdAt}\n`);
          else assert.match(result.stdout, /^ID\s+STATUS\s+PROGRESS\s+CREATED AT\n/);
        },
        { response },
      );
    });
test("forecast: configured CSV and explicit JSON override", () =>
  fixture(
    async ({ run, requests }) => {
      assert.match((await run(["--yes"])).stdout, /^ID,STATUS,PROGRESS,CREATED AT\n/);
      assert.deepEqual(JSON.parse((await run(["--yes", "--output", "json"])).stdout), JOB);
      assert.equal(requests.length, 2);
    },
    { config: { workspace_id: WORKSPACE, output: "csv" } },
  ));
for (const status of ["queued", "processing", ...TERMINAL])
  for (const wait of [false, true]) {
    if (wait && !TERMINAL.includes(status)) continue;
    test(`forecast: ${wait ? "wait" : "immediate"} ${status} returns Job metadata without GET`, () =>
      fixture(
        async ({ recorded, requests }) => {
          const result = await recorded(["--yes", ...(wait ? ["--wait"] : []), "--output", "json"]);
          const failed = TERMINAL.includes(status) && status !== "completed";
          sent(result, requests, failed ? 1 : 0);
          assert.deepEqual(JSON.parse(result.stdout), { ...RICH_JOB, status });
          const preview = requests[0].preview;
          assert.equal(preview, expectedPreview(requests[0].headers["idempotency-key"]));
          assert.equal(result.stderr, preview + (failed ? `Error: forecast job ${status}.\n` : ""));
          assert.ok(!result.stderr.includes("private-job"));
        },
        { response: { ...RICH_JOB, status }, watchOpen: true },
      ));
  }
const malformedJobs = [
  ["generic envelope", { jobId: ID }],
  ["Forecast result", { id: KEY, series: [] }],
  ["missing type", { id: ID, status: "queued", createdAt: JOB.createdAt }],
  ["unknown status", { ...JOB, status: "succeeded" }],
  ["extra format", { ...JOB, format: "json" }],
  ["fractional progress", { ...JOB, progressPercent: 50.5 }],
  ["out of range progress", { ...JOB, progressPercent: 101 }],
  ["bad nullable UUID", { ...JOB, resultResourceId: "bad" }],
  ["bad calendar", { ...JOB, createdAt: "1900-02-29T00:00:00Z" }],
  ["missing required problem status", { ...JOB, error: { type: "relative", title: "x", code: "x", traceId: "x" } }],
  [
    "invalid nested field violation cannot be filtered",
    { ...JOB, error: { ...PROBLEM, errors: [PROBLEM.errors[0], { field: "x", code: "x" }] } },
  ],
];
for (const [label, response] of malformedJobs)
  test(`forecast: malformed accepted Job ${label} no retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected job|job.*response/i);
        assert.ok(!result.stderr.includes("private-job"));
      },
      { response },
    ));
for (const status of [200, 201, 202])
  test(`forecast: inherited valid JSON 2xx ${status}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests);
        assert.deepEqual(JSON.parse(result.stdout), JOB);
      },
      { status },
    ));
for (const [status, responseRaw, contentType] of [
  [204, "", "application/json"],
  [200, "{", "application/json"],
  [202, "{", "application/json"],
  [201, "text", "text/plain"],
])
  test(`forecast: malformed successful transport ${status}/${contentType}`, () =>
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
  test(`forecast: POST HTTP ${status} mapped ${exit}, single write and no scope grant`, () =>
    fixture(
      async ({ recorded, requests, dir }) => {
        const before = readFileSync(join(dir, "credentials.json"));
        const result = await recorded(["--yes"]);
        sent(result, requests, exit);
        assert.equal(result.stdout, "");
        assert.ok(!result.stderr.includes(TOKEN));
        assert.deepEqual(readFileSync(join(dir, "credentials.json")), before);
        if (status === 403) assert.match(result.stderr, /reports:read/);
        if (status === 401) {
          const preview = requests[0].preview;
          assert.equal(typeof preview, "string");
          assert.equal(preview, expectedPreview(requests[0].headers["idempotency-key"]));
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
  test(`forecast: creation ${failure} no POST replay`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "100" });
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /timeout|timed out|could not reach/i);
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
for (const terminal of TERMINAL)
  test(`forecast: sequential Job polling reaches ${terminal} without Forecast/result/ProblemDetails fetch`, () => {
    const arrivals = [];
    return fixture(
      async ({ recorded, requests, dir }) => {
        const before = readdirSync(dir);
        const result = await recorded(["--yes", "--wait", "--output", "json"]);
        sent(result, requests, terminal === "completed" ? 0 : 1, 2);
        assert.deepEqual(JSON.parse(result.stdout), { ...RICH_JOB, status: terminal });
        assert.ok(arrivals[1] - arrivals[0] >= 900);
        assert.ok(arrivals[2] - arrivals[1] >= 900);
        const preview = requests[0].preview;
        assert.equal(result.stderr, preview + (terminal === "completed" ? "" : `Error: forecast job ${terminal}.\n`));
        assert.deepEqual(readdirSync(dir).sort(), [...before, "preview.log"].sort());
      },
      {
        watchOpen: true,
        input: { accountIds: [WORKSPACE] },
        reply: (req, res, count) => {
          arrivals.push(performance.now());
          respond(
            res,
            count === 1 ? JOB : { ...RICH_JOB, status: count === 2 ? "processing" : terminal },
            count === 1 ? 202 : 200,
          );
        },
      },
    );
  });
test("forecast: later returned Job IDs remain raw but polling route stays the accepted ID", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--wait", "--quiet"]);
      sent(result, requests, 0, 2);
      assert.equal(result.stdout, `${KEY}\n`);
    },
    {
      reply: (req, res, count) =>
        respond(
          res,
          count === 1 ? JOB : { ...RICH_JOB, id: KEY, status: count === 2 ? "processing" : "completed" },
          count === 1 ? 202 : 200,
        ),
    },
  ));
for (const [status, exit] of HTTP_EXITS)
  test(`forecast: authenticated GET HTTP ${status} no named scope gate, fail-fast mapped ${exit}`, () =>
    fixture(
      async ({ recorded, requests }) => {
        const result = await recorded(["--yes", "--wait", "--output", "json"]);
        sent(result, requests, exit, 1);
        assert.deepEqual(JSON.parse(result.stdout), JOB);
        assert.ok(result.stderr.includes(RECOVERY));
        assert.ok(!result.stderr.includes(TOKEN));
        assert.ok(!result.stderr.includes("no write sent"));
        if (status === 401) {
          const preview = requests[0].preview;
          assert.equal(preview, expectedPreview(requests[0].headers["idempotency-key"]));
          assert.equal(result.stderr, preview + RECOVERY + AUTH_ERROR);
          assert.ok(!result.stderr.includes("private-api-detail"));
        }
      },
      {
        reply: (req, res, count) =>
          respond(
            res,
            count === 1
              ? JOB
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
test("forecast: malformed Job GET retains last validated processing metadata", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--wait", "--output", "json"]);
      sent(result, requests, 1, 2);
      assert.deepEqual(JSON.parse(result.stdout), { ...RICH_JOB, status: "processing" });
      assert.ok(result.stderr.includes(RECOVERY));
    },
    {
      reply: (req, res, count) =>
        respond(
          res,
          count === 1 ? JOB : count === 2 ? { ...RICH_JOB, status: "processing" } : { ...JOB, progressPercent: "50" },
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
  test(`forecast: malformed GET transport ${status} retains accepted Job`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--wait", "--quiet"]);
        sent(result, requests, 1, 1);
        assert.equal(result.stdout, `${ID}\n`);
        assert.ok(result.stderr.includes(RECOVERY));
      },
      {
        reply: (req, res, count) => {
          if (count === 1) respond(res, JOB, 202);
          else {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(responseRaw);
          }
        },
      },
    ));
for (const failure of ["timeout", "socket drop"])
  test(`forecast: waiting ${failure} no GET retry or POST replay`, () =>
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
          if (count === 1) respond(res, JOB, 202);
          else if (failure === "socket drop") req.socket.destroy();
        },
      },
    ));
for (const interruptOnGet of [1, 2])
  test(
    `forecast: local SIGINT during GET ${interruptOnGet} last Job and exact accepted recovery`,
    { skip: process.platform === "win32" },
    () =>
      fixture(
        async ({ recorded, requests }) => {
          const result = await recorded(["--yes", "--wait", "--output", "json"]);
          sent(result, requests, 130, interruptOnGet);
          assert.deepEqual(
            JSON.parse(result.stdout),
            interruptOnGet === 1 ? JOB : { ...RICH_JOB, status: "processing" },
          );
          const preview = requests[0].preview;
          assert.equal(result.stderr, preview + RECOVERY + "Cancelled: local forecast waiting stopped.\n");
          assert.ok(!result.stderr.includes("no write sent"));
          assert.ok(!/server.*(?:was|is) cancel|job cancelled/i.test(result.stderr));
          assert.ok(!result.stderr.includes(TOKEN));
        },
        {
          interruptOnGet,
          reply: (req, res, count) =>
            respond(res, count === 1 ? JOB : { ...RICH_JOB, status: "processing" }, count === 1 ? 202 : 200),
        },
      ),
  );

test("forecast fixture: preserves original AssertionError identity and cached stack", () => {
  const diagnostics = fixtureDiagnostics();
  const error = new assert.AssertionError({
    actual: 1,
    expected: 2,
    operator: "strictEqual",
    message: "safe mismatch",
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
test("forecast fixture: root/probes uncapped, evidence samples bounded and private values absent", () => {
  const diagnostics = fixtureDiagnostics();
  for (let i = 0; i < 12; i++)
    diagnostics.arrival(
      {
        method: i % 2 ? "GET" : "POST",
        url: `${i % 2 ? "/" : "/unexpected"}?private-query`,
        headers: { authorization: TOKEN, "user-agent": "private-agent" },
      },
      { once() {} },
    );
  diagnostics.result({ status: 1, stdout: "private-output", stderr: "private-error" });
  const error = new assert.AssertionError({ actual: 1, expected: 2, message: "safe" });
  diagnostics.attach(error, 12);
  const evidence = JSON.parse(error.message.split("Fixture diagnostics: ")[1]);
  assert.equal(evidence.totalArrivals, 12);
  assert.equal(evidence.requestCount, 12);
  assert.equal(evidence.arrivals.length, 8);
  assert.equal(evidence.totalCliResults, 1);
  assert.ok(evidence.arrivals.some((event) => event.path === "/"));
  assert.ok(evidence.arrivals.some((event) => event.path === "[redacted]"));
  for (const value of [TOKEN, "private-query", "private-agent", "private-output", "private-error"])
    assert.ok(!error.message.includes(value));
});
test("forecast fixture: self-contained real spec reporter shows evidence without private fixture data", () => {
  const dir = mkdtempSync(join(tmpdir(), "savia-forecast-diagnostics-"));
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
    for (const value of ["private-query", "private-token", "private-agent", "private-output", "private-error"])
      assert.ok(!output.includes(value));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
