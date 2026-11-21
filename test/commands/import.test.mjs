import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { exitCodeForError } from "../../dist/http/format-error.mjs";
import { renderCsv, renderTable } from "../../dist/output/render.mjs";

const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const TOKEN = `svt_${"a".repeat(43)}`;
const ROUTE = "/v1/import-jobs";
const DATE = "2024-02-29T23:59:59.123456789+05:45";
const JOB = { id: ID, status: "uploaded", fileName: "server-name.bin", createdAt: DATE };
const STATUSES = [
  "uploaded",
  "analyzing",
  "awaiting_mapping",
  "awaiting_confirmation",
  "processing",
  "completed",
  "failed",
  "rolled_back",
];
const FORMATS = ["csv", "xlsx", "qif", "ofx", "qfx"];
const COUNTS = ["totalRows", "validRows", "duplicateRows", "errorRows"];
const OPTIONAL = ["accountId", "detectedFormat", ...COUNTS];
const CONTENT = Buffer.from([0, 255, 254, 13, 10, 128, 123, 34, 0]);
const AUTH_ERROR = "Error: not logged in or token expired — run 'savia auth login'.\n";
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;
async function moduleSeam(path, exports) {
  const url = new URL(path, import.meta.url);
  let module;
  try {
    module = await import(url);
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND" || error.url !== url.href) throw error;
    assert.fail(`missing ${basename(url.pathname)} module (seam absence, not runtime proof)`);
  }
  for (const name of exports) assert.equal(typeof module[name], "function", `missing ${name} export`);
  return module;
}
async function schema() {
  return moduleSeam("../../dist/commands/import-schema.mjs", ["isImportJob", "ImportJobResponseError"]);
}
const invalidJobs = [
  ...[undefined, null, [], "private-response", false, 1].map((value, i) => [`root ${i}`, value]),
  ...Object.keys(JOB).map((key) => {
    const value = { ...JOB };
    delete value[key];
    return [`missing ${key}`, value];
  }),
  ...Object.keys(JOB).map((key) => [`required undefined ${key}`, { ...JOB, [key]: undefined }]),
  ...["id", "accountId"].flatMap((key) =>
    [false, 1, {}, [], "", "bad", ` ${ID}`, `${ID}/jobs`, ...["\n", "\r", "\u2028", "\u2029"].map((c) => ID + c)].map(
      (v, i) => [`UUID ${key} ${i}`, { ...JOB, [key]: v }],
    ),
  ),
  ["required UUID null", { ...JOB, id: null }],
  ...[null, false, 1, {}, [], "", "queued", "cancelled", "dead_letter", "Uploaded", "uploaded\n"].map((status, i) => [
    `status ${i}`,
    { ...JOB, status },
  ]),
  ...[null, false, 1, {}, []].map((fileName, i) => [`fileName type ${i}`, { ...JOB, fileName }]),
  ...OPTIONAL.map((key) => [`optional present undefined ${key}`, { ...JOB, [key]: undefined }]),
  ...[false, 1, {}, [], "", "CSV", "pdf", "csv\n"].map((detectedFormat, i) => [
    `format ${i}`,
    { ...JOB, detectedFormat },
  ]),
  ...COUNTS.flatMap((key) =>
    [false, true, "1", {}, [], 0.5, -1.25, NaN, Infinity, -Infinity].map((v, i) => [
      `count ${key} ${i}`,
      { ...JOB, [key]: v },
    ]),
  ),
  ...[
    null,
    false,
    1,
    {},
    [],
    "",
    "2024-02-29",
    "2024-02-29T12:00:00",
    "2023-02-29T12:00:00Z",
    "1900-02-29T12:00:00Z",
    "2024-04-31T12:00:00Z",
    "2024-00-01T00:00:00Z",
    "2024-13-01T00:00:00Z",
    "2024-01-00T00:00:00Z",
    "2024-01-32T00:00:00Z",
    "2024-01-01T24:00:00Z",
    "2024-01-01T00:60:00Z",
    "2024-01-01T00:00:61Z",
    "2024-01-01T00:00:00+24:00",
    "2024-01-01T00:00:00+00:60",
    "2024-01-01 00:00:00Z",
    "2024-01-01T00:00:00.Z",
    ` ${DATE}`,
    ...["\n", "\r", "\u2028", "\u2029"].map((c) => DATE + c),
  ].map((createdAt, i) => [`datetime ${i}`, { ...JOB, createdAt }]),
  ...["workspaceId", "jobId", "formatHint", "error", "progressPercent", "links", "unknown"].map((key) => [
    `closed property ${key}`,
    { ...JOB, [key]: null },
  ]),
];
const validJobs = [
  ["required only", JOB],
  ...STATUSES.map((status) => [`status ${status}`, { ...JOB, status }]),
  ...["", "\n\r\u001b[31m\u202e", '="name",value', "../server/path", "😀"].map((fileName, i) => [
    `every string fileName ${i}`,
    { ...JOB, fileName },
  ]),
  ...OPTIONAL.map((key) => [`nullable ${key}`, { ...JOB, [key]: null }]),
  ["uppercase UUIDs", { ...JOB, id: ID.toUpperCase(), accountId: WORKSPACE.toUpperCase() }],
  ...FORMATS.map((detectedFormat) => [`format ${detectedFormat}`, { ...JOB, detectedFormat }]),
  ...COUNTS.flatMap((key) =>
    [0, -1, Number.MAX_SAFE_INTEGER + 1, 1e100].map((v, i) => [
      `integer unconstrained ${key} ${i}`,
      { ...JOB, [key]: v },
    ]),
  ),
  [
    "unrelated counts/account and no inferred lifecycle",
    { ...JOB, status: "completed", accountId: KEY, totalRows: -3, validRows: 400, duplicateRows: 200, errorRows: 100 },
  ],
  ...[
    "2000-02-29T00:00:00Z",
    "1900-02-28T00:00:00Z",
    "0000-01-01T00:00:00Z",
    "2024-02-29t23:59:59z",
    "2024-01-01T00:00:00.1-00:00",
    "2024-01-01T00:00:00+23:59",
    DATE,
  ].map((createdAt, i) => [`raw RFC3339 calendar/offset/fraction ${i}`, { ...JOB, createdAt }]),
];
for (const [label, value] of invalidJobs)
  test(`ImportJob guard rejects ${label}`, async () => assert.equal((await schema()).isImportJob(value), false));
