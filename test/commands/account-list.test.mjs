import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const TOKEN = `svt_${"a".repeat(43)}`;
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const OVERRIDE = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const ACCOUNT = {
  id: "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  name: "Everyday",
  type: "checking",
  currency: "COP",
  status: "active",
  includeInNetWorth: true,
  createdAt: "2026-01-15T00:00:00.000Z",
  updatedAt: "2026-02-20T00:00:00.000Z",
  version: 1,
};
const SECOND = { ...ACCOUNT, id: OVERRIDE, name: "Savings", type: "savings" };
const terminal = (items = [ACCOUNT]) => ({ items, pageInfo: { hasNextPage: false } });

// Local handler keeps this slice independent of the shared fake API surfaces.
async function fixture(
  fn,
  { reply = () => terminal(), config = { workspace_id: WORKSPACE }, credential = true, isolateRootProbes = false } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "savia-account-list-"));
  const requests = [];
  const rootProbes = [];
  const api = await startFakeApi((req, res) => {
    // Observed local Go probes are not CLI pages. Keep this exclusion opt-in,
    // unauthenticated, GET-only and exact-path; never exclude a mutation.
    if (
      isolateRootProbes &&
      req.method === "GET" &&
      req.url === "/" &&
      req.headers["user-agent"] === "Go-http-client/1.1" &&
      req.headers.authorization === undefined &&
      req.headers["x-workspace-id"] === undefined
    ) {
      rootProbes.push({ method: req.method, url: req.url });
      res.writeHead(404);
      res.end();
      return;
    }
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    const response = reply(requests.length, req);
    res.writeHead(response.status ?? 200, {
      "content-type": response.status ? "application/problem+json" : "application/json",
    });
    res.end(JSON.stringify(Object.hasOwn(response, "body") ? response.body : response));
  });
  try {
    writeFileSync(join(dir, "config.json"), JSON.stringify(config), { mode: 0o600 });
    if (credential) {
      writeFileSync(
        join(dir, "credentials.json"),
        JSON.stringify({
          [api.baseUrl]: { token: TOKEN, expiresAt: "2999-01-01T00:00:00.000Z", scopes: ["accounts:read"] },
        }),
        { mode: 0o600 },
      );
    }
    const run = (args = [], env = {}) =>
      runCliAsync(["account", "list", ...args], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: api.baseUrl,
        SAVIA_CREDENTIAL_STORE: "file",
        SAVIA_TOKEN: undefined,
        NODE_OPTIONS: `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`,
        ...env,
      });
    await fn({ run, requests, rootProbes, dir, apiUrl: api.baseUrl });
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("account-list: authenticated workspace GET and default table without balance", () =>
  fixture(async ({ run, requests }) => {
    const result = await run();
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^ID\s+NAME\s+TYPE\s+CURRENCY\s+STATUS\s+NET WORTH\n/);
    assert.match(result.stdout, /Everyday\s+checking\s+COP\s+active\s+true/);
    assert.doesNotMatch(result.stdout, /balance/i);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, "/v1/accounts?limit=50");
    assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(requests[0].headers["x-workspace-id"], WORKSPACE);
    assert.equal(requests[0].headers["idempotency-key"], undefined);
  }));

