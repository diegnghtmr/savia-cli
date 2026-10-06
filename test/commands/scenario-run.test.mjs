import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";
import { exitCodeForError } from "../../dist/http/format-error.mjs";
import { renderCsv, renderTable } from "../../dist/output/render.mjs";

// Missing production modules must produce explicit assertion failures, not an import crash.
const schema = await import("../../dist/commands/scenario-schema.mjs").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND") return {};
  throw error;
});
const command = await import("../../dist/commands/scenario-run.mjs").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND") return {};
  throw error;
});
const TOKEN = `svt_${"a".repeat(43)}`;
const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const ROUTE = `/v1/scenarios/${ID}/runs`;
const RESOURCE_PATH = `/v1/scenarios/${ID}`;
const RUN = { id: KEY, scenarioId: WORKSPACE, status: "completed", baseline: {}, projected: {}, difference: {} };
const PRIVATE = '=private-result, "value"\n\r\u001b[31m\u202e';
const RICH = {
  ...RUN,
  baseline: { arbitrary: [null, true, 17, PRIVATE, { nested: [[], {}] }], amount: "not Money" },
  projected: { url: "https://download.invalid/private?signature=opaque", text: PRIVATE },
  difference: { arithmetic: "deliberately unrelated", negative: -1, null: null },
  risks: ["", PRIVATE, "private-risk"],
};
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;
const AUTH_ERROR = "Error: not logged in or token expired — run 'savia auth login'.\n";
function validator() {
  assert.equal(typeof schema.isScenarioRun, "function", "missing isScenarioRun export");
  return schema.isScenarioRun;
}
function preview(key, workspace = WORKSPACE) {
  return `POST ${ROUTE}\nWorkspace: ${workspace}\nIdempotency-Key: ${key}\nBody: none\n`;
}
// Count every arrival, including unknown paths and root probes. Only evidence samples are capped.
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
      const started = performance.now();
      if (arrivals.length < 8) arrivals.push(event);
      res.once("finish", () => {
        event.status = res.statusCode;
        event.elapsedMs = Math.round(performance.now() - started);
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
    response = RUN,
    status = 200,
    contentType = "application/json",
    responseRaw,
    config = { workspace_id: WORKSPACE },
    credential = "valid",
    reply,
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-scenario-run-"));
  const requests = [],
    diagnostics = fixtureDiagnostics();
  const stderrPath = join(dir, "preview.log");
  let fileBacked = false;
  const api = await startFakeApi(async (req, res) => {
    const event = diagnostics.arrival(req, res);
    let bodyBytes = 0;
    for await (const chunk of req) bodyBytes += Buffer.byteLength(chunk);
    event.bodyBytes = bodyBytes;
    requests.push({
      method: req.method,
      path: req.url,
      headers: req.headers,
      bodyBytes,
      preview: fileBacked ? readFileSync(stderrPath, "utf8") : undefined,
    });
    if (reply) return reply(req, res, requests.length);
    res.writeHead(status, { "content-type": contentType, "retry-after": "0" });
    res.end(responseRaw ?? JSON.stringify(response));
  });
  try {
    writeFileSync(join(dir, "config.json"), JSON.stringify(config), { mode: 0o600 });
    // Empty scopes prove no client-side grant or gate; they are not production authorization.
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
    const env = {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: api.baseUrl,
      SAVIA_CREDENTIAL_STORE: "file",
      SAVIA_TOKEN: undefined,
      SAVIA_API_TIMEOUT_MS: undefined,
      NODE_OPTIONS: SENTINEL,
    };
    const invoke = (args, overrides = {}) =>
      runCliAsync(["scenario", "run", ...args], { ...env, ...overrides }).then(diagnostics.result);
    const run = (args = [], overrides = {}) => invoke([ID, ...args], overrides);
    const recorded = async (args = [], consent) => {
      const fd = openSync(stderrPath, "w", 0o600);
      fileBacked = true;
      try {
        const childEnv = Object.fromEntries(
          Object.entries({ ...process.env, ...env }).filter(([, value]) => value !== undefined),
        );
        const cliUrl = new URL("../../dist/cli.mjs", import.meta.url);
        // A child-local stdin TTY seam exercises the real command/consent path without a PTY dependency.
        const childArgs =
          consent === undefined
            ? [cliUrl.pathname, "scenario", "run", ID, ...args]
            : [
                "--input-type=module",
                "--eval",
                `process.stdin.isTTY = true; process.argv = [process.execPath, ${JSON.stringify(cliUrl.pathname)}, ...${JSON.stringify(["scenario", "run", ID, ...args])}]; await import(${JSON.stringify(cliUrl.href)});`,
              ];
        return diagnostics.result(
          await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, childArgs, {
              env: childEnv,
              stdio: [consent === undefined ? "ignore" : "pipe", "pipe", fd],
            });
            const started = performance.now();
            let stdout = "",
              settledConsent = false,
              endedAcceptanceInput = false,
              failure;
            let timer, deadline, killTimer;
            // This fixture owns only this child; rejection waits for close to reap it before fd cleanup.
            const fail = (error) => {
              if (failure !== undefined) return;
              failure = error;
              clearInterval(timer);
              clearTimeout(deadline);
              if (child.pid !== undefined) {
                child.kill("SIGTERM");
                killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
              }
            };
            child.stdout.on("data", (chunk) => {
              stdout += chunk;
              // Quiet result output follows consent, POST and response validation; only then end this finite pipe.
              if (consent === "accept" && settledConsent && stdout.length > 0 && !endedAcceptanceInput) {
                endedAcceptanceInput = true;
                child.stdin.end();
              }
            });
            child.stdin?.on("error", fail);
            // Wait for the flushed prompt before sending EOF, refusal, acceptance, or SIGINT.
            timer =
              consent === undefined
                ? undefined
                : setInterval(() => {
                    try {
                      if (settledConsent || !readFileSync(stderrPath, "utf8").includes("Type yes or no: ")) return;
                      settledConsent = true;
                      if (consent === "interrupt") child.kill("SIGINT");
                      else if (consent === "eof") child.stdin.end();
                      // Refusal owns finite pipe input; this is not an open native PTY.
                      else if (consent === "refuse") child.stdin.end("no\n");
                      else child.stdin.write("yes\n");
                    } catch (error) {
                      fail(error);
                    }
                  }, 10);
            deadline = setTimeout(() => {
              const elapsedMs = Math.round(performance.now() - started);
              const phase =
                consent === undefined ? "running" : settledConsent ? "after consent input" : "awaiting prompt";
              fail(
                new assert.AssertionError({
                  message: `Owned scenario child deadline exceeded: phase=${phase}, elapsedMs=${elapsedMs}.`,
                  actual: elapsedMs,
                  expected: 10000,
                  operator: "<=",
                }),
              );
            }, 10000);
            child.once("error", (error) => {
              clearInterval(timer);
              clearTimeout(deadline);
              fail(error);
            });
            child.once("close", (status) => {
              clearInterval(timer);
              clearTimeout(deadline);
              clearTimeout(killTimer);
              if (failure !== undefined) reject(failure);
              else resolve({ status, stdout, stderr: readFileSync(stderrPath, "utf8") });
            });
          }),
        );
      } finally {
        fileBacked = false;
        closeSync(fd);
      }
    };
    await fn({ run, invoke, recorded, requests, dir });
  } catch (error) {
    diagnostics.attach(error, requests.length);
    throw error;
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
function reached(result) {
  assert.ok(
    !result.stderr.includes("invalid invocation"),
    "missing scenario run command dispatch (not a schema or transport failure)",
  );
}
function sent(result, requests, exit = 0) {
  reached(result);
  assert.equal(result.status, exit);
  assert.equal(requests.length, 1, "one ALL-arrival POST; no GET, retry, probe or recovery lookup");
  const request = requests[0];
  assert.equal(request.method, "POST");
  assert.equal(request.path, ROUTE);
  assert.equal(request.bodyBytes, 0);
  assert.equal(request.headers["content-type"], undefined);
  assert.equal(request.headers["if-match"], undefined);
  assert.ok(request.headers.authorization === `Bearer ${TOKEN}`, "authoritative authentication");
  assert.ok(
    request.headers["x-workspace-id"] === WORKSPACE || request.headers["x-workspace-id"] === KEY,
    "authoritative workspace",
  );
  assert.match(request.headers["idempotency-key"], /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  if (request.headers["content-length"] !== undefined) assert.equal(request.headers["content-length"], "0");
  assert.ok(!result.stderr.includes(TOKEN));
}
function rejected(result, requests, diagnostic, exit = 2) {
  reached(result);
  assert.equal(result.status, exit);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, diagnostic);
  assert.equal(requests.length, 0, "zero ALL arrivals on local rejection");
  assert.ok(!result.stderr.includes(TOKEN));
}
const required = ["id", "scenarioId", "status", "baseline", "projected", "difference"];
const invalidRuns = [
  ...[null, [], "private-response", false, 1].map((value, i) => [`top-level ${i}`, value]),
  ...required.map((key) => {
    const value = { ...RUN };
    delete value[key];
    return [`missing ${key}`, value];
  }),
  ...required.map((key) => [`undefined ${key}`, { ...RUN, [key]: undefined }]),
  ...["id", "scenarioId"].flatMap((key) =>
    [null, false, 1, {}, [], "", "bad", ID + "\n", ID + "\r", ID + "\u2028", ID + "\u2029", " " + ID, ID + "/runs"].map(
      (value, i) => [`${key} scalar ${i}`, { ...RUN, [key]: value }],
    ),
  ),
  ...[null, false, 1, {}, [], "", "queued", "processing", "cancelled", "dead_letter", "Completed", "completed\n"].map(
    (status, i) => [`status ${i}`, { ...RUN, status }],
  ),
  ...["baseline", "projected", "difference"].flatMap((key) =>
    [null, [], "private-response", false, 0].map((value, i) => [`${key} container ${i}`, { ...RICH, [key]: value }]),
  ),
  ...[undefined, null, {}, "private-risk", false, 1, [null], [1], [false], [{}], [[]], ["safe", null]].map(
    (risks, i) => [`risks ${i}`, { ...RUN, risks }],
  ),
  ...["createdAt", "error", "progressPercent", "amount", "assumptions", "jobId", "links", "unknown"].map((key) => [
    `closed extra ${key}`,
    { ...RICH, [key]: null },
  ]),
];
const validRuns = [
  ["required only and unequal returned IDs", RUN],
  ["open nested JSON and controls without arithmetic", RICH],
  ["empty risks", { ...RUN, risks: [] }],
  ["empty and control risk strings", { ...RUN, risks: ["", PRIVATE] }],
  ["uppercase UUIDs", { ...RUN, id: KEY.toUpperCase(), scenarioId: WORKSPACE.toUpperCase() }],
  ["failed with no error or dates", { ...RICH, status: "failed" }],
];
test("scenario schema: explicit guard, response error and safe columns exports", () => {
  validator();
  assert.equal(typeof schema.ScenarioRunResponseError, "function", "missing ScenarioRunResponseError export");
  assert.ok(Array.isArray(schema.scenarioRunColumns), "missing scenarioRunColumns export");
  assert.equal(exitCodeForError(new schema.ScenarioRunResponseError("safe response failure")), 1);
});
test("scenario command: explicit command export", () =>
  assert.equal(typeof command.runScenarioRun, "function", "missing runScenarioRun export"));
for (const [label, value] of validRuns)
  test(`ScenarioRun guard: accepts ${label}`, () => assert.equal(validator()(value), true));
for (const [label, value] of invalidRuns)
  test(`ScenarioRun guard: rejects ${label}`, () => assert.equal(validator()(value), false));
test("scenario columns: exactly schema UUIDs/status, no arbitrary JSON or risks", () => {
  assert.ok(Array.isArray(schema.scenarioRunColumns), "missing scenarioRunColumns export");
  assert.deepEqual(
    schema.scenarioRunColumns.map((column) => column.header),
    ["ID", "SCENARIO ID", "STATUS"],
  );
  assert.deepEqual(
    schema.scenarioRunColumns.map((column) => column.value(RICH)),
    [KEY, WORKSPACE, "completed"],
  );
  assert.equal(renderCsv([RICH], schema.scenarioRunColumns), `ID,SCENARIO ID,STATUS\n${KEY},${WORKSPACE},completed\n`);
  assert.equal(
    renderTable([RICH], schema.scenarioRunColumns),
    `ID                                    SCENARIO ID                           STATUS\n${KEY}  ${WORKSPACE}  completed\n`,
  );
});
test("scenario: bodyless keyed POST, full preview flushed, no input file or credential/config mutation", () =>
  fixture(async ({ recorded, requests, dir }) => {
    const paths = ["config.json", "credentials.json"].map((name) => join(dir, name));
    const before = paths.map((path) => readFileSync(path));
    const result = await recorded(["--yes", "--workspace", KEY, "--idempotency-key", KEY, "--output", "json"]);
    sent(result, requests);
    assert.ok(requests[0].headers["x-workspace-id"] === KEY);
    assert.ok(requests[0].headers["idempotency-key"] === KEY);
    assert.equal(requests[0].preview, preview(KEY, KEY));
    assert.equal(result.stderr, preview(KEY, KEY));
    assert.equal(result.stdout, `${JSON.stringify(RUN, null, 2)}\n`);
    assert.deepEqual(
      paths.map((path) => readFileSync(path)),
      before,
    );
    assert.deepEqual(readdirSync(dir).sort(), ["config.json", "credentials.json", "preview.log"]);
  }));
for (const status of ["completed", "failed"])
  for (const output of ["table", "json", "csv"])
    for (const quiet of [false, true])
      test(`scenario: ${status}/${output}/quiet=${quiet} raw differing IDs, fixed failure diagnostic`, () =>
        fixture(
          async ({ recorded, requests }) => {
            const result = await recorded(["--yes", "--output", output, ...(quiet ? ["--quiet"] : [])]);
            sent(result, requests, status === "failed" ? 1 : 0);
            const key = requests[0].headers["idempotency-key"];
            assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
            assert.equal(requests[0].preview, preview(key));
            assert.equal(result.stderr, preview(key) + (status === "failed" ? "Error: scenario run failed.\n" : ""));
            const resource = { ...RICH, status };
            if (quiet) assert.equal(result.stdout, `${KEY}\n`);
            else if (output === "json") assert.equal(result.stdout, `${JSON.stringify(resource, null, 2)}\n`);
            else if (output === "csv")
              assert.equal(result.stdout, `ID,SCENARIO ID,STATUS\n${KEY},${WORKSPACE},${status}\n`);
            else
              assert.equal(
                result.stdout,
                `ID                                    SCENARIO ID                           STATUS\n${KEY}  ${WORKSPACE}  ${status}\n`,
              );
            if (quiet || output !== "json")
              for (const text of ["private-result", "private-risk", "signature", "arithmetic", "\u001b", "\u202e"])
                assert.ok(!result.stdout.includes(text));
          },
          { response: { ...RICH, status } },
        ));
test("scenario: uppercase explicit workspace/key retained without normalization", () =>
  fixture(async ({ recorded, requests }) => {
    const result = await recorded([
      "--yes",
      "--workspace",
      KEY.toUpperCase(),
      "--idempotency-key",
      KEY.toUpperCase(),
      "--quiet",
    ]);
    reached(result);
    assert.equal(result.status, 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].path, ROUTE);
    assert.equal(requests[0].bodyBytes, 0);
    assert.ok(requests[0].headers["x-workspace-id"] === KEY.toUpperCase());
    assert.ok(requests[0].headers["idempotency-key"] === KEY.toUpperCase());
    assert.equal(requests[0].headers["content-type"], undefined);
    assert.equal(requests[0].headers["if-match"], undefined);
    assert.equal(requests[0].preview, preview(KEY.toUpperCase(), KEY.toUpperCase()));
    assert.equal(result.stderr, requests[0].preview);
    assert.equal(result.stdout, `${KEY}\n`);
  }));