for (const [label, value] of validJobs)
  test(`ImportJob guard accepts ${label} without mutation`, async () => {
    const before = structuredClone(value);
    assert.equal((await schema()).isImportJob(value), true);
    assert.deepEqual(value, before);
  });
test("ImportJob guard rejects inherited required properties", async () => {
  assert.equal((await schema()).isImportJob(Object.create(JOB)), false);
});
test("ImportJob response error is a fixed local error and exit1", async () => {
  const { ImportJobResponseError } = await schema();
  const error = new ImportJobResponseError("the Savia API returned an unexpected import job response.");
  assert.ok(error instanceof Error);
  assert.equal(exitCodeForError(error), 1);
});
test("import command exports runImport(args:string[]):Promise<CommandResult>", async () => {
  await moduleSeam("../../dist/commands/import.mjs", ["runImport"]);
});
function escapeControls(text) {
  return Array.from(text, (c) => {
    const n = c.charCodeAt(0);
    return n <= 31 ||
      (n >= 127 && n <= 159) ||
      (n >= 0x2028 && n <= 0x202e) ||
      (n >= 0x2066 && n <= 0x2069) ||
      [0x061c, 0x200e, 0x200f].includes(n)
      ? `\\u${n.toString(16).padStart(4, "0")}`
      : c;
  }).join("");
}
test("ImportJob columns are ID STATUS FILE CREATED AT, FILE escaped and dates raw", async () => {
  const { importJobColumns } = await schema();
  assert.ok(Array.isArray(importJobColumns), "missing importJobColumns export");
  assert.deepEqual(
    importJobColumns.map((c) => c.header),
    ["ID", "STATUS", "FILE", "CREATED AT"],
  );
  const job = { ...JOB, fileName: '=file,"quoted"\n\r\u001b[31m\u202e\u0085' };
  assert.deepEqual(
    importJobColumns.map((c) => c.value(job)),
    [ID, JOB.status, escapeControls(job.fileName), DATE],
  );
  const expectedColumns = ["ID", "STATUS", "FILE", "CREATED AT"].map((header, i) => ({
    header,
    value: () => [ID, JOB.status, escapeControls(job.fileName), DATE][i],
  }));
  assert.equal(renderTable([job], importJobColumns), renderTable([job], expectedColumns));
  assert.equal(renderCsv([job], importJobColumns), renderCsv([job], expectedColumns));
});
// Preserve AssertionError identity and evidence fields. Only this evidence appendix is sanitized;
// private payload comparisons use assert.ok so the original assertion never contains raw bytes.
function diagnostics() {
  let totalArrivals = 0,
    totalResults = 0;
  const arrivals = [],
    results = [];
  return {
    arrival(req, res) {
      totalArrivals++;
      const route = (req.url ?? "").split("?")[0];
      const event = {
        method: /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(req.method ?? "") ? req.method : "[redacted]",
        route: ["/", ROUTE, `${ROUTE}/${ID}`, "/redirect-target"].includes(route) ? route : "[redacted]",
        headers: Object.fromEntries(
          ["authorization", "x-workspace-id", "idempotency-key", "if-match", "content-type"].map((name) => [
            name,
            req.headers[name] !== undefined,
          ]),
        ),
        bodyBytes: 0,
        status: null,
        elapsedMs: null,
      };
      if (arrivals.length < 8) arrivals.push(event);
      const started = performance.now();
      res.once("finish", () => {
        event.status = res.statusCode;
        event.elapsedMs = Math.round(performance.now() - started);
      });
      return event;
    },
    result(result) {
      totalResults++;
      if (results.length < 8)
        results.push({
          exit: result.status,
          stdoutBytes: Buffer.byteLength(result.stdout),
          stderrBytes: Buffer.byteLength(result.stderr),
        });
      return result;
    },
    attach(error, requestCount) {
      if (!(error instanceof assert.AssertionError)) return;
      const stack = error.stack;
      const text = `\nFixture diagnostics: ${JSON.stringify({ totalArrivals, requestCount, arrivals, totalResults, results })}`;
      error.message += text;
      error.stack = stack + text;
    },
  };
}
async function fixture(fn, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "savia-import-"));
  const requests = [],
    evidence = diagnostics();
  const uploadPath = join(dir, options.fileName ?? "private-local-file.opaque");
  const stderrPath = join(dir, "preview.log");
  const uploadBytes = options.bytes ?? CONTENT;
  let serverFailure;
  const api = await startFakeApi(async (req, res) => {
    const event = evidence.arrival(req, res);
    const request = {
      method: req.method,
      path: req.url,
      headers: req.headers,
      bytes: Buffer.alloc(0),
      preview: readFileSync(stderrPath, "utf8"),
    };
    requests.push(request); // Never filter root probes, unknown paths, GETs or late arrivals.
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      request.bytes = Buffer.concat(chunks);
      event.bodyBytes = request.bytes.length;
      if (options.reply) return options.reply(req, res, requests.length, api.baseUrl);
      res.writeHead(options.status ?? 202, {
        "content-type": options.contentType ?? "application/json",
        "retry-after": "0",
      });
      res.end(options.raw ?? JSON.stringify(Object.hasOwn(options, "response") ? options.response : JOB));
    } catch (error) {
      serverFailure = error;
      res.destroy();
    }
  });
  try {
    writeFileSync(uploadPath, uploadBytes, { mode: 0o600 });
    writeFileSync(stderrPath, "", { mode: 0o600 });
    writeFileSync(join(dir, "config.json"), JSON.stringify(options.config ?? { workspace_id: WORKSPACE }), {
      mode: 0o600,
    });
    if (options.credential !== "absent")
      writeFileSync(
        join(dir, "credentials.json"),
        JSON.stringify({
          [api.baseUrl]: {
            token: TOKEN,
            expiresAt: options.credential === "expired" ? "2000-01-01T00:00:00Z" : "2999-01-01T00:00:00Z",
            scopes: [],
          },
        }),
        { mode: 0o600 },
      ); // Empty synthetic scopes are not backend access proof or a local grant gate.
    const env = {
      ...process.env,
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: api.baseUrl,
      SAVIA_CREDENTIAL_STORE: "file",
      SAVIA_TOKEN: undefined,
      SAVIA_API_TIMEOUT_MS: undefined,
      SAVIA_SENTINEL_LOG: undefined,
      NODE_OPTIONS: SENTINEL,
      NODE_DISABLE_COMPILE_CACHE: "1",
    };
    async function invoke(args, { consent, mutate, overrides = {} } = {}) {
      const preserved = ["config.json", "credentials.json"]
        .filter((name) => !(name === "credentials.json" && options.credential === "absent"))
        .map((name) => ({ name, bytes: readFileSync(join(dir, name)), mode: lstatSync(join(dir, name)).mode }));
      const fd = openSync(stderrPath, "w", 0o600);
      try {
        const cli = new URL("../../dist/cli.mjs", import.meta.url);
        const argv = ["import", ...args];
        const childArgs =
          consent === undefined
            ? [cli.pathname, ...argv]
            : [
                "--input-type=module",
                "--eval",
                `process.stdin.isTTY=true; process.argv=[process.execPath,${JSON.stringify(cli.pathname)},...${JSON.stringify(argv)}]; await import(${JSON.stringify(cli.href)});`,
              ];
        const childEnv = Object.fromEntries(
          Object.entries({ ...env, ...overrides }).filter(([, value]) => value !== undefined),
        );
        const result = await new Promise((resolve, reject) => {
          const child = spawn(process.execPath, childArgs, {
            env: childEnv,
            stdio: [consent === undefined ? "ignore" : "pipe", "pipe", fd],
          });
          let stdout = "",
            failure,
            poll,
            killTimer,
            answered = false,
            ended = false;
          const started = performance.now();
          const fail = (error) => {
            if (failure !== undefined) return;
            failure = error;
            clearInterval(poll);
            clearTimeout(deadline);
            if (child.pid !== undefined) {
              child.kill("SIGTERM");
              killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
            }
          };
          child.stdout.on("data", (chunk) => {
            stdout += chunk;
            if (consent === "accept" && answered && stdout.length > 0 && !ended) {
              ended = true;
              child.stdin.end();
            }
          });
          child.stdin?.on("error", fail);
          const deadline = setTimeout(
            () =>
              fail(
                new assert.AssertionError({
                  message: `Owned import child deadline exceeded: phase=${answered ? "after input" : "before input"}, elapsedMs=${Math.round(performance.now() - started)}.`,
                  actual: "deadline",
                  expected: "close within 10000ms",
                  operator: "strictEqual",
                }),
              ),
            10000,
          );
          if (consent !== undefined)
            poll = setInterval(() => {
              try {
                if (answered || !readFileSync(stderrPath, "utf8").includes("Type yes or no: ")) return;
                assert.equal(requests.length, 0, "zero ALL arrivals before consent input");
                assert.equal(stdout, "");
                checkPreview(readFileSync(stderrPath, "utf8"), {
                  apiUrl: api.baseUrl,
                  path: uploadPath,
                  bytes: uploadBytes.length,
                });
                answered = true;
                if (mutate) mutate(); // Deterministic AFTER-preview pathname mutation, not a mid-read race claim.
                if (consent === "interrupt") child.kill("SIGINT");
                else if (consent === "eof") child.stdin.end();
                else if (consent === "refuse") child.stdin.end("no\n");
                else child.stdin.write("yes\n"); // Keep finite acceptance pipe open until nonempty result output.
              } catch (error) {
                fail(error);
              }
            }, 10);
          child.once("error", fail);
          child.once("close", (status) => {
            clearInterval(poll);
            clearTimeout(deadline);
            clearTimeout(killTimer);
            if (failure !== undefined) reject(failure);
            else resolve({ status, stdout, stderr: readFileSync(stderrPath, "utf8") });
          });
        });
        for (const original of preserved) {
          assert.ok(
            readFileSync(join(dir, original.name)).equals(original.bytes),
            "existing private config/credentials byte immutable",
          );
          assert.equal(lstatSync(join(dir, original.name)).mode, original.mode);
        }
        if (serverFailure) throw serverFailure;
        return evidence.result(result);
      } finally {
        closeSync(fd);
      }
    }
    const run = (args = [], io = {}) => invoke(["--file", uploadPath, ...args], io);
    await fn({ dir, uploadPath, uploadBytes, requests, apiUrl: api.baseUrl, invoke, run });
    if (serverFailure) throw serverFailure;
  } catch (error) {
    evidence.attach(error, requests.length);
    throw error;
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
function reached(result) {
  assert.ok(
    !result.stderr.includes("invalid invocation"),
    "missing import dispatch (not input, schema or transport proof)",
  );
}
function privacy(result, path) {
  for (const text of [
    TOKEN,
    path,
    "private-file-content",
    "private-local-data",
    "private-invalid-token",
    "private-query",
    "private-result",
  ])
    assert.ok(!(result.stderr + result.stdout).includes(text), "private values excluded from streams");
}
function checkPreview(text, { apiUrl, path, bytes, workspace = WORKSPACE, key }) {
  assert.ok(
    text.startsWith(`POST ${ROUTE}\nWorkspace: ${workspace}\nIdempotency-Key: `),
    "flushed sensitive-write preview",
  );
  if (key) assert.ok(text.includes(`Idempotency-Key: ${key}\n`));
  assert.ok(text.includes(new URL(apiUrl).origin), "credential-free configured destination");
  for (const fragment of escapeControls(basename(path)).split(/\\u[0-9a-f]{4}/))
    if (fragment) assert.ok(text.includes(fragment), "basename fragments shown, not full path");
  assert.ok(text.includes(String(bytes)), "FILE-byte count shown");
  assert.ok(!text.includes(path));
  assert.ok(!text.includes(TOKEN));
  assert.ok(!text.includes("private-file-content"));
}
function rejected(result, requests, pattern, exit = 2) {
  reached(result);
  assert.equal(result.status, exit);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, pattern);
  assert.equal(requests.length, 0, "zero ALL arrivals, not just zero target requests");
}
async function sent(result, ctx, { exit = 0, key, workspace = WORKSPACE, hint, bytes = ctx.uploadBytes } = {}) {
  reached(result);
  assert.equal(result.status, exit);
  assert.equal(ctx.requests.length, 1, "one ALL arrival: no GET, poll, retry, commit, rollback or unknown probe");
  const request = ctx.requests[0];
  assert.equal(request.method, "POST");
  assert.equal(request.path, ROUTE);
  assert.ok(request.headers.authorization === `Bearer ${TOKEN}`, "authoritative bearer");
  assert.ok(request.headers["x-workspace-id"] === workspace, "authoritative workspace");
  assert.match(request.headers["idempotency-key"], /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  if (key) assert.equal(request.headers["idempotency-key"], key);
  assert.equal(request.headers["if-match"], undefined);
  assert.match(request.headers["content-type"] ?? "", /^multipart\/form-data;\s*boundary=.+/i);
  checkPreview(request.preview, {
    apiUrl: ctx.apiUrl,
    path: ctx.uploadPath,
    bytes: bytes.length,
    key: request.headers["idempotency-key"],
    workspace,
  });
  const form = await new Response(request.bytes, {
    headers: { "content-type": request.headers["content-type"] },
  }).formData();
  assert.deepEqual([...form.keys()].sort(), hint === undefined ? ["file"] : ["file", "formatHint"]);
  const file = form.get("file");
  assert.ok(file instanceof Blob);
  if (escapeControls(basename(ctx.uploadPath)) === basename(ctx.uploadPath))
    assert.ok(file.name === basename(ctx.uploadPath), "local basename is multipart filename, not server metadata name");
  assert.equal(file.size, bytes.length);
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(bytes), "original captured opaque bytes uploaded exactly");
  assert.equal(form.get("formatHint"), hint ?? null);
  privacy(result, ctx.uploadPath);
}
for (const status of STATUSES)
  test(`import: immediate ${status} metadata, never automatic follow-up action`, () =>
    fixture(
      async (ctx) => {
        const result = await ctx.run(["--yes", "--output", "json", "--idempotency-key", KEY]);
        await sent(result, ctx, { key: KEY, exit: status === "failed" ? 1 : 0 });
        assert.equal(result.stdout, `${JSON.stringify({ ...JOB, status }, null, 2)}\n`);
        if (status === "failed") assert.ok(result.stderr.endsWith("Error: import failed.\n"));
        assert.ok(!result.stderr.includes("no write sent"));
      },
      { response: { ...JOB, status } },
    ));