test("account-list: workspace override does not persist and opaque cursor/status/limit are preserved", () =>
  fixture(async ({ run, requests, dir }) => {
    const before = readFileSync(join(dir, "config.json"), "utf8");
    const cursor = "opaque+/= ?&";
    const result = await run([
      "--workspace",
      OVERRIDE,
      "--cursor",
      cursor,
      "--limit",
      "200",
      "--status",
      "closed",
      "--quiet",
    ]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${ACCOUNT.id}\n`);
    assert.equal(requests.length, 1);
    const url = new URL(requests[0].url, "http://localhost");
    assert.equal(url.pathname, "/v1/accounts");
    assert.equal(url.searchParams.get("cursor"), cursor);
    assert.equal(url.searchParams.get("limit"), "200");
    assert.equal(url.searchParams.get("status"), "closed");
    assert.equal(requests[0].headers["x-workspace-id"], OVERRIDE);
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), before);
  }));

for (const nextCursor of [undefined, null]) {
  test(`account-list: raw JSON response with terminal nextCursor ${nextCursor}`, () => {
    const page = terminal([
      {
        ...ACCOUNT,
        institution: null,
        description: "Unformatted",
        maskedNumber: "1234",
        colorToken: null,
        icon: "bank",
      },
    ]);
    if (nextCursor !== undefined) page.pageInfo.nextCursor = nextCursor;
    return fixture(
      async ({ run }) => {
        const result = await run(["--output", "json"]);
        assert.equal(result.status, 0);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), page);
      },
      { reply: () => page },
    );
  });
}

test("account-list: config output and CSV quoting, quiet overrides output", () =>
  fixture(
    async ({ run }) => {
      const csv = await run();
      assert.equal(csv.status, 0);
      assert.equal(
        csv.stdout,
        `ID,NAME,TYPE,CURRENCY,STATUS,NET WORTH\n${ACCOUNT.id},"Daily, ""cash""",checking,COP,active,true\n`,
      );
      const quiet = await run(["--output", "json", "--quiet"]);
      assert.equal(quiet.status, 0);
      assert.equal(quiet.stdout, `${ACCOUNT.id}\n`);
    },
    {
      config: { workspace_id: WORKSPACE, output: "csv" },
      reply: () => terminal([{ ...ACCOUNT, name: 'Daily, "cash"' }]),
    },
  ));

test("account-list: single page prints next cursor to stderr and keeps JSON pageInfo", () => {
  const page = { items: [ACCOUNT], pageInfo: { hasNextPage: true, nextCursor: "next+/=" } };
  return fixture(
    async ({ run, requests }) => {
      const result = await run(["--output", "json", "--limit", "1"]);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout), page);
      assert.equal(result.stderr, "next cursor: next+/=\n");
      assert.equal(requests.length, 1);
    },
    { reply: () => page },
  );
});

test("account-list: --all collects pages, retains filters and renders combined JSON", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run([
        "--all",
        "--cursor",
        "start",
        "--limit",
        "1",
        "--status",
        "archived",
        "--output",
        "json",
      ]);
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), terminal([ACCOUNT, SECOND]));
      assert.equal(requests.length, 2);
      for (const [index, request] of requests.entries()) {
        const query = new URL(request.url, "http://localhost").searchParams;
        assert.equal(query.get("cursor"), index === 0 ? "start" : "next+/=");
        assert.equal(query.get("limit"), "1");
        assert.equal(query.get("status"), "archived");
        assert.equal(request.headers["x-workspace-id"], WORKSPACE);
        assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
      }
    },
    {
      reply: (count) =>
        count === 1 ? { items: [ACCOUNT], pageInfo: { hasNextPage: true, nextCursor: "next+/=" } } : terminal([SECOND]),
    },
  ));

test("account-list: --all quiet emits IDs from every page", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--all", "--quiet", "--status=active", "--limit=1"]);
      assert.equal(result.status, 0);
      assert.equal(result.stdout, `${ACCOUNT.id}\n${SECOND.id}\n`);
      assert.equal(result.stderr, "");
      assert.equal(requests.length, 2);
      assert.equal(new URL(requests[1].url, "http://localhost").searchParams.get("status"), "active");
    },
    {
      reply: (count) =>
        count === 1 ? { items: [ACCOUNT], pageInfo: { hasNextPage: true, nextCursor: "second" } } : terminal([SECOND]),
    },
  ));

test("account-list: a malformed later page emits no partial --all output", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--all", "--quiet"]);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /unexpected account page/);
      assert.equal(requests.length, 2);
    },
    {
      reply: (count) =>
        count === 1
          ? { items: [ACCOUNT], pageInfo: { hasNextPage: true, nextCursor: "second" } }
          : terminal([{ ...SECOND, type: "unknown" }]),
    },
  ));

test("account-list: empty page succeeds with header or empty quiet output", () =>
  fixture(
    async ({ run }) => {
      const quiet = await run(["--quiet"]);
      assert.equal(quiet.status, 0);
      assert.equal(quiet.stdout, "");
      const table = await run();
      assert.equal(table.status, 0);
      assert.match(table.stdout, /^ID\s+NAME\s+TYPE\s+CURRENCY\s+STATUS\s+NET WORTH\n$/);
    },
    { reply: () => terminal([]) },
  ));

for (const [args, message] of [
  [["--bogus"], /unknown flag/],
  [["extra"], /unexpected argument/],
  [["--limit"], /requires a value/],
  [["--status", "pending"], /--status/],
  [["--workspace", "not-a-uuid"], /--workspace/],
  [["--output", "yaml"], /--output/],
  [["--yes"], /unknown flag/],
  [["--all=false"], /unknown flag/],
  ...["0", "201", "-1", "1.5", "abc", "1e2", ""].map((value) => [["--limit", value], /--limit/]),
]) {
  test(`account-list: invalid ${JSON.stringify(args)} makes zero requests`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(args);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, message);
      assert.equal(requests.length, 0);
    }));
}

test("account-list: missing workspace fails before any request", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run();
      assert.equal(result.status, 1);
      assert.match(result.stderr, /no active workspace/);
      assert.equal(requests.length, 0);
    },
    { config: {} },
  ));

test("account-list: explicit workspace works without active config", () =>
  fixture(
    async ({ run, requests, dir }) => {
      const result = await run(["--workspace", OVERRIDE, "--quiet"]);
      assert.equal(result.status, 0);
      assert.equal(requests[0].headers["x-workspace-id"], OVERRIDE);
      assert.deepEqual(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")), {});
    },
    { config: {} },
  ));

test("account-list: absent, expired and invalid auth make zero requests", () =>
  fixture(
    async ({ run, requests, dir, apiUrl }) => {
      const absent = await run();
      assert.equal(absent.status, 3);
      assert.match(absent.stderr, /not logged in/);
      const invalid = await run([], { SAVIA_TOKEN: "invalid" });
      assert.notEqual(invalid.status, 0);
      assert.doesNotMatch(invalid.stderr, /invalid invocation/);
      assert.equal(requests.length, 0);
      writeFileSync(
        join(dir, "credentials.json"),
        JSON.stringify({
          [apiUrl]: { token: TOKEN, expiresAt: "2000-01-01T00:00:00.000Z", scopes: ["accounts:read"] },
        }),
        { mode: 0o600 },
      );
      const expired = await run();
      assert.equal(expired.status, 3);
      assert.match(expired.stderr, /expired/);
      assert.equal(requests.length, 0);
    },
    { credential: false },
  ));

for (const cursor of [undefined, null, "", "   "]) {
  for (const all of [false, true]) {
    test(`account-list: hasNextPage without usable cursor ${JSON.stringify(cursor)}, all=${all}`, () =>
      fixture(
        async ({ run, requests }) => {
          const result = await run(all ? ["--all"] : []);
          assert.equal(result.status, 1);
          assert.equal(result.stdout, "");
          assert.match(result.stderr, /hasNextPage.*cursor/i);
          assert.equal(requests.length, 1);
        },
        { reply: () => ({ items: [ACCOUNT], pageInfo: { hasNextPage: true, nextCursor: cursor } }) },
      ));
  }
}

for (const [label, body] of [
  ["non-object", null],
  ["missing items", { pageInfo: { hasNextPage: false } }],
  ["bad pageInfo", { items: [], pageInfo: { hasNextPage: "false" } }],
  ["numeric cursor", { items: [], pageInfo: { hasNextPage: false, nextCursor: 1 } }],
  ["unknown pageInfo", { items: [], pageInfo: { hasNextPage: false, extra: true } }],
  ...Object.keys(ACCOUNT).map((key) => {
    const incomplete = { ...ACCOUNT };
    delete incomplete[key];
    return [`missing ${key}`, terminal([incomplete])];
  }),
  ...[
    { type: "unknown" },
    { status: "pending" },
    { currency: "usd" },
    { id: "bad" },
    { includeInNetWorth: "yes" },
    { version: 0 },
    { version: 1.5 },
    { name: "" },
    { createdAt: "not-a-date" },
    { institution: 123 },
    { institution: "a".repeat(121) },
    { maskedNumber: "a".repeat(33) },
    { description: "a".repeat(501) },
    { colorToken: 123 },
    { icon: false },
    { updatedAt: "2026-01-01" },
    { name: "a".repeat(121) },
    { balance: 100 },
  ].map((fields) => [JSON.stringify(fields), terminal([{ ...ACCOUNT, ...fields }])]),
]) {
  test(`account-list: rejects malformed response ${label}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--output", "json"]);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected account page/);
        assert.equal(requests.length, 1);
      },
      { reply: () => ({ body }) },
    ));
}