test("scenario: uppercase path UUID retained and default output is safe table", () =>
  fixture(async ({ invoke, requests }) => {
    const result = await invoke([ID.toUpperCase(), "--yes", "--idempotency-key", KEY]);
    reached(result);
    assert.equal(result.status, 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].path, `/v1/scenarios/${ID.toUpperCase()}/runs`);
    assert.equal(requests[0].bodyBytes, 0);
    assert.equal(requests[0].headers["content-type"], undefined);
    assert.equal(
      result.stdout,
      `ID                                    SCENARIO ID                           STATUS\n${KEY}  ${WORKSPACE}  completed\n`,
    );
    assert.equal(result.stderr, preview(KEY).replace(ID, ID.toUpperCase()));
  }));
for (const [label, response] of validRuns)
  test(`scenario: raw resource acceptance ${label}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests, response.status === "failed" ? 1 : 0);
        assert.equal(result.stdout, `${JSON.stringify(response, null, 2)}\n`);
      },
      { response },
    ));
for (const [label, response] of invalidRuns.filter(
  ([, value]) => value !== undefined && !Object.values(value ?? {}).includes(undefined),
))
  test(`scenario: invalid success ${label} fixed redacted error, no retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected scenario|scenario.*response/i);
        for (const text of ["private-result", "private-risk", "private-response", "signature", "arithmetic"])
          assert.ok(!result.stderr.includes(text));
        assert.ok(!result.stderr.includes("no write sent"));
      },
      { response },
    ));