test("import: empty opaque file valid; no minimum-size or MIME policy invented", () =>
  fixture(
    async (ctx) => {
      const result = await ctx.run(["--yes", "--quiet"]);
      await sent(result, ctx);
      assert.equal(result.stdout, `${ID}\n`);
    },
    { bytes: Buffer.alloc(0) },
  ));
test("import: JSON retains nullable optional metadata and unrelated integer counts without normalization", () =>
  fixture(
    async (ctx) => {
      const result = await ctx.run(["--yes", "--output", "json"]);
      await sent(result, ctx);
      assert.equal(
        result.stdout,
        `${JSON.stringify({ ...JOB, accountId: null, detectedFormat: null, totalRows: -3, validRows: 1e100, duplicateRows: 40, errorRows: null }, null, 2)}\n`,
      );
    },
    {
      response: {
        ...JOB,
        accountId: null,
        detectedFormat: null,
        totalRows: -3,
        validRows: 1e100,
        duplicateRows: 40,
        errorRows: null,
      },
    },
  ));
for (const hint of FORMATS)
  test(`import: only explicit formatHint ${hint}, opaque file extension unchanged`, () =>
    fixture(async (ctx) => {
      const result = await ctx.run(["--yes", "--format-hint", hint]);
      await sent(result, ctx, { hint });
    }));