for (const status of [401, 403, 422, 429, 500]) {
  test(`account-list: maps API ${status} and displays required scope`, () =>
    fixture(
      async ({ run }) => {
        const result = await run();
        assert.equal(result.status, { 401: 3, 403: 6, 422: 8, 429: 9, 500: 10 }[status]);
        assert.equal(result.stdout, "");
        if (status === 403) assert.match(result.stderr, /accounts:read/);
        assert.doesNotMatch(result.stderr, new RegExp(TOKEN));
      },
      {
        reply: () => ({
          status,
          body: {
            type: "about:blank",
            title: "Denied",
            status,
            code: "forbidden",
            traceId: "account-test",
            requiredScope: "accounts:read",
          },
        }),
      },
    ));
}

test("account-list: root-probe isolation retains mutations and every CLI-like request", () =>
  fixture(
    async ({ requests, rootProbes, apiUrl }) => {
      const retained = [
        { method: "POST", path: "/", headers: { "user-agent": "Go-http-client/1.1" } },
        { method: "GET", path: "/", headers: { "user-agent": "savia-cli/test" } },
        { method: "GET", path: "/", headers: { "user-agent": "Go-http-client/1.1", authorization: `Bearer ${TOKEN}` } },
        { method: "GET", path: "/", headers: { "user-agent": "Go-http-client/1.1", "x-workspace-id": WORKSPACE } },
        { method: "GET", path: "/v1/accounts", headers: { "user-agent": "Go-http-client/1.1" } },
      ];
      for (const request of retained) {
        const response = await fetch(`${apiUrl}${request.path}`, { method: request.method, headers: request.headers });
        assert.equal(response.status, 200);
        await response.text();
      }
      assert.deepEqual(
        requests.map(({ method, url }) => ({ method, url })),
        retained.map(({ method, path }) => ({ method, url: path })),
      );
      // Extra environmental GET probes may arrive, but none of these five requests are excluded.
      assert.ok(rootProbes.every((probe) => probe.method === "GET" && probe.url === "/"));
    },
    { isolateRootProbes: true },
  ));

