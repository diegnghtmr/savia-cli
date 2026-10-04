import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const TOKEN = `svt_${"a".repeat(43)}`;
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const SECOND = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const TRANSACTION = {
  id: "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  accountId: WORKSPACE,
  type: "expense",
  status: "confirmed",
  amount: { amountMinor: "-0001234", currency: "USD" },
  occurredAt: "2026-01-15T23:45:01.123-05:00",
  createdAt: "2026-01-16T04:45:01Z",
  updatedAt: "2026-01-16T04:45:01+00:00",
  version: 1,
};
const converted = {
  original: { amountMinor: "900719925474099312345678901", currency: "COP" },
  converted: { amountMinor: "-0001", currency: "USD" },
  rate: "-000.123456789012345678901",
  rateDate: "2024-02-29",
  rateSource: "",
};
const rich = {
  ...TRANSACTION,
  categoryId: null,
  payeeId: SECOND,
  receiptId: null,
  reconciliationId: SECOND,
  description: "😀".repeat(500),
  notes: "😀".repeat(2000),
  tagIds: [WORKSPACE, SECOND],
  source: "import",
  baseCurrencyAmount: converted,
  splits: [{ amount: TRANSACTION.amount, categoryId: SECOND, notes: null, tagIds: [WORKSPACE] }],
};
const terminal = (items = [TRANSACTION]) => ({ items, pageInfo: { hasNextPage: false } });

async function fixture(fn, { reply = () => terminal(), config = { workspace_id: WORKSPACE }, credential = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "savia-transaction-list-"));
  const requests = [];
  const rootProbes = [];
  const api = await startFakeApi((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      // Only the previously observed empty, unauthenticated Go root GET is excluded.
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
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const response = reply(requests.length, req);
      if (response.drop) {
        req.socket.destroy();
        return;
      }
      if (response.hang) return;
      res.writeHead(response.status ?? 200, {
        "content-type": response.contentType ?? (response.status ? "application/problem+json" : "application/json"),
        ...response.headers,
      });
      res.end(response.raw ?? JSON.stringify(Object.hasOwn(response, "body") ? response.body : response));
    });
  });
  try {
    writeFileSync(join(dir, "config.json"), JSON.stringify(config), { mode: 0o600 });
    if (credential)
      writeFileSync(
        join(dir, "credentials.json"),
        JSON.stringify({
          [api.baseUrl]: { token: TOKEN, expiresAt: "2999-01-01T00:00:00Z", scopes: ["transactions:read"] },
        }),
        { mode: 0o600 },
      );
    const run = (args = [], env = {}) =>
      runCliAsync(["transaction", "list", ...args], {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: api.baseUrl,
        SAVIA_CREDENTIAL_STORE: "file",
        SAVIA_TOKEN: undefined,
        NODE_OPTIONS: `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`,
        LC_ALL: "en_US.UTF-8",
        ...env,
      });
    await fn({ run, requests, rootProbes, dir, apiUrl: api.baseUrl });
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("transaction-list: exactly one authenticated, bodyless workspace GET, default limit/table", () =>
  fixture(async ({ run, requests }) => {
    const result = await run();
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^ID\s+TYPE\s+STATUS\s+ACCOUNT ID\s+AMOUNT\s+OCCURRED AT\s+DESCRIPTION\n/);
    assert.ok(result.stdout.includes("-$12.34"));
    assert.ok(result.stdout.includes(TRANSACTION.occurredAt));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "GET");
    assert.equal(requests[0].url, "/v1/transactions?limit=50");
    assert.equal(requests[0].body, "");
    assert.equal(requests[0].headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(requests[0].headers["x-workspace-id"], WORKSPACE);
    assert.equal(requests[0].headers["idempotency-key"], undefined);
    assert.equal(requests[0].headers["content-type"], undefined);
  }));

const filters = [
  "--account-id",
  WORKSPACE,
  "--category-id",
  SECOND,
  "--from",
  "2026-12-31",
  "--to",
  "2024-02-29",
  "--status",
  "voided",
  "--query",
  "café 😀 +/&=?",
];
const expectedFilters = {
  accountId: WORKSPACE,
  categoryId: SECOND,
  from: "2026-12-31",
  to: "2024-02-29",
  status: "voided",
  query: "café 😀 +/&=?",
};