for (const output of ["table", "json", "csv"])
  for (const quiet of [false, true])
    test(`import: ${output} quiet=${quiet} returned ID independent from workspace/key`, () =>
      fixture(async (ctx) => {
        const result = await ctx.run([
          "--yes",
          "--output",
          output,
          "--idempotency-key",
          KEY,
          ...(quiet ? ["--quiet"] : []),
        ]);
        await sent(result, ctx, { key: KEY });
        if (quiet) assert.equal(result.stdout, `${ID}\n`);
        else if (output === "json") assert.equal(result.stdout, `${JSON.stringify(JOB, null, 2)}\n`);
        else
          assert.match(
            result.stdout,
            output === "csv" ? /^ID,STATUS,FILE,CREATED AT\n/ : /^ID\s+STATUS\s+FILE\s+CREATED AT\n/,
          );
        assert.ok(quiet || result.stdout.includes(DATE), "raw offset/fraction retained");
      }));
for (const fileName of ["", '=file,"quoted"\n\r\u001b[31m\u202e\u0085'])
  for (const output of ["json", "table", "csv"])
    test(`import: API fileName every string; ${output} control handling`, () =>
      fixture(
        async (ctx) => {
          const result = await ctx.run(["--yes", "--output", output]);
          await sent(result, ctx);
          const response = { ...JOB, fileName };
          if (output === "json") assert.equal(result.stdout, `${JSON.stringify(response, null, 2)}\n`);
          else {
            const columns = ["ID", "STATUS", "FILE", "CREATED AT"].map((header, i) => ({
              header,
              value: () => [ID, JOB.status, escapeControls(fileName), DATE][i],
            }));
            assert.equal(
              result.stdout,
              output === "csv" ? renderCsv([response], columns) : renderTable([response], columns),
            );
          }
        },
        { response: { ...JOB, fileName } },
      ));