test("account-list: --all caps a non-converging API at 1000 account requests despite unrelated root probes", () =>
  fixture(
    async ({ run, requests, rootProbes, apiUrl }) => {
      const probes = [];
      for (let n = 0; n < 2; n++) {
        const response = await fetch(`${apiUrl}/`, { headers: { "user-agent": "Go-http-client/1.1" } });
        probes.push(response.status);
        await response.text();
      }
      const result = await run(["--all", "--quiet"]);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /maximum of 1000 pages/);
      const counts = new Map();
      for (const request of requests) counts.set(request.url, (counts.get(request.url) ?? 0) + 1);
      assert.equal(requests.length, 1000);
      assert.equal(counts.size, 1000);
      assert.deepEqual(probes, [404, 404]);
      assert.ok(rootProbes.length >= 2);
      assert.ok(requests.every((request) => request.method === "GET" && request.url.startsWith("/v1/accounts?")));
      const urls = requests.map((request) => new URL(request.url, apiUrl));
      assert.equal(urls[0].searchParams.get("cursor"), null);
      for (let n = 1; n < urls.length; n++) assert.equal(urls[n].searchParams.get("cursor"), `cursor-${n}`);
    },
    {
      isolateRootProbes: true,
      reply: (count) => ({ items: [], pageInfo: { hasNextPage: true, nextCursor: `cursor-${count}` } }),
    },
  ));