for (const args of [
  [],
  [ID, KEY],
  ["bad"],
  [""],
  [" " + ID],
  [ID + "/runs"],
  ...["\n", "\r", "\u2028", "\u2029"].map((suffix) => [ID + suffix]),
])
  test("scenario: exactly one whole positional UUID", () =>
    fixture(async ({ invoke, requests }) =>
      rejected(await invoke([...args, "--yes"]), requests, /UUID|argument|positional|required/i),
    ));
for (const args of [
  ["--input", "private-file"],
  ["--wait"],
  ["--wait=true"],
  ["--if-match", "private-etag"],
  ["--assumptions", "{}"],
  ["--download"],
  ["--output-file", "private-file"],
  ["--poll-interval", "1"],
  ["--wait-timeout", "1"],
  ["--unknown"],
  ["--yes=false"],
  ["--output", "xml"],
])
  test("scenario: unsupported flags rejected locally with no input loader", () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes", ...args]);
      rejected(result, requests, /flag|output|argument/i);
      assert.ok(!result.stderr.includes("private-file"));
      assert.ok(!result.stderr.includes("private-etag"));
    }));
for (const flag of ["--workspace", "--idempotency-key"])
  for (const value of [
    "bad",
    "",
    " " + ID,
    ID + "/runs",
    ...["\n", "\r", "\u2028", "\u2029"].map((suffix) => ID + suffix),
  ])
    test(`scenario: whole UUID for ${flag}`, () =>
      fixture(async ({ run, requests }) => rejected(await run(["--yes", flag, value]), requests, /UUID/)));
