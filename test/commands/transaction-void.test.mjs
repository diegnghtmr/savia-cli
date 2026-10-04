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
const INPUT = { reason: "  Duplicate entry — preserve spaces  " };
const ROUTE = `/v1/transactions/${ID}/void`;
const TRANSACTION = {
  id: ID,
  type: "refund",
  status: "voided",
  accountId: KEY,
  amount: { amountMinor: "-000900719925474099312345678901", currency: "USD" },
  occurredAt: "2026-01-15T23:45:01.123-05:00",
  createdAt: "2026-01-16T04:45:01Z",
  updatedAt: "2026-01-16T04:45:01+00:00",
  version: 2,
};
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;

async function fixture(
  fn,
  { input = INPUT, raw, config = { workspace_id: WORKSPACE }, credential = "valid", reply } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-transaction-void-"));
  const requests = [];
  const rootProbes = [];
  const stderrPath = join(dir, "preview.log");
  let fileBacked = false;
  const api = await startFakeApi(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    // Exclude only the established empty, unauthenticated Go root GET shape.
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
    res.writeHead(200, { "content-type": "application/json", etag: '"version-2"' });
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
    const argsFor = (args) => ["transaction", "void", ID, "--input", path, ...args];
    const run = (args = [], overrides = {}) => runCliAsync(argsFor(args), { ...env, ...overrides });
    const invoke = (args) => runCliAsync(["transaction", "void", ...args], env);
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

test("transaction-void: one keyed JSON POST/no GET or DELETE, verbatim reason and complete preview at arrival", () =>
  fixture(async ({ recorded, requests, dir }) => {
    const before = readFileSync(join(dir, "config.json"), "utf8");
    const result = await recorded([
      "--yes",
      "--workspace",
      KEY,
      "--idempotency-key",
      KEY,
      "--if-match",
      'W/"version-1"',
      "--output",
      "json",
    ]);
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), TRANSACTION);
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.method, "POST");
    assert.equal(request.path, ROUTE);
    assert.equal(request.body, JSON.stringify(INPUT));
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers["x-workspace-id"], KEY);
    assert.equal(request.headers["idempotency-key"], KEY);
    assert.equal(request.headers["if-match"], 'W/"version-1"');
    assert.equal(request.headers["content-type"], "application/json");
    assert.equal(request.preview, result.stderr);
    assert.ok(request.preview.startsWith(`POST ${ROUTE}\nWorkspace: ${KEY}\nIdempotency-Key: ${KEY}\n`));
    assert.ok(request.preview.includes(JSON.stringify(INPUT.reason)));
    assert.ok(!result.stderr.includes(TOKEN));
    assert.ok(!result.stdout.includes("ETag"));
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), before);
  }));
test("transaction-void: generated UUID appears once in preview and matches single POST header even yes/quiet", () =>
  fixture(async ({ recorded, requests }) => {
    const result = await recorded(["--yes", "--quiet"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${ID}\n`);
    assert.equal(requests.length, 1);
    const key = requests[0].headers["idempotency-key"];
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(result.stderr.split(`Idempotency-Key: ${key}`).length, 2);
    assert.equal(requests[0].preview, result.stderr);
    assert.equal(requests[0].headers["if-match"], undefined);
  }));
for (const reason of [
  "abc",
  "   ",
  "\t\n\r",
  "😀😀😀",
  "a".repeat(500),
  "😀".repeat(500),
  "e\u0301x",
  "  exact\nreason  ",
])
  test(`transaction-void: preserves valid reason with ${[...reason].length} code points ${JSON.stringify(reason.slice(0, 8))}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        assert.equal(result.status, 0);
        assert.equal(requests.length, 1);
        assert.deepEqual(JSON.parse(requests[0].body), { reason });
        assert.deepEqual(JSON.parse(result.stdout), TRANSACTION);
      },
      { input: { reason } },
    ));
for (const [label, input] of [
  ["missing reason", {}],
  ["null object", null],
  ["array", []],
  ["string object", "abc"],
  ["boolean object", false],
  ...[null, false, 123, [], {}, "", "a", "ab", "😀😀", "a".repeat(501), "😀".repeat(501)].map((reason, index) => [
    `reason ${index}`,
    { reason },
  ]),
  ...["unknown", "status", "id", "amount", "accountId", "source", "notes"].map((key) => [
    `unknown ${key}`,
    { reason: "abc", [key]: "secret-content" },
  ]),
])
  test(`transaction-void: rejects ${label} before any request without content echo`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 2);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /--input/);
        assert.ok(!result.stderr.includes("invalid invocation"));
        assert.ok(!result.stderr.includes("secret-content"));
        assert.equal(requests.length, 0);
      },
      { input },
    ));
