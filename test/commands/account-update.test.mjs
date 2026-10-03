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
const INPUT = {
  name: "Renamed",
  institution: null,
  maskedNumber: null,
  description: null,
  includeInNetWorth: false,
  status: "archived",
};
const ACCOUNT = {
  id: ID,
  name: "Renamed",
  type: "checking",
  currency: "COP",
  status: "archived",
  includeInNetWorth: false,
  institution: null,
  maskedNumber: null,
  description: null,
  createdAt: "2026-01-15T00:00:00Z",
  updatedAt: "2026-01-16T00:00:00Z",
  version: 2,
};
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;

async function fixture(
  fn,
  { input = INPUT, raw, config = { workspace_id: WORKSPACE }, credential = "valid", reply } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-update-"));
  const requests = [];
  let preview = "";
  const api = await startFakeApi(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    // Reuse only the precisely observed fixture probe exclusion; never hide writes.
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
    const path = join(dir, "input.json");
    writeFileSync(path, raw ?? JSON.stringify(input));
    const env = {
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: api.baseUrl,
      SAVIA_CREDENTIAL_STORE: "file",
      SAVIA_TOKEN: undefined,
      SAVIA_API_TIMEOUT_MS: undefined,
      NODE_OPTIONS: SENTINEL,
    };
    const argsFor = (args) => ["account", "update", ID, "--input", path, ...args];
    const run = (args = [], overrides = {}) => runCliAsync(argsFor(args), { ...env, ...overrides });
    const invoke = (args) => runCliAsync(["account", "update", ...args], env);
    const live = (args) =>
      new Promise((resolve, reject) => {
        const child = spawnCli(argsFor(args), env);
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
    await fn({ run, invoke, live, requests, path, dir });
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("update: exact single PATCH, nullable metadata/false, raw Account, no GET/key, preview before write", () =>
  fixture(async ({ live, requests, dir }) => {
    const before = readFileSync(join(dir, "config.json"), "utf8");
    const result = await live(["--yes", "--if-match", 'W/"version-1"', "--workspace", ID, "--output", "json"]);
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), ACCOUNT);
    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.method, "PATCH");
    assert.equal(request.path, `/v1/accounts/${ID}`);
    assert.deepEqual(JSON.parse(request.body), INPUT);
    assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(request.headers["x-workspace-id"], ID);
    assert.equal(request.headers["if-match"], 'W/"version-1"');
    assert.equal(request.headers["idempotency-key"], undefined);
    assert.equal(request.headers["content-type"], "application/json");
    assert.ok(request.preview.includes(`PATCH /v1/accounts/${ID}`));
    assert.ok(request.preview.includes(ID));
    assert.ok(request.preview.includes('"institution": null'));
    assert.doesNotMatch(result.stderr, /Idempotency-Key|undefined/);
    assert.ok(!result.stderr.includes(TOKEN));
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), before);
  }));
for (const [label, input] of [
  ["name minimum", { name: "x" }],
  ["Unicode name maximum", { name: "😀".repeat(120) }],
  ["nullable", { institution: null, maskedNumber: null, description: null }],
  ["text maxima", { institution: "😀".repeat(120), maskedNumber: "😀".repeat(32), description: "😀".repeat(500) }],
  ["empty optional text", { institution: "", maskedNumber: "", description: "" }],
  ["active", { status: "active" }],
  ["archived", { status: "archived" }],
  ["false", { includeInNetWorth: false }],
  ["true", { includeInNetWorth: true }],
])
  test(`update: accepts ${label} unchanged, no optional header`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 0);
        assert.match(result.stdout, /^ID\s+NAME/);
        assert.deepEqual(JSON.parse(requests[0].body), input);
        assert.equal(requests[0].headers["if-match"], undefined);
        assert.equal(requests[0].headers["idempotency-key"], undefined);
      },
      { input },
    ));

test("update: configured CSV, override JSON, quiet, escaped preview", () =>
  fixture(
    async ({ run }) => {
      const csv = await run(["--yes"]);
      assert.equal(csv.status, 0);
      assert.match(csv.stdout, /^ID,NAME,TYPE,CURRENCY,STATUS,NET WORTH\n/);
      assert.ok(!csv.stderr.includes("\u001b"));
      assert.ok(!csv.stderr.includes("\u202e"));
      assert.ok(csv.stderr.includes("\\u001b"));
      const json = await run(["--yes", "--output", "json"]);
      assert.deepEqual(JSON.parse(json.stdout), ACCOUNT);
      const quiet = await run(["--yes", "--output", "json", "--quiet"]);
      assert.equal(quiet.stdout, `${ID}\n`);
      assert.match(quiet.stderr, /PATCH/);
    },
    { config: { workspace_id: WORKSPACE, output: "csv" }, input: { name: "Safe\u001b[2J\n\u202ename" } },
  ));
test("update: nonTTY without --yes previews then sends zero requests", () =>
  fixture(async ({ run, requests }) => {
    const result = await run();
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--yes/);
    assert.match(result.stderr, /PATCH/);
    assert.equal(requests.length, 0);
  }));