test("transaction-list: exact encoded filters, opaque cursor and nonpersistent workspace override", () =>
  fixture(async ({ run, requests, dir }) => {
    const before = readFileSync(join(dir, "config.json"), "utf8");
    const result = await run([
      ...filters,
      "--cursor",
      "opaque+/= ?&",
      "--limit",
      "200",
      "--workspace",
      SECOND,
      "--quiet",
    ]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, `${TRANSACTION.id}\n`);
    assert.equal(requests.length, 1);
    const query = new URLSearchParams({ limit: "200", cursor: "opaque+/= ?&", ...expectedFilters });
    assert.equal(requests[0].url, `/v1/transactions?${query}`);
    assert.equal(requests[0].headers["x-workspace-id"], SECOND);
    assert.equal(readFileSync(join(dir, "config.json"), "utf8"), before);
  }));

for (const nextCursor of [undefined, null]) {
  test(`transaction-list: raw nested JSON and envelope extras, terminal cursor ${nextCursor}`, () => {
    const page = { ...terminal([rich]), extra: { arbitrary: "preserved" } };
    if (nextCursor !== undefined) page.pageInfo.nextCursor = nextCursor;
    return fixture(
      async ({ run }) => {
        const result = await run(["--output", "json"]);
        assert.equal(result.status, 0);
        assert.deepEqual(JSON.parse(result.stdout), page);
        assert.equal(result.stderr, "");
      },
      { reply: () => page },
    );
  });
}

test("transaction-list: single page prints cursor without following it", () => {
  const page = { items: [TRANSACTION], pageInfo: { hasNextPage: true, nextCursor: "next+/=" }, extra: 1 };
  return fixture(
    async ({ run, requests }) => {
      const result = await run(["--output", "json"]);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout), page);
      assert.equal(result.stderr, "next cursor: next+/=\n");
      assert.equal(requests.length, 1);
    },
    { reply: () => page },
  );
});

for (const output of ["json", "csv", "table", "quiet"]) {
  test(`transaction-list: --all ${output} retains every filter and final raw metadata`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run([
          "--all",
          ...filters,
          "--cursor",
          "start",
          "--limit=1",
          ...(output === "quiet" ? ["--quiet"] : ["--output", output]),
        ]);
        assert.equal(result.status, 0);
        assert.equal(result.stderr, "");
        if (output === "json")
          assert.deepEqual(JSON.parse(result.stdout), {
            ...terminal([rich, { ...TRANSACTION, id: SECOND }]),
            extra: "final",
          });
        else if (output === "quiet") assert.equal(result.stdout, `${TRANSACTION.id}\n${SECOND}\n`);
        else {
          assert.ok(result.stdout.includes(TRANSACTION.id));
          assert.ok(result.stdout.includes(SECOND));
        }
        assert.equal(requests.length, 2);
        for (const [index, request] of requests.entries()) {
          const params = new URL(request.url, "http://localhost").searchParams;
          assert.deepEqual(Object.fromEntries(params), {
            limit: "1",
            cursor: index === 0 ? "start" : "next+/=",
            ...expectedFilters,
          });
          assert.equal(request.method, "GET");
          assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
          assert.equal(request.headers["x-workspace-id"], WORKSPACE);
        }
      },
      {
        reply: (n) =>
          n === 1
            ? { items: [rich], pageInfo: { hasNextPage: true, nextCursor: "next+/=" }, extra: "first" }
            : { ...terminal([{ ...TRANSACTION, id: SECOND }]), extra: "final" },
      },
    ));
}