for (const args of [
  [],
  ["bad"],
  [`${ID}\n`, "--input", "unused"],
  [ID],
  [ID, "--input"],
  [ID, "extra", "--input", "unused"],
])
  test(`transaction-void: positional/input error ${JSON.stringify(args)}`, () =>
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
  [["--if-match"], /requires a value/],
  [["--idempotency-key"], /requires a value/],
  ...["", " ", "a\rb", "a\nb", "a\u007fb", "😀", "\u0100"].map((value) => [["--if-match", value], /--if-match/]),
  ...["--cursor", "--all", "--status", "--type", "--account-id", "--bogus", "--yes=false"].map((flag) => [
    [flag],
    /unknown flag/,
  ]),
])
  test(`transaction-void: flag preflight ${JSON.stringify(args)} has zero requests`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes", ...args]);
      assert.equal(result.status, 2);
      assert.match(result.stderr, message);
      assert.ok(!result.stderr.includes("invalid invocation"));
      assert.equal(requests.length, 0);
    }));
for (const ifMatch of ['"version-1"', 'W/"version-1"', "*", "unquoted", "café", "a\tb"])
  test(`transaction-void: raw transportable If-Match ${JSON.stringify(ifMatch)}`, () =>
    fixture(async ({ run, requests }) => {
      assert.equal((await run(["--yes", "--if-match", ifMatch])).status, 0);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].headers["if-match"], ifMatch);
    }));
for (const [label, options, env, exit, message] of [
  ["missing workspace", { config: {} }, {}, 1, /no active workspace/],
  ["invalid stored workspace", { config: { workspace_id: "bad" } }, {}, 1, /workspace/],
  [
    "newline stored workspace",
    { config: { workspace_id: `${WORKSPACE}\n` } },
    {},
    1,
    /could not read config file .*workspace_id must be a UUID/,
  ],
  ["absent credential", { credential: "absent" }, {}, 3, /not logged in/],
  ["expired credential", { credential: "expired" }, {}, 3, /expired/],
  ["invalid token", {}, { SAVIA_TOKEN: "secret-invalid-token" }, 1, /token/i],
  ["unavailable keychain", {}, { SAVIA_CREDENTIAL_STORE: "keychain", PATH: "" }, 1, /keychain|secret-tool/i],
  ["invalid timeout", {}, { SAVIA_API_TIMEOUT_MS: "0" }, 1, /SAVIA_API_TIMEOUT_MS/],
  ["invalid API URL", {}, { SAVIA_API_URL: "http://example.com" }, 1, /https|loopback/i],
  ["invalid config", { config: { output: "yaml" } }, {}, 1, /config/i],
])
  test(`transaction-void: ${label} preflight`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes"], env);
      assert.equal(result.status, exit);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, message);
      assert.ok(!result.stderr.includes("secret-invalid-token"));
      assert.equal(requests.length, 0);
    }, options));