test("import: explicit workspace overrides configured workspace; generated key appears exactly once in preview", () =>
  fixture(async (ctx) => {
    const result = await ctx.run(["--yes", "--workspace", KEY, "--quiet"]);
    await sent(result, ctx, { workspace: KEY });
    const key = ctx.requests[0].headers["idempotency-key"];
    assert.equal(result.stderr.split(key).length - 1, 1);
    assert.equal(result.stdout, `${ID}\n`);
  }));
for (const output of ["table", "json", "csv"])
  test(`import: configured ${output} respected and explicit output wins`, () =>
    fixture(
      async (ctx) => {
        const first = await ctx.run(["--yes"]);
        await sent(first, ctx);
        if (output === "json") assert.equal(first.stdout, `${JSON.stringify(JOB, null, 2)}\n`);
        else
          assert.match(
            first.stdout,
            output === "csv" ? /^ID,STATUS,FILE,CREATED AT\n/ : /^ID\s+STATUS\s+FILE\s+CREATED AT\n/,
          );
        const second = await ctx.run(["--yes", "--output", "json"]);
        reached(second);
        assert.equal(second.status, 0);
        assert.equal(second.stdout, `${JSON.stringify(JOB, null, 2)}\n`);
        assert.equal(ctx.requests.length, 2);
        assert.ok(ctx.requests.every((r) => r.method === "POST" && r.path === ROUTE));
      },
      { config: { workspace_id: WORKSPACE, output } },
    ));
for (const args of [[], ["extra"], ["--file"], ["--file", ""], ["--file", "-"], ["--format-hint", "csv"]])
  test("import: missing/empty file, stdin sentinel or positional rejected locally", () =>
    fixture(async (ctx) => {
      const result = await ctx.invoke([...args, "--yes"]);
      rejected(result, ctx.requests, /file|required|value|argument|positional/i);
      privacy(result, ctx.uploadPath);
    }));
