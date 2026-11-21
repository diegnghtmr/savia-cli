import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

// Stage B absence fails each explicit guard, without preventing test discovery.
const schema = await import("../../dist/commands/export-schema.mjs").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND") return {};
  throw error;
});
const TOKEN = `svt_${"a".repeat(43)}`;
const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const ROUTE = "/v1/export-jobs";
const RESOURCE_PATH = `${ROUTE}/${ID}`;
const INPUT = { format: "csv" };
const JOB = { id: ID, status: "queued", format: "xlsx", createdAt: "2024-02-29T23:45:01.123456+05:30" };
const AUTH_ERROR = "Error: not logged in or token expired — run 'savia auth login'.\n";
const RECOVERY = `Export job ${ID} was accepted; the server continues independently. No automatic retry.\n`;
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;
const FORMATS = ["csv", "json_backup", "xlsx"];
const RESOURCES = ["all", "transactions", "accounts", "budgets", "debts", "report"];
function validator(name) {
  assert.equal(typeof schema[name], "function", `missing ${name} export`);
  return schema[name];
}
// Count EVERY arrival, including root probes and unexpected methods/paths.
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
  const dir = mkdtempSync(join(tmpdir(), "savia-report-export-"));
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
    // Deliberately read-only scopes: the server, not a local scope gate, authorizes creation.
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
      PATH: watchOpen && process.platform !== "win32" ? `${bin}:${process.env.PATH}` : process.env.PATH,
      SAVIA_OPEN_LOG: watchOpen ? join(dir, "opened.log") : undefined,
    };
    const argsFor = (args) => ["report", "export", "--input", path, ...args];
    const run = (args = [], overrides = {}) =>
      runCliAsync(argsFor(args), { ...env, ...overrides }).then(diagnostics.result);
    const invoke = (args) => runCliAsync(["report", "export", ...args], env).then(diagnostics.result);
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
  assert.ok(!result.stderr.includes("invalid invocation"), "reach export-local validation");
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
  ["format only", INPUT],
  ["independent resourceId", { ...INPUT, resourceId: ID }],
  ["uppercase UUID", { ...INPUT, resourceId: ID.toUpperCase() }],
  ["null optional values", { ...INPUT, resourceId: null, from: null, to: null }],
  ["independent from", { ...INPUT, from: "2000-02-29" }],
  ["independent to", { ...INPUT, to: "2024-02-29" }],
  ["reversed valid dates", { ...INPUT, from: "2026-12-31", to: "2000-02-29" }],
  ...FORMATS.map((format) => [`format ${format}`, { format }]),
  ...RESOURCES.flatMap((resource) =>
    FORMATS.map((format) => [`independent ${resource}/${format}`, { resource, format }]),
  ),
];
const invalidInputs = [
  ["null", null],
  ["array", []],
  ["scalar", "private-input"],
  ["empty", {}],
  ["missing format", { resource: "all" }],
  ...[null, "json", "pdf", "CSV", "zip", false, 1, {}, []].map((format, i) => [`format ${i}`, { format }]),
  ...[null, "funds", "reports", "All", "", false, 1, {}, []].map((resource, i) => [
    `resource ${i}`,
    { ...INPUT, resource },
  ]),
  ...["bad", ID.slice(1), ID + "0", ` ${ID}`, false, 1, {}, []].map((resourceId, i) => [
    `resourceId ${i}`,
    { ...INPUT, resourceId },
  ]),
  ...["definitionId", "preset", "filters", "downloadUrl", "outputFile", "status"].map((key) => [
    `extra ${key}`,
    { ...INPUT, [key]: null },
  ]),
];
const invalidDates = [
  "2024-01-01T00:00:00Z",
  "1900-02-29",
  "2023-02-29",
  "2024-04-31",
  "2024-00-01",
  "2024-13-01",
  "2024-01-00",
  "2024-01-32",
  "2024-1-01",
  false,
  1,
  {},
  [],
];
for (const key of ["from", "to"])
  for (const [i, date] of invalidDates.entries()) invalidInputs.push([`${key} ${i}`, { ...INPUT, [key]: date }]);
