import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync, spawnCli } from "../support/run-cli.mjs";

const TOKEN = `svt_${"a".repeat(43)}`;
const ID = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const ACCOUNT = {
  id: ID,
  name: "Everyday",
  type: "checking",
  currency: "COP",
  status: "closed",
  includeInNetWorth: false,
  createdAt: "2026-01-15T00:00:00Z",
  updatedAt: "2026-01-16T00:00:00Z",
  version: 2,
};

async function fixture(fn, { config = { workspace_id: WORKSPACE }, credential = "valid", reply } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "savia-close-"));
  const requests = [];
  let preview = "";
  const api = await startFakeApi(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    // Only reuse the previously proven empty-body, unauthenticated Go root probe shape.
    if (
      req.method === "GET" &&
      req.url === "/" &&
      body === "" &&
      req.headers["user-agent"] === "Go-http-client/1.1" &&
      req.headers.authorization === undefined &&
      req.headers["x-workspace-id"] === undefined
    ) {
      res.writeHead(404);
      res.end();
      return;
    }
    requests.push({ method: req.method, path: req.url, body, headers: req.headers, preview });
    if (reply) return reply(req, res, requests);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(ACCOUNT));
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
            scopes: ["accounts:write"],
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
      NODE_OPTIONS: `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`,
    };
    const run = (args = [], overrides = {}) => runCliAsync(["account", "close", ID, ...args], { ...env, ...overrides });
    const invoke = (args) => runCliAsync(["account", "close", ...args], env);
    const live = (args) =>
      new Promise((resolve, reject) => {
        const child = spawnCli(["account", "close", ID, ...args], env);
        let stdout = "";
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
          preview += chunk;
        });
        child.once("error", reject);
        child.once("close", (status) => resolve({ status, stdout, stderr: preview }));
      });
    await fn({ run, invoke, live, requests, dir });
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("close: one bodyless authenticated POST, raw Account, explicit key/If-Match, preview before write", () =>
  fixture(async ({ live, requests, dir }) => {
    const before = readFileSync(join(dir, "config.json"), "utf8");
    const result = await live([
      "--yes",
      "--idempotency-key",
      KEY,
      "--if-match",
      'W/"version-1"',
      "--workspace",
      KEY,
      "--output",
      "json",
    ]);
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), ACCOUNT);
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.method, "POST");
    assert.equal(request.path, `/v1/accounts/${ID}/close`);
    assert.equal(request.body, "");
    assert.equal(request.headers["content-type"], undefined);
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers["x-workspace-id"], KEY);
    assert.equal(request.headers["idempotency-key"], KEY);
    assert.equal(request.headers["if-match"], 'W/"version-1"');
    assert.ok(request.preview.includes(`POST /v1/accounts/${ID}/close`));
    assert.ok(request.preview.includes(`Workspace: ${KEY}`));
    assert.ok(request.preview.includes(`Idempotency-Key: ${KEY}`));
    assert.ok(request.preview.includes("Body: none"));
    assert.doesNotMatch(result.stderr, /Payload:|undefined|Bearer|authorization/i);
    assert.ok(!result.stderr.includes(TOKEN));
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), before);
  }));