for (const args of [
  ["--input", "private-input"],
  ["--wait"],
  ["--if-match", "private-etag"],
  ["--cursor", "private-cursor"],
  ["--all"],
  ["--commit"],
  ["--rollback"],
  ["--format-hint", "null"],
  ["--format-hint", "CSV"],
  ["--format-hint", "pdf"],
  ["--format-hint", ""],
  ["--format-hint"],
  ["--output", "xml"],
  ["--yes=false"],
])
  test("import: unsupported flags/format values rejected with zero ALL arrivals", () =>
    fixture(async (ctx) => {
      const result = await ctx.run([...args, "--yes"]);
      rejected(result, ctx.requests, /flag|format|output|value|argument/i);
      for (const text of ["private-input", "private-etag", "private-cursor"]) assert.ok(!result.stderr.includes(text));
    }));
for (const flag of ["--workspace", "--idempotency-key"])
  for (const value of ["bad", "", ` ${ID}`, `${ID}/jobs`, ...["\n", "\r", "\u2028", "\u2029"].map((c) => ID + c)])
    test(`import: whole UUID ${flag} validated before write`, () =>
      fixture(async (ctx) => {
        rejected(await ctx.run([flag, value, "--yes"]), ctx.requests, /UUID/i);
      }));
for (const flag of ["--workspace", "--idempotency-key", "--output"])
  test(`import: missing value ${flag}`, () =>
    fixture(async (ctx) => rejected(await ctx.run(["--yes", flag]), ctx.requests, /value|requires|must/i)));
for (const [label, options, overrides, exit] of [
  ["missing workspace", { config: {} }, {}, 1],
  ["invalid persisted workspace", { config: { workspace_id: "bad" } }, {}, 1],
  ["invalid persisted output", { config: { workspace_id: WORKSPACE, output: "xml" } }, {}, 1],
  ["absent auth", { credential: "absent" }, {}, 3],
  ["expired auth", { credential: "expired" }, {}, 3],
  ["invalid token", {}, { SAVIA_TOKEN: "private-invalid-token" }, 1],
  ["invalid timeout", {}, { SAVIA_API_TIMEOUT_MS: "0" }, 1],
  ["unavailable keychain", {}, { SAVIA_CREDENTIAL_STORE: "keychain", PATH: "" }, 1],
  ["other origin query not authenticated", {}, { SAVIA_API_URL: "http://127.0.0.1/?private-query" }, 3],
])
  test(`import: ${label} preflight zero ALL arrivals`, () =>
    fixture(async (ctx) => {
      const result = await ctx.run(["--yes"], { overrides });
      rejected(
        result,
        ctx.requests,
        /workspace|config|output|auth|expired|token|timeout|URL|API|credential|keychain/i,
        exit,
      );
      if (label === "other origin query not authenticated") assert.equal(result.stderr, AUTH_ERROR);
      privacy(result, ctx.uploadPath);
    }, options));
for (const name of ["config.json", "credentials.json"])
  test(`import: corrupt ${name} content not leaked`, () =>
    fixture(async (ctx) => {
      writeFileSync(join(ctx.dir, name), '{"private-local-data":', { mode: 0o600 });
      const result = await ctx.run(["--yes"]);
      rejected(result, ctx.requests, /config|credential/i, 1);
      privacy(result, ctx.uploadPath);
    }));
for (const kind of ["missing", "directory", "final symlink", "ancestor symlink", "overflow"])
  test(
    `import: ${kind} input rejected before POST`,
    { skip: kind.includes("symlink") && process.platform === "win32" },
    () =>
      fixture(async (ctx) => {
        let path = join(ctx.dir, "private-rejected");
        if (kind === "directory") mkdirSync(path);
        if (kind === "final symlink") symlinkSync(ctx.uploadPath, path);
        if (kind === "ancestor symlink") {
          symlinkSync(ctx.dir, path);
          path = join(path, basename(ctx.uploadPath));
        }
        if (kind === "overflow") writeFileSync(path, Buffer.alloc(20971521, 0xaa));
        const result = await ctx.invoke(["--file", path, "--yes"]);
        rejected(result, ctx.requests, /file|upload|limit|regular|read|symlink/i);
        privacy(result, path);
      }),
  );
test(
  "import: unreadable upload zero arrivals (non-root host complement)",
  {
    skip:
      typeof process.getuid === "function" && process.getuid() === 0 ? "UID0 bypass; host complement required" : false,
  },
  () =>
    fixture(async (ctx) => {
      chmodSync(ctx.uploadPath, 0);
      try {
        const result = await ctx.run(["--yes"]);
        rejected(result, ctx.requests, /file|upload|read/i);
        privacy(result, ctx.uploadPath);
      } finally {
        chmodSync(ctx.uploadPath, 0o600);
      }
    }),
);
test("import: exact owner 20MiB FILE cap accepted as raw binary multipart", () =>
  fixture(
    async (ctx) => {
      const result = await ctx.run(["--yes", "--quiet"]);
      await sent(result, ctx);
      assert.equal(result.stdout, `${ID}\n`);
    },
    { bytes: Buffer.alloc(20971520, 0xab) },
  ));
test("import: noninteractive refusal still previews under quiet, zero ALL arrivals", () =>
  fixture(async (ctx) => {
    const result = await ctx.run(["--quiet", "--idempotency-key", KEY]);
    rejected(result, ctx.requests, /noninteractive writes require --yes/);
    checkPreview(result.stderr, { apiUrl: ctx.apiUrl, path: ctx.uploadPath, bytes: CONTENT.length, key: KEY });
  }));