test("transaction-void: configured API URL fallback uses bound credential and leaves config unchanged", () =>
  fixture(async ({ run, requests, dir, apiUrl }) => {
    const config = JSON.stringify({ workspace_id: WORKSPACE, api_url: apiUrl });
    writeFileSync(join(dir, "config.json"), config, { mode: 0o600 });
    const result = await run(["--yes"], { SAVIA_API_URL: undefined });
    assert.equal(result.status, 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(requests[0].headers["x-workspace-id"], WORKSPACE);
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), config);
  }));
test("transaction-void: corrupt credential file has content-free error and no request", () =>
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
  ["overflow", " ".repeat(65537)],
  ["invalid UTF8", Buffer.from([0xff])],
])
  test(`transaction-void: ${label} file rejected`, () =>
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
test("transaction-void: exact 64 KiB input accepted; boundary+1/directory/missing paths add no writes", () => {
  const encoded = JSON.stringify(INPUT);
  const exact = encoded + " ".repeat(65536 - Buffer.byteLength(encoded, "utf8"));
  const oversized = `${exact} `;
  assert.equal(Buffer.byteLength(exact, "utf8"), 65536);
  assert.equal(Buffer.byteLength(oversized, "utf8"), 65537);
  return fixture(
    async ({ run, requests, dir, path: inputPath }) => {
      assert.equal(readFileSync(inputPath).byteLength, 65536);
      assert.equal((await run(["--yes"])).status, 0);
      assert.equal(requests.length, 1);
      assert.deepEqual(JSON.parse(requests[0].body), INPUT);
      writeFileSync(inputPath, oversized);
      assert.equal(readFileSync(inputPath).byteLength, 65537);
      const tooLarge = await run(["--yes"]);
      assert.equal(tooLarge.status, 2);
      assert.equal(tooLarge.stdout, "");
      assert.match(
        tooLarge.stderr,
        /--input must be a readable regular file containing a JSON object of at most 64 KiB/,
      );
      assert.equal(requests.length, 1);
      for (const path of [dir, join(dir, "missing")]) {
        const result = await run(["--yes", "--input", path]);
        assert.equal(result.status, 2);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /readable regular file/);
        assert.ok(!result.stderr.includes(path));
        assert.equal(requests.length, 1);
      }
    },
    { raw: exact },
  );
});
test("transaction-void: nonTTY without yes previews reason/key and sends zero writes", () =>
  fixture(async ({ run, requests }) => {
    const result = await run();
    assert.equal(result.status, 2);
    assert.ok(result.stderr.includes(`POST ${ROUTE}`));
    assert.ok(result.stderr.includes('"reason"'));
    assert.match(result.stderr, /Idempotency-Key:/);
    assert.match(result.stderr, /--yes/);
    assert.equal(requests.length, 0);
  }));
test("transaction-void: preview escapes controls without modifying reason or exposing token", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--quiet"]);
      assert.equal(result.status, 0);
      assert.equal(JSON.parse(requests[0].body).reason, "Safe\u001b[2J\n\u202ename\u0000");
      for (const control of ["\u001b", "\u202e", "\u0000"]) assert.ok(!result.stderr.includes(control));
      assert.ok(result.stderr.includes("\\u001b"));
      assert.ok(!result.stderr.includes(TOKEN));
    },
    { input: { reason: "Safe\u001b[2J\n\u202ename\u0000" } },
  ));
for (const status of ["draft", "pending", "confirmed", "reconciled", "voided"])
  test(`transaction-void: schema-valid returned status ${status} accepted without invented equality restriction`, () => {
    const returned = { ...TRANSACTION, id: KEY, status };
    return fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        assert.equal(result.status, 0);
        assert.deepEqual(JSON.parse(result.stdout), returned);
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(returned));
        },
      },
    );
  });