for (const key of ["resourceId", "from", "to"])
  for (const [i, suffix] of ["\n", "\r", "\u2028", "\u2029"].entries())
    invalidInputs.push([
      `${key} suffix ${i}`,
      { ...INPUT, [key]: (key === "resourceId" ? ID : "2024-02-29") + suffix },
    ]);
for (const [label, value] of validInputs)
  test(`export request guard: accepts ${label}`, () =>
    assert.equal(validator("isCreateExportJobRequest")(value), true));
for (const [label, value] of invalidInputs)
  test(`export request guard: rejects ${label}`, () =>
    assert.equal(validator("isCreateExportJobRequest")(value), false));
for (const key of ["resource", "resourceId", "from", "to"])
  test(`export request guard: explicit undefined ${key} is not omission`, () =>
    assert.equal(validator("isCreateExportJobRequest")({ ...INPUT, [key]: undefined }), false));
const richJob = {
  ...JOB,
  downloadUrl: "https://download.invalid/private?signature=opaque",
  expiresAt: "2000-02-29T00:00:00.000001-05:30",
};
const validJobs = [
  ["required only", JOB],
  ["rich metadata", richJob],
  ["null metadata", { ...JOB, downloadUrl: null, expiresAt: null }],
  ["uppercase UUID", { ...JOB, id: ID.toUpperCase() }],
  ["lowercase RFC3339", { ...JOB, createdAt: "2024-02-29t00:00:00z" }],
  ["century UTC leap day", { ...JOB, createdAt: "2000-02-29T00:00:00Z" }],
  ["large valid offset", { ...JOB, createdAt: "2024-02-29T00:00:00+23:59" }],
  ...["queued", "processing", "completed", "failed"].map((status) => [`status ${status}`, { ...JOB, status }]),
  ...FORMATS.map((format) => [`format ${format}`, { ...JOB, format }]),
  ...[
    "urn:example:export",
    "mailto:export@example.invalid",
    "file:///tmp/never-save-export",
    "javascript:alert(1)",
    "https://user:pass@example.invalid/a",
  ].map((downloadUrl, i) => [`structural URI ${i}`, { ...JOB, downloadUrl }]),
];
const invalidJobs = [
  ["null", null],
  ["array", []],
  ["scalar", false],
  ["generic job", { id: ID, status: "succeeded", createdAt: JOB.createdAt }],
];
for (const key of Object.keys(JOB)) {
  const missing = { ...JOB };
  delete missing[key];
  invalidJobs.push([`missing ${key}`, missing], [`null ${key}`, { ...JOB, [key]: null }]);
}
for (const key of ["definitionId", "preset", "snapshotId", "resource", "resourceId", "rows", "progress", "error"])
  invalidJobs.push([`extra ${key}`, { ...JOB, [key]: null }]);
const badDateTimes = [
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
  [],
];
for (const [key, values] of [
  ["id", [false, 1, {}, "bad", ID.slice(1), ID + "0"]],
  ["status", ["succeeded", "cancelled", "deadletter", "unknown", "COMPLETED", {}, 1]],
  ["format", ["json", "pdf", "CSV", "zip", {}, 1]],
  [
    "downloadUrl",
    ["", "relative/path", "/path", "https://", "https://bad host/a", "https://example.invalid/%zz", false, 1, {}],
  ],
  ["createdAt", badDateTimes],
  ["expiresAt", badDateTimes],
])
  for (const [i, value] of values.entries()) invalidJobs.push([`${key} ${i}`, { ...JOB, [key]: value }]);
for (const key of ["id", "createdAt", "expiresAt", "downloadUrl"])
  for (const [i, suffix] of ["\n", "\r", "\u2028", "\u2029"].entries())
    invalidJobs.push([
      `${key} suffix ${i}`,
      {
        ...JOB,
        [key]: (key === "id" ? ID : key === "downloadUrl" ? "https://example.invalid/a" : JOB.createdAt) + suffix,
      },
    ]);