for (const consent of ["refuse", "eof", "interrupt", "accept"])
  test(
    `import: finite fake-TTY ${consent}; acceptance input ends only after result`,
    { skip: consent === "interrupt" && process.platform === "win32" },
    () =>
      fixture(async (ctx) => {
        const result = await ctx.run(["--quiet", "--idempotency-key", KEY], { consent });
        reached(result);
        if (consent === "accept") {
          await sent(result, ctx, { key: KEY });
          assert.equal(result.stdout, `${ID}\n`);
        } else rejected(result, ctx.requests, /Cancelled: no write sent/, 130);
      }),
  );
test("import: pathname changed AFTER preview uploads original captured bytes", () =>
  fixture(async (ctx) => {
    const result = await ctx.run(["--quiet", "--idempotency-key", KEY], {
      consent: "accept",
      mutate: () => writeFileSync(ctx.uploadPath, "private-file-content mutated"),
    });
    await sent(result, ctx, { key: KEY, bytes: CONTENT });
    assert.equal(result.stdout, `${ID}\n`);
  }));
test(
  "import: control-bearing basename preview escaped without full path or file content",
  { skip: process.platform === "win32" },
  () =>
    fixture(
      async (ctx) => {
        const result = await ctx.run(["--yes", "--quiet"]);
        await sent(result, ctx);
        for (const control of ["\r", "\u001b", "\u202e"]) assert.ok(!result.stderr.includes(control));
      },
      { fileName: "private-name\r\u001b[31m\u202e.bin" },
    ),
);
for (const status of [200, 201, 202])
  test(`import: inherited JSON 2xx ${status} resource guard, no strict202 global change`, () =>
    fixture(
      async (ctx) => {
        const result = await ctx.run(["--yes", "--output", "json"]);
        await sent(result, ctx);
        assert.equal(result.stdout, `${JSON.stringify(JOB, null, 2)}\n`);
      },
      { status },
    ));
for (const [status, raw, contentType] of [
  [204, "", "application/json"],
  [202, "{private-result", "application/json"],
  [202, "private-result", "text/plain"],
])
  test(`import: malformed success ${status} uncertain outcome, retained key/no accepted ID`, () =>
    fixture(
      async (ctx) => {
        const result = await ctx.run(["--yes", "--idempotency-key", KEY]);
        await sent(result, ctx, { exit: 1, key: KEY });
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected response/i);
        unknownOutcome(result, KEY);
      },
      { status, raw, contentType },
    ));
// Non-JSON values are guard-only cases: JSON serialization would omit undefined or turn NaN/Infinity into valid nullable counts.
const jsonInvalidJobs = invalidJobs.filter(([, value]) => {
  if (value === undefined) return false;
  if (value === null || typeof value !== "object") return true;
  return !Object.values(value).some((v) => v === undefined || (typeof v === "number" && !Number.isFinite(v)));
});
for (const [label, response] of jsonInvalidJobs)
  test(`import: rejected API ImportJob ${label}, fixed private-free uncertainty`, () =>
    fixture(
      async (ctx) => {
        const result = await ctx.run(["--yes", "--idempotency-key", KEY]);
        await sent(result, ctx, { exit: 1, key: KEY });
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected import job response/);
        unknownOutcome(result, KEY);
      },
      { response },
    ));
function unknownOutcome(result, key) {
  assert.match(result.stderr, /outcome.*unknown|unknown.*outcome|may have been accepted/i);
  assert.ok(result.stderr.includes(key));
  assert.ok(!result.stderr.includes(ID), "no fabricated accepted resource ID");
  assert.doesNotMatch(
    result.stderr,
    /no write sent|server.*cancel|exactly.once|guaranteed.*replay|safe to retry|atomic/i,
  );
}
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
  test(`import: HTTP ${status} exit ${exit} D5 public diagnostic, single POST/no credential mutation`, () =>
    fixture(
      async (ctx) => {
        const result = await ctx.run(["--yes", "--idempotency-key", KEY]);
        await sent(result, ctx, { exit, key: KEY });
        assert.equal(result.stdout, "");
        const diagnostic =
          status === 401
            ? AUTH_ERROR
            : status === 429
              ? "Error: the Savia API is rate limiting this client; retry after 0s.\n"
              : `Error: Public API problem: Public request diagnostic (code public_synthetic, trace public-trace${status === 403 ? ", required scope transactions:write" : ""})\n`;
        assert.equal(result.stderr.slice(ctx.requests[0].preview.length), diagnostic);
        assert.ok(!result.stderr.includes("no write sent"));
      },
      {
        status,
        contentType: "application/problem+json",
        config: { workspace_id: WORKSPACE, api_url: "http://127.0.0.1/private-local-data" },
        response: {
          title: "Public API problem",
          detail: "Public request diagnostic",
          code: "public_synthetic",
          traceId: "public-trace",
          status,
          requiredScope: status === 403 ? "transactions:write" : undefined,
          privateResult: "private-result",
        },
      },
    ));