test("transaction-list: config CSV, output override, controls escaped only in rendered output", () => {
  const description = 'Daily, "cash"\n\u001b[31m\u202e';
  const row = { ...TRANSACTION, description };
  return fixture(
    async ({ run }) => {
      const csv = await run();
      assert.equal(csv.status, 0);
      assert.equal(
        csv.stdout,
        `ID,TYPE,STATUS,ACCOUNT ID,AMOUNT,OCCURRED AT,DESCRIPTION\n${row.id},expense,confirmed,${WORKSPACE},-$12.34,${row.occurredAt},"Daily, ""cash""\\u000a\\u001b[31m\\u202e"\n`,
      );
      const json = await run(["--output", "json"]);
      assert.equal(json.status, 0);
      assert.deepEqual(JSON.parse(json.stdout), terminal([row]));
      const table = await run(["--output", "table"]);
      assert.equal(table.status, 0);
      assert.ok(!table.stdout.includes("\u001b"));
      assert.ok(!table.stdout.includes("\u202e"));
      assert.equal(table.stdout.split("\n").length, 3);
      const quiet = await run(["--quiet", "--output", "json"]);
      assert.equal(quiet.status, 0);
      assert.equal(quiet.stdout, `${row.id}\n`);
    },
    { config: { workspace_id: WORKSPACE, output: "csv" }, reply: () => terminal([row]) },
  );
});

for (const [currency, amountMinor, locale, expected] of [
  ["JPY", "900719925474099312345678901", "en_US.UTF-8", "¥900,719,925,474,099,312,345,678,901"],
  ["USD", "-900719925474099312345678901", "de_DE.UTF-8", "-9.007.199.254.740.993.123.456.789,01 $"],
  ["BHD", "-0001", "en_US.UTF-8", "-BHD 0.001"],
  ["USD", "1234", "ar_EG.UTF-8", "\\u200f١٢٫٣٤ US$"],
]) {
  for (const output of ["table", "csv"])
    test(`transaction-list: lossless ${currency} ${locale} ${output}`, () =>
      fixture(
        async ({ run }) => {
          const result = await run(["--output", output], { LC_ALL: locale });
          assert.equal(result.status, 0);
          assert.ok(result.stdout.includes(expected), result.stdout);
          assert.ok(result.stdout.includes(TRANSACTION.occurredAt));
        },
        { reply: () => terminal([{ ...TRANSACTION, amount: { currency, amountMinor } }]) },
      ));
}

test("transaction-list: empty lists support all outputs", () =>
  fixture(
    async ({ run }) => {
      for (const args of [[], ["--output", "csv"], ["--output", "json"], ["--quiet"]]) {
        const result = await run(args);
        assert.equal(result.status, 0);
        if (args.includes("json")) assert.deepEqual(JSON.parse(result.stdout), terminal([]));
        else if (args.includes("--quiet")) assert.equal(result.stdout, "");
        else assert.equal(result.stdout.trim().split("\n").length, 1);
      }
    },
    { reply: () => terminal([]) },
  ));

for (const [args, message] of [
  [["--bogus"], /unknown flag/],
  [["extra"], /unexpected argument/],
  [["--limit"], /requires a value/],
  [["--status", "closed"], /--status/],
  [["--account-id", "bad"], /--account-id/],
  [["--category-id", "bad"], /--category-id/],
  [["--workspace", "bad"], /--workspace/],
  [["--output", "yaml"], /--output/],
  [["--query", "😀".repeat(201)], /--query/],
  ...["--yes", "--type", "--sort", "--timezone", "--input", "--idempotency-key", "--all=false"].map((flag) => [
    [flag],
    /unknown flag/,
  ]),
  ...["0", "201", "-1", "1.5", "1e2", "", "abc"].map((limit) => [["--limit", limit], /--limit/]),
  ...[
    "2023-02-29",
    "1900-02-29",
    "2026-04-31",
    "2026-13-01",
    "2026-00-01",
    "2026-01-00",
    "2026-1-01",
    "2026-01-01T00:00:00Z",
    "",
  ].flatMap((date) => [
    [["--from", date], /--from/],
    [["--to", date], /--to/],
  ]),
]) {
  test(`transaction-list: invalid ${JSON.stringify(args)} makes zero GETs`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(args);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, message);
      assert.ok(!result.stderr.includes("invalid invocation"));
      assert.equal(requests.length, 0);
    }));
}

for (const query of ["", "😀".repeat(200)])
  test(`transaction-list: query ${[...query].length} code points accepted unchanged`, () =>
    fixture(async ({ run, requests }) => {
      const result = await run(["--query", query, "--from", "2000-02-29", "--to", "2024-02-29", "--quiet"]);
      assert.equal(result.status, 0);
      assert.equal(new URL(requests[0].url, "http://localhost").searchParams.get("query"), query);
    }));