for (const output of ["table", "csv", "json", "quiet"])
  test(`transaction-void: ${output} overrides config, preserves returned huge money/timestamp`, () => {
    const returned = { ...TRANSACTION, id: KEY, description: 'Daily, "cash"\n\u001b[31m\u202e' };
    return fixture(
      async ({ run }) => {
        const result = await run([
          "--yes",
          ...(output === "quiet" ? ["--quiet", "--output", "json"] : ["--output", output]),
        ]);
        assert.equal(result.status, 0);
        assert.ok(result.stderr.includes(`POST ${ROUTE}`));
        if (output === "json") assert.deepEqual(JSON.parse(result.stdout), returned);
        else if (output === "quiet") assert.equal(result.stdout, `${KEY}\n`);
        else {
          assert.ok(result.stdout.includes("-$9,007,199,254,740,993,123,456,789.01"));
          assert.ok(result.stdout.includes(TRANSACTION.occurredAt));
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
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(returned));
        },
      },
    );
  });
test("transaction-void: locale-specific exact money retains original offset regardless of host timezone", () =>
  fixture(async ({ run }) => {
    const result = await run(["--yes"], { LC_ALL: "de_DE.UTF-8", TZ: "Pacific/Kiritimati" });
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes("-9.007.199.254.740.993.123.456.789,01 $"));
    assert.ok(result.stdout.includes(TRANSACTION.occurredAt));
  }));
for (const [status, exit] of [
  [401, 3],
  [403, 6],
  [404, 7],
  [409, 8],
  [412, 8],
  [422, 8],
  [429, 9],
  [503, 10],
])
  test(`transaction-void: HTTP ${status} maps to ${exit}, one attempt despite Retry-After`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--idempotency-key", KEY]);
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
              traceId: "void-test",
              requiredScope: "transactions:write",
            }),
          );
        },
      },
    ));
for (const [label, status, body, contentType] of [
  ["malformed JSON", 200, "{", "application/json"],
  ["empty", 200, "", "application/json"],
  ["204", 204, "", "application/json"],
  ["nonJSON", 200, "no", "text/plain"],
  ["wrapped", 200, JSON.stringify({ transaction: TRANSACTION }), "application/json"],
  ["invalid schema", 200, JSON.stringify({ ...TRANSACTION, version: 0 }), "application/json"],
])
  test(`transaction-void: ${label} response fails without retry`, () =>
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
for (const status of [201, 202])
  test(`transaction-void: valid Transaction ${status} retains generic 2xx success policy`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        assert.equal(result.status, 0);
        assert.deepEqual(JSON.parse(result.stdout), TRANSACTION);
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(TRANSACTION));
        },
      },
    ));
test("transaction-void: socket drop after complete body is one uncertain attempt", () =>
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
test("transaction-void: server-confirmed arrival before timeout, no second attempt", () =>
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
test("transaction-void: deliberate same-key invocations are two fake POSTs, not backend replay proof", () =>
  fixture(async ({ run, requests }) => {
    const args = ["--yes", "--idempotency-key", KEY, "--if-match", '"version-1"'];
    assert.equal((await run(args)).status, 0);
    assert.equal((await run(args)).status, 0);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].body, requests[1].body);
    assert.ok(
      requests.every(
        (request) =>
          request.method === "POST" &&
          request.path === ROUTE &&
          request.headers["idempotency-key"] === KEY &&
          request.headers["if-match"] === '"version-1"',
      ),
    );
  }));

// Injected-stream consent primitives only; these are not full-command native PTY evidence.
for (const answer of ["yes", "no", "EOF", "SIGINT"])
  test(`transaction-void consent primitive: ${answer} controls callback`, async () => {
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
test("transaction-void consent primitive: failed preview permits zero callbacks", async () => {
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
test("transaction-void: fixture excludes only known root probe, retains authenticated traffic/mutations/routes", () =>
  fixture(async ({ apiUrl, requests, rootProbes }) => {
    const shapes = [
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1", authorization: `Bearer ${TOKEN}` } },
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1", "x-workspace-id": WORKSPACE } },
      { method: "POST", headers: { "user-agent": "Go-http-client/1.1" }, body: "{" },
      { method: "POST", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "DELETE", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "GET", path: ROUTE, headers: { "user-agent": "Go-http-client/1.1" } },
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