for (const [label, value] of validJobs)
  test(`export response guard: accepts ${label}`, () => assert.equal(validator("isExportJob")(value), true));
for (const [label, value] of invalidJobs)
  test(`export response guard: rejects ${label}`, () => assert.equal(validator("isExportJob")(value), false));
for (const key of ["downloadUrl", "expiresAt"])
  test(`export response guard: explicit undefined ${key} is not omission`, () =>
    assert.equal(validator("isExportJob")({ ...JOB, [key]: undefined }), false));
test("export response guard: named error variant", () => {
  assert.equal(typeof schema.ExportJobResponseError, "function", "missing ExportJobResponseError export");
  assert.ok(new schema.ExportJobResponseError("unexpected export job") instanceof Error);
});
test("export response guard: exact safe summary column export", () => {
  assert.ok(Array.isArray(schema.exportJobColumns), "missing exportJobColumns export");
  assert.deepEqual(
    schema.exportJobColumns.map((column) => column.header),
    ["ID", "STATUS", "FORMAT", "CREATED AT"],
  );
  assert.deepEqual(
    schema.exportJobColumns.map((column) => column.value(richJob)),
    [ID, "queued", "xlsx", JOB.createdAt],
  );
});

test("export: exact keyed POST, raw payload, preview before response and immutable local state", () =>
  fixture(async ({ recorded, requests, dir }) => {
    const paths = ["config.json", "credentials.json"].map((name) => join(dir, name));
    const before = paths.map((path) => readFileSync(path));
    const result = await recorded(["--yes", "--workspace", KEY, "--idempotency-key", KEY, "--output", "json"]);
    sent(result, requests);
    assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(requests[0].headers["x-workspace-id"], KEY);
    assert.equal(requests[0].headers["idempotency-key"], KEY);
    assert.equal(requests[0].headers["content-type"], "application/json");
    assert.equal(requests[0].body, JSON.stringify(INPUT));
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
  test(`export: quiet ${output} retains preview and one generated UUID key`, () =>
    fixture(async ({ recorded, requests }) => {
      const result = await recorded(["--yes", "--quiet", "--output", output]);
      sent(result, requests);
      assert.equal(result.stdout, `${ID}\n`);
      const key = requests[0].headers["idempotency-key"];
      assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.equal(result.stderr, expectedPreview(key));
      assert.equal(requests[0].preview, result.stderr);
    }));
test("export: nonTTY consent failure counts zero ALL arrivals", () =>
  fixture(async ({ run, requests }) => {
    const result = await run(["--quiet"]);
    rejected(result, requests, /noninteractive writes require --yes/);
    assert.match(result.stderr, /^POST \/v1\/export-jobs\n/);
  }));
for (const args of [[], ["--yes"], ["--input"], ["--input", ""]])
  test(`export: required input ${JSON.stringify(args)}`, () =>
    fixture(async ({ invoke, requests }) => rejected(await invoke(args), requests, /input|value|file/i)));
for (const args of [
  [ID],
  ["--if-match", "etag"],
  ["--download"],
  ["--output-file", "file"],
  ["--format", "csv"],
  ["--resource", "all"],
  ["--from", "2024-01-01"],
  ["--poll-interval", "1"],
  ["--wait-timeout", "1"],
  ["--wait=true"],
  ["--output", "xml"],
])
  test(`export: rejects invented invocation ${JSON.stringify(args)}`, () =>
    fixture(async ({ run, requests }) =>
      rejected(await run(["--yes", ...args]), requests, /flag|argument|positional|output/i),
    ));
for (const flag of ["--workspace", "--idempotency-key"])
  for (const value of ["bad", ID + "\n", ID + "\r", ID + "\u2028", ID + "\u2029"])
    test(`export: whole UUID ${flag} ${JSON.stringify(value)}`, () =>
      fixture(async ({ run, requests }) => rejected(await run(["--yes", flag, value]), requests, /UUID/)));
for (const flag of ["--workspace", "--idempotency-key", "--output"])
  test(`export: missing ${flag} value`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes", flag]), requests, /value|requires|must/i)));
for (const [label, config, exit] of [
  ["missing workspace", {}, 1],
  ["invalid persisted workspace", { workspace_id: "bad" }, 1],
  ["invalid persisted output", { workspace_id: WORKSPACE, output: "xml" }, 1],
])
  test(`export: ${label} zero arrivals`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /workspace|config|output/i, exit), {
      config,
    }));
for (const name of ["config.json", "credentials.json"])
  test(`export: corrupt ${name} redacted before network`, () =>
    fixture(async ({ run, requests, dir }) => {
      writeFileSync(join(dir, name), '{"private-local-data":', { mode: 0o600 });
      const result = await run(["--yes"]);
      rejected(result, requests, /config|credential/i, 1);
      assert.ok(!result.stderr.includes("private-local-data"));
    }));
for (const credential of ["absent", "expired"])
  test(`export: ${credential} auth preflight`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /auth login|expired/, 3), {
      credential,
    }));