for (const flag of ["--workspace", "--idempotency-key", "--output"])
  test(`scenario: missing value ${flag}`, () =>
    fixture(async ({ run, requests }) => rejected(await run(["--yes", flag]), requests, /value|requires|must/i)));
for (const output of ["table", "json", "csv"])
  test(`scenario: configured ${output}, explicit override and default workspace`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests);
        if (output === "json") assert.equal(result.stdout, `${JSON.stringify(RUN, null, 2)}\n`);
        else
          assert.match(result.stdout, output === "csv" ? /^ID,SCENARIO ID,STATUS\n/ : /^ID\s+SCENARIO ID\s+STATUS\n/);
        const override = await run(["--yes", "--output", "json"]);
        reached(override);
        assert.equal(override.status, 0);
        assert.equal(override.stdout, `${JSON.stringify(RUN, null, 2)}\n`);
        assert.equal(requests.length, 2);
        assert.ok(
          requests.every((request) => request.method === "POST" && request.path === ROUTE && request.bodyBytes === 0),
        );
      },
      { config: { workspace_id: WORKSPACE, output } },
    ));
for (const [label, options, overrides, exit] of [
  ["missing workspace", { config: {} }, {}, 1],
  ["invalid persisted workspace", { config: { workspace_id: "bad" } }, {}, 1],
  ["invalid persisted output", { config: { workspace_id: WORKSPACE, output: "xml" } }, {}, 1],
  ["absent auth", { credential: "absent" }, {}, 3],
  ["expired auth", { credential: "expired" }, {}, 3],
  ["invalid token", {}, { SAVIA_TOKEN: "private-invalid-token" }, 1],
  ["invalid timeout", {}, { SAVIA_API_TIMEOUT_MS: "0" }, 1],
  ["unavailable keychain", {}, { SAVIA_CREDENTIAL_STORE: "keychain", PATH: "" }, 1],
  ["other-origin-with-query unauthenticated", {}, { SAVIA_API_URL: "http://127.0.0.1/?private-query" }, 3],
])
  test(`scenario: ${label} preflight zero arrivals`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes"], overrides);
      rejected(
        result,
        requests,
        /workspace|config|output|auth|expired|token|timeout|URL|url|API|credential|keychain/i,
        exit,
      );
      if (label === "other-origin-with-query unauthenticated") assert.equal(result.stderr, AUTH_ERROR);
      for (const text of [TOKEN, "private-invalid-token", "private-query", "private-local-data"])
        assert.ok(!(result.stderr + result.stdout).includes(text));
    }, options));