for (const failure of ["timeout", "socket drop"])
  test(`import: postaccept ${failure}, unknown outcome retains key without retry`, () =>
    fixture(
      async (ctx) => {
        const result = await ctx.run(["--yes", "--idempotency-key", KEY], {
          overrides: { SAVIA_API_TIMEOUT_MS: "150" },
        });
        await sent(result, ctx, { exit: 1, key: KEY });
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /timed out|could not reach/i);
        unknownOutcome(result, KEY);
      },
      {
        reply: (req) => {
          if (failure === "socket drop") req.socket.destroy();
        },
      },
    ));
for (const destination of ["same origin", "cross origin"])
  test(`import: ${destination} redirect rejects after actual first POST, no second-hop auth/bytes`, async () => {
    const second = [];
    const other = await startFakeApi(async (req, res) => {
      let bytes = 0;
      for await (const chunk of req) bytes += chunk.length;
      second.push({ method: req.method, bytes, auth: req.headers.authorization !== undefined });
      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify(JOB));
    });
    try {
      await fixture(
        async (ctx) => {
          const result = await ctx.run(["--yes", "--idempotency-key", KEY]);
          await sent(result, ctx, { exit: 1, key: KEY });
          assert.equal(second.length, 0);
          assert.equal(result.stdout, "");
          unknownOutcome(result, KEY);
        },
        {
          reply: (_req, res) => {
            res.writeHead(307, {
              location: destination === "same origin" ? "/redirect-target" : `${other.baseUrl}/redirect-target`,
            });
            res.end();
          },
        },
      );
    } finally {
      await other.close();
    }
  });
test("import fixture: identical AssertionError actual/expected/operator/cached stack preserved", () => {
  const d = diagnostics();
  const error = new assert.AssertionError({
    actual: 1,
    expected: 2,
    operator: "strictEqual",
    message: "safe mismatch",
  });
  const identity = error,
    stack = error.stack;
  d.attach(error, 12);
  assert.equal(error, identity);
  assert.equal(error.actual, 1);
  assert.equal(error.expected, 2);
  assert.equal(error.operator, "strictEqual");
  assert.ok(error.stack.startsWith(stack));
  assert.ok(error.stack.includes("Fixture diagnostics:"));
});
test("import fixture: uncapped ALL-arrival ledger, eight safe samples and private query/header exclusion", () => {
  const d = diagnostics();
  for (let i = 0; i < 12; i++)
    d.arrival(
      {
        method: i === 0 ? "PRIVATE-METHOD" : "GET",
        url: `${["/", ROUTE, "/unknown", `${ROUTE}/${ID}`][i % 4]}?private-query`,
        headers: {
          authorization: TOKEN,
          "x-workspace-id": "private-workspace",
          "idempotency-key": "private-key",
          "user-agent": "private-agent",
        },
      },
      { once() {} },
    );
  for (let i = 0; i < 12; i++) d.result({ status: 1, stdout: "private-output", stderr: "private-error" });
  const error = new assert.AssertionError({ actual: 1, expected: 2, message: "safe mismatch" });
  d.attach(error, 12);
  const appendix = JSON.parse(error.message.split("Fixture diagnostics: ")[1]);
  assert.equal(appendix.totalArrivals, 12);
  assert.equal(appendix.requestCount, 12);
  assert.equal(appendix.arrivals.length, 8);
  assert.equal(appendix.totalResults, 12);
  assert.equal(appendix.results.length, 8);
  assert.ok(appendix.arrivals.some((e) => e.route === "/"));
  assert.ok(appendix.arrivals.some((e) => e.route === "[redacted]"));
  assert.equal(appendix.arrivals[0].method, "[redacted]");
  for (const value of [
    TOKEN,
    "PRIVATE-METHOD",
    "private-query",
    "private-workspace",
    "private-key",
    "private-agent",
    "private-output",
    "private-error",
  ])
    assert.ok(!error.message.includes(value));
});
test("import fixture: real spec reporter prints visible safe metadata, not private values", () => {
  const dir = mkdtempSync(join(tmpdir(), "savia-import-reporter-"));
  try {
    const path = join(dir, "diagnostics.test.mjs");
    writeFileSync(
      path,
      `import assert from 'node:assert/strict'; import test from 'node:test'; const ROUTE=${JSON.stringify(ROUTE)}; const ID=${JSON.stringify(ID)}; ${diagnostics.toString()} test('safe fixture failure',()=>{const d=diagnostics(); const e=d.arrival({method:'POST',url:ROUTE+'?private-query',headers:{authorization:'private-token'}},{once(){}}); e.bodyBytes=23;e.status=202;e.elapsedMs=1; d.result({status:1,stdout:'private-output',stderr:'private-error'});try{assert.equal(1,2,'safe mismatch');}catch(error){d.attach(error,1);throw error;}});`,
    );
    const env = { ...process.env, NODE_OPTIONS: "", NODE_DISABLE_COMPILE_CACHE: "1" };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=spec", path], {
      env,
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(result.status, 1);
    assert.equal(result.error, undefined);
    const output = result.stdout + result.stderr;
    for (const text of [
      "safe mismatch",
      "Fixture diagnostics:",
      '"totalArrivals":1',
      '"method":"POST"',
      ROUTE,
      '"authorization":true',
      '"bodyBytes":23',
      '"status":202',
      '"elapsedMs":1',
    ])
      assert.ok(output.includes(text));
    for (const text of ["private-query", "private-token", "private-output", "private-error"])
      assert.ok(!output.includes(text));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