for (const credential of ["absent", "expired"])
  test(`export: ${credential} auth precedes malformed input`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /auth login|expired/, 3), {
      credential,
      raw: '{"private-input":',
    }));
for (const [label, input] of invalidInputs)
  test(`export: invalid file payload ${label} zero arrivals`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes"]), requests, /input|CreateExportJobRequest/), {
      input,
    }));
for (const [label, raw] of [
  ["malformed JSON", '{"private-input":'],
  ["fatal UTF8", Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])],
])
  test(`export: ${label} is redacted`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        rejected(result, requests, /input|JSON|UTF/i);
        assert.ok(!result.stderr.includes("private-input"));
      },
      { raw },
    ));
for (const [label, input] of validInputs)
  test(`export: sends ${label} unchanged without inferred resource/date dependencies`, () =>
    fixture(
      async ({ run, requests }) => {
        sent(await run(["--yes", "--quiet"]), requests);
        assert.deepEqual(JSON.parse(requests[0].body), input);
      },
      { input },
    ));
for (const bytes of [65536, 65537])
  test(`export: actual UTF8 file boundary ${bytes} bytes`, () => {
    const base = JSON.stringify(INPUT);
    const raw = Buffer.from(base + " ".repeat(bytes - Buffer.byteLength(base)));
    assert.equal(raw.length, bytes);
    return fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--quiet"]);
        if (bytes === 65536) {
          sent(result, requests);
          assert.equal(requests[0].body, base);
        } else rejected(result, requests, /65536|64|large|size/i);
      },
      { raw },
    );
  });
test("export: FIFO rejects without blocking", { skip: process.platform === "win32" }, () =>
  fixture(async ({ run, requests, dir }) => {
    const fifo = join(dir, "fifo");
    execFileSync("mkfifo", [fifo]);
    rejected(await run(["--yes", "--input", fifo]), requests, /input|regular|file/i);
  }),
);
test("export: missing and directory input reject before network", () =>
  fixture(async ({ run, requests, dir }) => {
    rejected(await run(["--yes", "--input", join(dir, "missing.json")]), requests, /input|read|file/i);
    rejected(await run(["--yes", "--input", dir]), requests, /input|regular|file/i);
  }));
for (const [label, response] of validJobs)
  test(`export: raw response ${label} preserves values/nulls/omissions without retrieval`, () =>
    fixture(
      async ({ run, requests, dir }) => {
        const before = readdirSync(dir).sort();
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests, response.status === "failed" ? 1 : 0);
        assert.equal(result.stdout, `${JSON.stringify(response, null, 2)}\n`);
        assert.deepEqual(readdirSync(dir).sort(), before);
      },
      { response, watchOpen: true },
    ));