for (const name of ["config.json", "credentials.json"])
  test(`scenario: corrupt ${name} redacted before request`, () =>
    fixture(async ({ run, requests, dir }) => {
      writeFileSync(join(dir, name), '{"private-local-data":', { mode: 0o600 });
      const result = await run(["--yes"]);
      rejected(result, requests, /config|credential/i, 1);
      assert.ok(!result.stderr.includes("private-local-data"));
    }));
test("scenario: noninteractive without yes previews but never sends", () =>
  fixture(async ({ run, requests }) => {
    const result = await run(["--quiet", "--idempotency-key", KEY]);
    rejected(result, requests, /noninteractive writes require --yes/);
    assert.ok(result.stderr.startsWith(preview(KEY)));
  }));
for (const consent of ["refuse", "eof", "interrupt", "accept"])
  test(
    consent === "accept"
      ? "scenario: interactive acceptance with finite input ended after result output"
      : `scenario: interactive ${consent} before acceptance`,
    { skip: consent === "interrupt" && process.platform === "win32" },
    () =>
      fixture(async ({ recorded, requests }) => {
        const result = await recorded(["--idempotency-key", KEY, "--quiet"], consent);
        reached(result);
        assert.ok(result.stderr.startsWith(preview(KEY) + "Send this write? Type yes or no: "));
        if (consent === "accept") {
          sent(result, requests);
          assert.equal(result.stdout, `${KEY}\n`);
          assert.ok(requests[0].preview.startsWith(preview(KEY)));
        } else {
          rejected(result, requests, /Cancelled: no write sent/, 130);
        }
      }),
  );