test("close: generated key is UUID, exactly matches preview/header, no optional If-Match", () =>
  fixture(async ({ run, requests }) => {
    const result = await run(["--yes", "--quiet"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${ID}\n`);
    assert.equal(requests.length, 1);
    const key = requests[0].headers["idempotency-key"];
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(result.stderr.split("Idempotency-Key: ").length, 2);
    assert.ok(result.stderr.includes(`Idempotency-Key: ${key}\n`));
    assert.equal(requests[0].headers["if-match"], undefined);
  }));
for (const output of ["table", "csv", "json"])
  test(`close: configured ${output}, quiet and output override`, () =>
    fixture(
      async ({ run }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 0);
        assert.match(result.stderr, /Body: none/);
        if (output === "json") assert.deepEqual(JSON.parse(result.stdout), ACCOUNT);
        else assert.match(result.stdout, output === "csv" ? /^ID,NAME,TYPE,CURRENCY,STATUS,NET WORTH\n/ : /^ID\s+NAME/);
        const override = await run(["--yes", "--output", "json"]);
        assert.deepEqual(JSON.parse(override.stdout), ACCOUNT);
        const quiet = await run(["--yes", "--output", "json", "--quiet"]);
        assert.equal(quiet.stdout, `${ID}\n`);
        assert.match(quiet.stderr, /POST/);
      },
      { config: { workspace_id: WORKSPACE, output } },
    ));
for (const status of ["active", "archived", "closed"])
  test(`close: accepts contract-valid Account status ${status} without new restriction`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes", "--output", "json"]);
        assert.equal(result.status, 0);
        assert.deepEqual(JSON.parse(result.stdout), { ...ACCOUNT, status });
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ...ACCOUNT, status }));
        },
      },
    ));
test("close: nonTTY without --yes previews and sends zero requests", () =>
  fixture(async ({ run, requests }) => {
    const result = await run();
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--yes/);
    assert.match(result.stderr, /Body: none/);
    assert.match(result.stderr, /Idempotency-Key:/);
    assert.equal(requests.length, 0);
  }));
for (const args of [
  [],
  ["bad"],
  [ID, "extra"],
  [ID, "--input", "unused"],
  [ID, "--yes", "--idempotency-key", "bad"],
  [ID, "--idempotency-key"],
  [ID, "--workspace", "bad"],
  [ID, "--output", "bad"],
  [ID, "--unknown"],
  [ID, "--yes=false"],
  [ID, "--if-match"],
  ...["", " ", "a\rb", "a\nb", "a\u007fb", "😀", "\u0100"].map((etag) => [ID, "--yes", "--if-match", etag]),
]) {
  test(`close: invalid invocation/flags ${JSON.stringify(args)} sends zero requests`, () =>
    fixture(async ({ invoke, requests }) => {
      const result = await invoke(args);
      assert.equal(result.status, 2);
      assert.doesNotMatch(result.stderr, /invalid invocation/);
      assert.equal(requests.length, 0);
    }));
}
for (const etag of ['"one"', 'W/"one"', "*", "unquoted", "café", "a\tb"])
  test(`close: raw transportable If-Match ${JSON.stringify(etag)}`, () =>
    fixture(async ({ run, requests }) => {
      assert.equal((await run(["--yes", "--if-match", etag])).status, 0);
      assert.equal(requests[0].headers["if-match"], etag);
    }));
for (const [label, options, overrides, exit] of [
  ["missing workspace", { config: {} }, {}, 1],
  ["absent auth", { credential: "absent" }, {}, 3],
  ["expired auth", { credential: "expired" }, {}, 3],
  ["invalid token", {}, { SAVIA_TOKEN: "secret-invalid-token" }, 1],
  ["unavailable keychain", {}, { SAVIA_CREDENTIAL_STORE: "keychain", PATH: "" }, 1],
  ["invalid timeout", {}, { SAVIA_API_TIMEOUT_MS: "0" }, 1],
])
  test(`close: ${label} preflight sends zero requests`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes"], overrides);
      assert.equal(result.status, exit);
      assert.equal(requests.length, 0);
      assert.ok(!result.stderr.includes("secret-invalid-token"));
    }, options));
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
  test(`close: HTTP ${status} mapping, never retries with Retry-After`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, exit);
        assert.equal(result.stdout, "");
        assert.equal(requests.length, 1);
        assert.equal(requests[0].body, "");
        assert.ok(!result.stderr.includes(TOKEN));
        if (status === 403) assert.match(result.stderr, /accounts:write/);
        if (status === 429) assert.match(result.stderr, /retry after 2s/);
      },
      {
        reply: (_req, res) => {
          res.writeHead(status, { "content-type": "application/problem+json", "retry-after": "2" });
          res.end(
            JSON.stringify({
              type: "about:blank",
              title: "Rejected",
              status,
              code: "rejected",
              traceId: "trace",
              requiredScope: "accounts:write",
            }),
          );
        },
      },
    ));
for (const [label, status, contentType, body] of [
  ["nonJSON", 200, "text/plain", "not json"],
  ["emptyJSON", 200, "application/json", ""],
  ["malformedJSON", 200, "application/json", "{"],
  ["invalidAccount", 200, "application/json", JSON.stringify({ ...ACCOUNT, version: 0 })],
  ["envelope", 200, "application/json", JSON.stringify({ account: ACCOUNT })],
  ["204", 204, "application/json", ""],
])
  test(`close: ${label} response fails after one attempt`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.equal(requests.length, 1);
      },
      {
        reply: (_req, res) => {
          res.writeHead(status, { "content-type": contentType });
          res.end(body);
        },
      },
    ));
test("close: socket drop never retries an uncertain write", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"]);
      assert.equal(result.status, 1);
      assert.equal(requests.length, 1);
    },
    { reply: (req) => req.socket.destroy() },
  ));
test("close: controlled timeout never retries", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "500" });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /timed out/);
      assert.equal(requests.length, 1);
    },
    { reply: () => {} },
  ));
test("close: preserves generic 2xx policy with a valid Account", () =>
  fixture(
    async ({ run }) => {
      const result = await run(["--yes", "--output", "json"]);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout), ACCOUNT);
    },
    {
      reply: (_req, res) => {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify(ACCOUNT));
      },
    },
  ));
test("close: deliberate same-key retry reuses the bodyless operation", () =>
  fixture(async ({ run, requests }) => {
    for (let n = 0; n < 2; n++) assert.equal((await run(["--yes", "--idempotency-key", KEY])).status, 0);
    assert.equal(requests.length, 2);
    assert.ok(
      requests.every(
        (request) =>
          request.body === "" &&
          request.headers["idempotency-key"] === KEY &&
          request.path === `/v1/accounts/${ID}/close`,
      ),
    );
  }));