for (const input of [
  null,
  [],
  true,
  "text",
  {},
  { name: "" },
  { name: null },
  { name: "😀".repeat(121) },
  { institution: 1 },
  { institution: "x".repeat(121) },
  { maskedNumber: "x".repeat(33) },
  { description: "x".repeat(501) },
  { includeInNetWorth: null },
  { includeInNetWorth: "false" },
  { status: "closed" },
  { status: "pending" },
  { status: null },
  ...["type", "currency", "openingBalance", "colorToken", "icon", "id", "unknown"].map((key) => ({
    [key]: "forbidden",
  })),
]) {
  test(`update: rejects schema ${JSON.stringify(input)} before any request`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 2);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /--input/);
        assert.doesNotMatch(result.stderr, /invalid invocation|forbidden/);
        assert.equal(requests.length, 0);
      },
      { input },
    ));
}
for (const raw of ['{"secret-content":', " ".repeat(65537), Buffer.from([0xff])]) {
  test(`update: file JSON/size/UTF8 error is content-free (${raw.length})`, () =>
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
for (const args of [
  [],
  ["bad-id"],
  [ID],
  [ID, "--input"],
  [ID, "extra", "--input", "unused"],
  [ID, "--input", "unused", "--idempotency-key", ID],
]) {
  test(`update: invalid invocation ${JSON.stringify(args)} sends zero requests`, () =>
    fixture(async ({ invoke, requests }) => {
      const result = await invoke(args);
      assert.equal(result.status, 2);
      assert.doesNotMatch(result.stderr, /invalid invocation/);
      assert.equal(requests.length, 0);
    }));
}
for (const args of [
  ["--unknown"],
  ["--workspace", "bad"],
  ["--output", "bad"],
  ["--yes=false"],
  ["--if-match"],
  ...["", " ", "a\rb", "a\nb", "a\u007fb", "😀", "\u0100"].map((etag) => ["--if-match", etag]),
]) {
  test(`update: invalid flags ${JSON.stringify(args)} sends zero requests`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes", ...args]);
      assert.equal(result.status, 2);
      assert.doesNotMatch(result.stderr, /invalid invocation/);
      assert.equal(requests.length, 0);
    }));
}
for (const etag of ['"version-1"', 'W/"version-1"', "*", "unquoted", "café", "a\tb"]) {
  test(`update: transportable If-Match ${JSON.stringify(etag)} is preserved`, () =>
    fixture(async ({ run, requests }) => {
      assert.equal((await run(["--yes", "--if-match", etag])).status, 0);
      assert.equal(requests[0].headers["if-match"], etag);
    }));
}
for (const [label, options, overrides, exit] of [
  ["missing workspace", { config: {} }, {}, 1],
  ["absent auth", { credential: "absent" }, {}, 3],
  ["expired auth", { credential: "expired" }, {}, 3],
  ["invalid token", {}, { SAVIA_TOKEN: "secret-invalid-token" }, 1],
  ["unavailable keychain", {}, { SAVIA_CREDENTIAL_STORE: "keychain", PATH: "" }, 1],
  ["invalid timeout", {}, { SAVIA_API_TIMEOUT_MS: "0" }, 1],
])
  test(`update: ${label} preflight sends zero requests`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--yes"], overrides);
      assert.equal(result.status, exit);
      assert.equal(requests.length, 0);
      assert.ok(!result.stderr.includes("secret-invalid-token"));
    }, options));
test("update: missing file and directory input send zero requests", () =>
  fixture(async ({ run, requests, dir }) => {
    for (const path of [join(dir, "missing"), dir]) {
      const result = await run(["--yes", "--input", path]);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /--input/);
    }
    assert.equal(requests.length, 0);
  }));
for (const [status, exit] of [
  [401, 3],
  [403, 6],
  [404, 7],
  [412, 8],
  [422, 8],
  [429, 9],
  [503, 10],
]) {
  test(`update: HTTP ${status} mapping, Retry-After never triggers retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, exit);
        assert.equal(result.stdout, "");
        assert.equal(requests.length, 1);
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
}
for (const [label, reply] of [
  ["socket drop", (req) => req.socket.destroy()],
  [
    "empty JSON",
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end();
    },
  ],
  [
    "malformed JSON",
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{");
    },
  ],
  [
    "invalid Account",
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...ACCOUNT, version: 0 }));
    },
  ],
  [
    "envelope",
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ account: ACCOUNT }));
    },
  ],
])
  test(`update: ${label} fails after exactly one attempt`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--yes"]);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.equal(requests.length, 1);
      },
      { reply },
    ));
test("update: retains generic 2xx policy when a valid Account is returned", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes", "--output", "json"]);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout), ACCOUNT);
      assert.equal(requests.length, 1);
    },
    {
      reply: (_req, res) => {
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify(ACCOUNT));
      },
    },
  ));

test("update: controlled timeout never retries", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--yes"], { SAVIA_API_TIMEOUT_MS: "150" });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /timed out/);
      assert.equal(requests.length, 1);
    },
    { reply: () => {} },
  ));