for (const output of ["table", "csv", "json"])
  test(`export: ${output} metadata summary versus raw JSON`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", output]);
        sent(result, requests);
        if (output === "json") assert.equal(result.stdout, `${JSON.stringify(richJob, null, 2)}\n`);
        else {
          assert.ok(!result.stdout.includes("private"));
          assert.ok(!result.stdout.includes("signature"));
          assert.ok(result.stdout.includes(ID));
          assert.ok(result.stdout.includes(JOB.createdAt));
          if (output === "csv")
            assert.equal(result.stdout, `ID,STATUS,FORMAT,CREATED AT\n${ID},queued,xlsx,${JOB.createdAt}\n`);
          else assert.match(result.stdout, /^ID\s+STATUS\s+FORMAT\s+CREATED AT\n/);
        }
      },
      { response: richJob },
    ));
test("export: configured output and explicit override", () =>
  fixture(
    async ({ run, requests }) => {
      assert.match((await run(["--yes"])).stdout, /^ID,STATUS,FORMAT,CREATED AT\n/);
      assert.deepEqual(JSON.parse((await run(["--yes", "--output", "json"])).stdout), JOB);
      assert.equal(requests.length, 2);
    },
    { config: { workspace_id: WORKSPACE, output: "csv" } },
  ));
for (const [label, response] of invalidJobs)
  test(`export: malformed accepted resource ${label} no retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected export job|export.*response/i);
      },
      { response },
    ));
for (const status of [200, 201, 202])
  test(`export: inherited JSON success ${status}`, () =>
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
  test(`export: malformed successful transport ${status}/${contentType}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
      },
      { status, responseRaw, contentType },
    ));
for (const status of ["queued", "processing", "completed", "failed"])
  test(`export: immediate ${status} no GET; failed still emits resource`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests, status === "failed" ? 1 : 0);
        assert.deepEqual(JSON.parse(result.stdout), { ...JOB, status });
        if (status === "failed") assert.match(result.stderr, /export job failed/i);
      },
      { response: { ...JOB, status } },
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
  test(`export: POST HTTP ${status} maps ${exit} without replay or scope grants`, () =>
    fixture(
      async ({ recorded, requests, dir }) => {
        const before = readFileSync(join(dir, "credentials.json"));
        const result = await recorded(["--yes"]);
        sent(result, requests, exit);
        assert.equal(result.stdout, "");
        assert.ok(!result.stderr.includes(TOKEN));
        assert.deepEqual(readFileSync(join(dir, "credentials.json")), before);
        if (status === 403) assert.match(result.stderr, /reports:write/);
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
          requiredScope: "reports:write",
        },
      },
    ));