for (const [label, config, env, message] of [
  ["missing workspace", {}, {}, /no active workspace/],
  ["bad config", { output: "yaml" }, {}, /config/i],
  ["invalid timeout", { workspace_id: WORKSPACE }, { SAVIA_API_TIMEOUT_MS: "0" }, /timeout/i],
  ["invalid base URL", { workspace_id: WORKSPACE }, { SAVIA_API_URL: "http://example.com" }, /https|loopback/i],
  ["invalid token", { workspace_id: WORKSPACE }, { SAVIA_TOKEN: "bad" }, /token/i],
])
  test(`transaction-list: ${label} fails preflight`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run([], env);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, message);
        assert.equal(requests.length, 0);
      },
      { config },
    ));

test("transaction-list: absent and expired credentials send zero GETs", () =>
  fixture(
    async ({ run, requests, dir, apiUrl }) => {
      const absent = await run();
      assert.equal(absent.status, 3);
      assert.match(absent.stderr, /not logged in/);
      writeFileSync(
        join(dir, "credentials.json"),
        JSON.stringify({
          [apiUrl]: { token: TOKEN, expiresAt: "2000-01-01T00:00:00Z", scopes: ["transactions:read"] },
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

test("transaction-list: explicit workspace without stored workspace does not persist", () =>
  fixture(
    async ({ run, requests, dir }) => {
      const result = await run(["--workspace", SECOND, "--quiet"]);
      assert.equal(result.status, 0);
      assert.equal(requests[0].headers["x-workspace-id"], SECOND);
      assert.deepEqual(JSON.parse(readFileSync(join(dir, "config.json"), "utf8")), {});
    },
    { config: {} },
  ));

for (const cursor of [undefined, null, "", "   "])
  for (const all of [false, true]) {
    test(`transaction-list: unusable next cursor ${cursor} all=${all}`, () =>
      fixture(
        async ({ run, requests }) => {
          const result = await run(all ? ["--all"] : []);
          assert.equal(result.status, 1);
          assert.equal(result.stdout, "");
          assert.match(result.stderr, /hasNextPage.*cursor/);
          assert.equal(requests.length, 1);
        },
        { reply: () => ({ items: [TRANSACTION], pageInfo: { hasNextPage: true, nextCursor: cursor } }) },
      ));
  }

const badRows = [
  ...Object.keys(TRANSACTION).map((key) => {
    const row = { ...TRANSACTION };
    delete row[key];
    return [`missing ${key}`, row];
  }),
  ...[
    { id: "bad" },
    { accountId: null },
    { type: "transfer" },
    { status: "closed" },
    { version: 0 },
    { version: 1.5 },
    { amount: { amountMinor: 123, currency: "USD" } },
    { amount: { amountMinor: "1.23", currency: "USD" } },
    { amount: { amountMinor: "+1", currency: "USD" } },
    { amount: { amountMinor: "", currency: "USD" } },
    { amount: { currency: "USD" } },
    { amount: { amountMinor: "1", currency: "usd" } },
    { amount: { amountMinor: "1", currency: "USD", extra: 1 } },
    { occurredAt: "2026-02-30T00:00:00Z" },
    { createdAt: "2026-01-01" },
    { updatedAt: "2026-01-01T24:00:00Z" },
    { occurredAt: "2026-01-01T00:00:00+24:00" },
    { occurredAt: "2026-01-01T00:00:00" },
    { categoryId: "bad" },
    { payeeId: 1 },
    { receiptId: "bad" },
    { reconciliationId: false },
    { description: "😀".repeat(501) },
    { notes: "😀".repeat(2001) },
    { description: 1 },
    { notes: false },
    { tagIds: [WORKSPACE, WORKSPACE] },
    { tagIds: ["bad"] },
    { tagIds: null },
    { source: "other" },
    { extra: true },
    { baseCurrencyAmount: null },
    { splits: null },
    { splits: [{ categoryId: SECOND }] },
    { splits: [{ amount: TRANSACTION.amount }] },
    { splits: [{ amount: TRANSACTION.amount, categoryId: null }] },
    { splits: [{ amount: TRANSACTION.amount, categoryId: SECOND, notes: "😀".repeat(501) }] },
    { splits: [{ amount: TRANSACTION.amount, categoryId: SECOND, tagIds: [WORKSPACE, WORKSPACE] }] },
    { splits: [{ amount: { amountMinor: "1e2", currency: "USD" }, categoryId: SECOND }] },
    { splits: [{ amount: TRANSACTION.amount, categoryId: SECOND, extra: true }] },
  ].map((fields, index) => [`fields ${index}`, { ...TRANSACTION, ...fields }]),
  ...Object.keys(converted).map((key) => {
    const value = { ...converted };
    delete value[key];
    return [`converted missing ${key}`, { ...TRANSACTION, baseCurrencyAmount: value }];
  }),
  ...[
    { rate: "1e2" },
    { rate: 1 },
    { rate: ".1" },
    { rateDate: "2023-02-29" },
    { rateSource: null },
    { extra: true },
    { original: { amountMinor: "1", currency: "USD", extra: true } },
    { converted: { amountMinor: "0.1", currency: "USD" } },
  ].map((fields, index) => [
    `converted fields ${index}`,
    { ...TRANSACTION, baseCurrencyAmount: { ...converted, ...fields } },
  ]),
];
const badPages = [
  ["nonobject", null],
  ["missing items", { pageInfo: { hasNextPage: false } }],
  ["items object", { items: {}, pageInfo: { hasNextPage: false } }],
  ["missing pageInfo", { items: [] }],
  ["unknown pageInfo", { items: [], pageInfo: { hasNextPage: false, extra: true } }],
  ["numeric cursor", { items: [], pageInfo: { hasNextPage: false, nextCursor: 1 } }],
  ["boolean", { items: [], pageInfo: { hasNextPage: "false" } }],
  ...badRows.map(([label, row]) => [label, terminal([row])]),
];
for (const [label, body] of badPages)
  test(`transaction-list: rejects malformed ${label}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run(["--output", "json"]);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /unexpected transaction page/);
        assert.equal(requests.length, 1);
      },
      { reply: () => ({ body }) },
    ));

for (const [field, values] of [
  ["status", ["draft", "pending", "confirmed", "reconciled", "voided"]],
  ["type", ["income", "expense", "adjustment", "refund", "debt_payment", "fund_contribution"]],
  ["source", ["web", "mobile", "cli", "mcp", "agent", "import", "system"]],
])
  test(`transaction-list: every ${field} enum value is accepted`, () =>
    fixture(
      async ({ run }) => {
        const args = field === "status" ? ["--status", "draft", "--output", "json"] : ["--output", "json"];
        const result = await run(args);
        assert.equal(result.status, 0);
        assert.deepEqual(
          JSON.parse(result.stdout).items.map((row) => row[field]),
          values,
        );
      },
      { reply: () => terminal(values.map((value) => ({ ...TRANSACTION, [field]: value }))) },
    ));

test("transaction-list: all nullable UUIDs/text and empty optional arrays are valid", () => {
  const row = {
    ...TRANSACTION,
    categoryId: null,
    payeeId: null,
    receiptId: null,
    reconciliationId: null,
    description: null,
    notes: null,
    tagIds: [],
    splits: [],
  };
  return fixture(
    async ({ run }) => {
      const result = await run(["--output", "json"]);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout), terminal([row]));
    },
    { reply: () => terminal([row]) },
  );
});

test("transaction-list: split text boundary and no invented sum/rate restrictions", () => {
  const row = {
    ...rich,
    splits: [
      { amount: { amountMinor: "999999", currency: "JPY" }, categoryId: SECOND, notes: "😀".repeat(500), tagIds: [] },
    ],
  };
  return fixture(
    async ({ run }) => {
      const result = await run(["--output", "json"]);
      assert.equal(result.status, 0);
      assert.deepEqual(JSON.parse(result.stdout).items[0], row);
    },
    { reply: () => terminal([row]) },
  );
});

test("transaction-list: malformed later page produces no partial output", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--all", "--quiet"]);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /unexpected transaction page/);
      assert.equal(requests.length, 2);
    },
    {
      reply: (n) =>
        n === 1
          ? { items: [TRANSACTION], pageInfo: { hasNextPage: true, nextCursor: "next" } }
          : terminal([{ ...TRANSACTION, version: 0 }]),
    },
  ));

for (const [status, exit] of [
  [401, 3],
  [403, 6],
  [422, 8],
  [429, 9],
  [503, 10],
])
  test(`transaction-list: API ${status} maps to ${exit}`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run();
        assert.equal(result.status, exit);
        assert.equal(result.stdout, "");
        if (status === 403) assert.match(result.stderr, /transactions:read/);
        assert.ok(!result.stderr.includes(TOKEN));
        assert.equal(requests.length, 1);
      },
      {
        reply: () => ({
          status,
          headers: { "retry-after": "1" },
          body: {
            type: "about:blank",
            title: "Denied",
            status,
            code: "forbidden",
            traceId: "transaction-test",
            requiredScope: "transactions:read",
          },
        }),
      },
    ));

for (const [label, reply, env, message] of [
  ["socket drop", { drop: true }, {}, /could not reach/],
  ["timeout", { hang: true }, { SAVIA_API_TIMEOUT_MS: "200" }, /timed out/],
  ["non-JSON", { contentType: "text/plain", raw: "no" }, {}, /unexpected response/],
  ["malformed JSON", { raw: "{" }, {}, /unexpected response/],
])
  test(`transaction-list: ${label} emits no partial output or retry`, () =>
    fixture(
      async ({ run, requests }) => {
        const result = await run([], env);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, message);
        assert.equal(requests.length, 1);
      },
      { reply: () => reply },
    ));

test("transaction-list: --all cap is 1000 GETs with unique cursors and retained filters", () =>
  fixture(
    async ({ run, requests }) => {
      const result = await run(["--all", "--quiet", ...filters]);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /maximum of 1000 pages/);
      assert.equal(requests.length, 1000);
      assert.equal(new Set(requests.map((request) => request.url)).size, 1000);
      requests.forEach((request, index) => {
        const query = new URL(request.url, "http://localhost").searchParams;
        assert.equal(query.get("cursor"), index === 0 ? null : `cursor-${index}`);
        for (const [key, value] of Object.entries(expectedFilters)) assert.equal(query.get(key), value);
        assert.equal(request.method, "GET");
        assert.equal(request.headers.authorization, `Bearer ${TOKEN}`);
        assert.equal(request.headers["x-workspace-id"], WORKSPACE);
      });
    },
    { reply: (n) => ({ items: [], pageInfo: { hasNextPage: true, nextCursor: `cursor-${n}` } }) },
  ));

test("transaction-list: fixture isolates only the shaped empty root GET and retains authenticated requests/mutations", () =>
  fixture(async ({ requests, rootProbes, apiUrl }) => {
    const shapes = [
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1" } },
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1", authorization: `Bearer ${TOKEN}` } },
      { method: "GET", headers: { "user-agent": "Go-http-client/1.1", "x-workspace-id": WORKSPACE } },
      { method: "POST", headers: { "user-agent": "Go-http-client/1.1" }, body: "mutation" },
      { method: "GET", headers: { "user-agent": "savia-cli/test" } },
      { method: "GET", path: "/v1/transactions", headers: { "user-agent": "Go-http-client/1.1" } },
    ];
    for (const { path = "/", ...shape } of shapes) {
      const response = await fetch(`${apiUrl}${path}`, shape);
      await response.text();
    }
    assert.deepEqual(
      requests.map(({ method, headers, body }) => ({
        method,
        authorization: headers.authorization,
        workspace: headers["x-workspace-id"],
        body,
      })),
      [
        { method: "GET", authorization: `Bearer ${TOKEN}`, workspace: undefined, body: "" },
        { method: "GET", authorization: undefined, workspace: WORKSPACE, body: "" },
        { method: "POST", authorization: undefined, workspace: undefined, body: "mutation" },
        { method: "GET", authorization: undefined, workspace: undefined, body: "" },
        { method: "GET", authorization: undefined, workspace: undefined, body: "" },
      ],
    );
    assert.ok(rootProbes.length >= 1);
  }));