for (const status of [200, 201, 202])
  test(`scenario: inherited valid JSON 2xx ${status}, no global strict-200 change`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        sent(result, requests);
        assert.equal(result.stdout, `${JSON.stringify(RUN, null, 2)}\n`);
      },
      { status },
    ));
for (const [status, responseRaw, contentType] of [
  [204, "", "application/json"],
  [200, "{private", "application/json"],
  [201, "private-body", "text/plain"],
  [202, "", "application/json"],
])
  test(`scenario: malformed/nonJSON/empty successful transport ${status}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.ok(!result.stderr.includes("private"));
        assert.ok(!result.stderr.includes("no write sent"));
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
  test(`scenario: HTTP ${status} exit ${exit}, single POST despite Retry-After, no credential mutation`, () =>
    fixture(
      async ({ recorded, requests, dir }) => {
        const before = readFileSync(join(dir, "credentials.json"));
        const result = await recorded(["--yes"]);
        sent(result, requests, exit);
        assert.equal(result.stdout, "");
        assert.deepEqual(readFileSync(join(dir, "credentials.json")), before);
        const expectedPreview = preview(requests[0].headers["idempotency-key"]);
        assert.equal(requests[0].preview, expectedPreview);
        const expectedDiagnostic =
          status === 401
            ? AUTH_ERROR
            : status === 429
              ? "Error: the Savia API is rate limiting this client; retry after 0s.\n"
              : `Error: Public API problem: Public request diagnostic (code public_synthetic, trace public-trace${status === 403 ? ", required scope reports:read" : ""})\n`;
        assert.equal(result.stderr, expectedPreview + expectedDiagnostic);
        for (const text of [TOKEN, "private-result", "private-risk", "signature", "arithmetic", "private-local-data"])
          assert.ok(!(result.stderr + result.stdout).includes(text));
        assert.ok(!result.stderr.includes("no write sent"));
      },
      {
        status,
        contentType: "application/problem+json",
        config: { workspace_id: WORKSPACE, api_url: "http://127.0.0.1/private-local-data" },
        response: {
          type: "about:blank",
          title: "Public API problem",
          detail: "Public request diagnostic",
          code: "public_synthetic",
          traceId: "public-trace",
          status,
          requiredScope: status === 403 ? "reports:read" : undefined,
          result: RICH,
        },
      },
    ));
for (const failure of ["timeout", "socket drop"])
  test(`scenario: postaccept ${failure} uncertainty without POST replay or false no-write claim`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "100" });
        sent(result, requests, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /timeout|timed out|could not reach/i);
        assert.doesNotMatch(result.stderr, /no write sent|server.*cancel|exactly.once|atomic/i);
      },
      {
        reply: (req) => {
          if (failure === "socket drop") req.socket.destroy();
        },
      },
    ));

test("scenario fixture: identical AssertionError, actual/expected/operator and cached stack preserved", () => {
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
test("scenario fixture: ALL arrivals uncapped, eight safe samples, route/query redaction and byte metadata", () => {
  const diagnostics = fixtureDiagnostics();
  for (let i = 0; i < 12; i++)
    diagnostics.arrival(
      {
        method: i === 0 ? "PRIVATE-METHOD" : "GET",
        url: `${["/unexpected", "/", ROUTE, RESOURCE_PATH][i % 4]}?private-query`,
        headers: {
          authorization: TOKEN,
          "user-agent": "private-agent",
          "x-workspace-id": "private-workspace",
          "idempotency-key": "private-key",
        },
      },
      { once() {} },
    );
  for (let i = 0; i < 12; i++) diagnostics.result({ status: 1, stdout: "private-output", stderr: "private-error" });
  const error = new assert.AssertionError({ actual: 1, expected: 2, message: "safe mismatch" });
  diagnostics.attach(error, 12);
  const evidence = JSON.parse(error.message.split("Fixture diagnostics: ")[1]);
  assert.equal(evidence.totalArrivals, 12);
  assert.equal(evidence.requestCount, 12);
  assert.equal(evidence.arrivals.length, 8);
  assert.equal(evidence.totalCliResults, 12);
  assert.equal(evidence.cli.length, 8);
  assert.ok(evidence.arrivals.some((event) => event.path === "/"));
  assert.ok(evidence.arrivals.some((event) => event.path === "[redacted]"));
  assert.ok(evidence.arrivals.some((event) => event.path === ROUTE));
  assert.ok(evidence.arrivals.some((event) => event.path === RESOURCE_PATH));
  assert.equal(evidence.arrivals[0].method, "[redacted]");
  assert.equal(evidence.arrivals[0].bodyBytes, 0);
  assert.equal(evidence.arrivals[0].headers.authorization, true);
  for (const value of [
    TOKEN,
    "PRIVATE-METHOD",
    "private-query",
    "private-agent",
    "private-workspace",
    "private-key",
    "private-output",
    "private-error",
  ])
    assert.ok(!error.message.includes(value));
});
test("scenario fixture: real spec reporter displays safe evidence, never private fixture data", () => {
  const dir = mkdtempSync(join(tmpdir(), "savia-scenario-diagnostics-"));
  try {
    const path = join(dir, "diagnostics.test.mjs");
    writeFileSync(
      path,
      `import assert from 'node:assert/strict';\nimport test from 'node:test';\nconst ROUTE = ${JSON.stringify(ROUTE)};\nconst RESOURCE_PATH = ${JSON.stringify(RESOURCE_PATH)};\n${fixtureDiagnostics.toString()}\ntest('safe fixture failure', () => {\n const d = fixtureDiagnostics();\n const event = d.arrival({method:'POST', url:ROUTE+'?private-query', headers:{authorization:'private-token', 'user-agent':'private-agent'}}, {once(){}});\n event.bodyBytes = 23; event.status = 200; event.elapsedMs = 1;\n d.result({status:1, stdout:'private-output', stderr:'private-error'});\n try { assert.equal(1, 2, 'safe mismatch'); } catch (error) { d.attach(error, 1); throw error; }\n});\n`,
    );
    const env = { ...process.env, NODE_OPTIONS: "" };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=spec", path], { encoding: "utf8", env });
    assert.equal(result.status, 1);
    const output = result.stdout + result.stderr;
    for (const evidence of [
      "safe mismatch",
      "Fixture diagnostics:",
      '"totalArrivals":1',
      '"method":"POST"',
      ROUTE,
      '"authorization":true',
      '"bodyBytes":23',
      '"status":200',
      '"elapsedMs":1',
    ])
      assert.ok(output.includes(evidence));
    for (const value of ["private-query", "private-token", "private-agent", "private-output", "private-error"])
      assert.ok(!output.includes(value));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