for (const failure of ["timeout", "socket drop"])
  test(`export: creation ${failure} one POST without retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "100" });
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /timeout|timed out|could not reach/i);
      },
      {
        reply: (req, _res) => {
          if (failure === "socket drop") req.socket.destroy();
        },
      },
    ));
function respond(res, value, status = 200) {
  res.writeHead(status, { "content-type": status >= 400 ? "application/problem+json" : "application/json" });
  res.end(JSON.stringify(value));
}
for (const status of ["completed", "failed"])
  test(`export: wait initial ${status} needs no GET or downloadUrl`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--wait", "--output", "json"]);
        sent(result, requests, status === "failed" ? 1 : 0);
        assert.deepEqual(JSON.parse(result.stdout), { ...JOB, status });
      },
      { response: { ...JOB, status } },
    ));
for (const terminal of ["completed", "failed"])
  test(`export: wait processing to ${terminal} uses returned export ID sequentially`, () => {
    const arrivals = [];
    return fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--wait", "--output", "json"]);
        sent(result, requests, terminal === "failed" ? 1 : 0, 2);
        assert.deepEqual(JSON.parse(result.stdout), { ...richJob, status: terminal });
        assert.ok(arrivals[1] - arrivals[0] >= 900, "first GET follows the one-second wait");
        assert.ok(arrivals[2] - arrivals[1] >= 900, "sequential GETs preserve the polling period");
        if (terminal === "failed") assert.match(result.stderr, /export job failed/i);
      },
      {
        input: { format: "csv", resourceId: WORKSPACE },
        reply: (_req, res, count) => {
          arrivals.push(performance.now());
          respond(
            res,
            count === 1 ? JOB : { ...richJob, status: count === 2 ? "processing" : terminal },
            count === 1 ? 202 : 200,
          );
        },
      },
    );
  });
for (const [status, exit] of HTTP_EXITS)
  test(`export: GET HTTP ${status} fail-fast mapped ${exit}, last metadata and accepted recovery`, () =>
    fixture(
      async ({ recorded, requests }) => {
        const result = await recorded(["--yes", "--wait", "--output", "json"]);
        sent(result, requests, exit, 1);
        assert.deepEqual(JSON.parse(result.stdout), JOB);
        assert.ok(result.stderr.includes(RECOVERY));
        assert.ok(!result.stderr.includes(TOKEN));
        assert.ok(!result.stderr.includes("no write sent"));
        if (status === 403) assert.match(result.stderr, /reports:read/);
        if (status === 401) {
          const preview = requests[0].preview;
          assert.equal(preview, expectedPreview(requests[0].headers["idempotency-key"]));
          assert.equal(result.stderr, preview + RECOVERY + AUTH_ERROR);
          assert.ok(!result.stderr.includes("private-api-detail"));
        }
      },
      {
        reply: (_req, res, count) =>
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
                  requiredScope: "reports:read",
                },
            count === 1 ? 202 : status,
          ),
      },
    ));
test("export: malformed GET retains last validated processing metadata", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--wait", "--output", "json"]);
      sent(result, requests, 1, 2);
      assert.deepEqual(JSON.parse(result.stdout), { ...JOB, status: "processing" });
      assert.ok(result.stderr.includes(RECOVERY));
    },
    {
      reply: (_req, res, count) =>
        respond(
          res,
          count === 1 ? JOB : count === 2 ? { ...JOB, status: "processing" } : { ...JOB, progress: 50 },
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
  test(`export: malformed GET transport ${status} retains accepted resource`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--wait", "--quiet"]);
        sent(result, requests, 1, 1);
        assert.equal(result.stdout, `${ID}\n`);
        assert.ok(result.stderr.includes(RECOVERY));
      },
      {
        reply: (_req, res, count) => {
          if (count === 1) respond(res, JOB, 202);
          else {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(responseRaw);
          }
        },
      },
    ));
for (const failure of ["timeout", "socket drop"])
  test(`export: waiting ${failure} fail-fast without POST/GET replay`, () =>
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
    `export: local SIGINT on GET ${interruptOnGet} emits last valid resource and accepted ID`,
    { skip: process.platform === "win32" },
    () =>
      fixture(
        async ({ recorded, requests }) => {
          const result = await recorded(["--yes", "--wait", "--output", "json"]);
          sent(result, requests, 130, interruptOnGet);
          assert.deepEqual(JSON.parse(result.stdout), {
            ...JOB,
            status: interruptOnGet === 1 ? "queued" : "processing",
          });
          assert.ok(result.stderr.includes(RECOVERY));
          assert.match(result.stderr, /Cancelled:.*local/i);
          assert.ok(!result.stderr.includes("no write sent"));
          assert.ok(!/server.*(?:was|is) cancel|job cancelled/i.test(result.stderr));
          assert.ok(!result.stderr.includes(TOKEN));
        },
        {
          interruptOnGet,
          reply: (_req, res, count) =>
            respond(res, count === 1 ? JOB : { ...JOB, status: "processing" }, count === 1 ? 202 : 200),
        },
      ),
  );

test("export fixture: preserves original AssertionError identity and cached stack", () => {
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
test("export fixture: root/probe arrivals uncapped, samples bounded and private data excluded", () => {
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
test("export fixture: real spec reporter exposes safe evidence but no private fixture data", () => {
  const dir = mkdtempSync(join(tmpdir(), "savia-export-diagnostics-"));
  try {
    const path = join(dir, "diagnostics.test.mjs");
    // Inject every helper free constant into the generated child; assert reporter content, not only exit.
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
