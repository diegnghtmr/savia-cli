import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";

const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const TOKEN = `svt_${"b".repeat(43)}`;
const DATE = "2026-11-20T10:00:00Z";
const RECEIPT = {
  id: ID,
  status: "processing",
  fileName: "ticket.jpg",
  processingLocation: "savia",
  createdAt: DATE,
};
const REVIEWED = {
  ...RECEIPT,
  status: "awaiting_review",
  merchant: { value: "Cafe \u001b[31mLuna", confidence: 0.92 },
  date: { value: "2026-11-19", confidence: 0.8 },
  currency: { value: "COP", confidence: 0.99 },
  total: { value: "12500.00", confidence: 0.95 },
  transactionId: null,
};
const CONTENT = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3]);
const SENTINEL = `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`;

async function fixture(fn, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "savia-receipt-"));
  const requests = [];
  const api = await startFakeApi(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    if (options.reply) return options.reply(req, res);
    res.writeHead(options.status ?? 202, { "content-type": options.contentType ?? "application/json" });
    res.end(options.raw ?? JSON.stringify(options.response ?? RECEIPT));
  });
  const file = join(dir, "ticket.jpg");
  writeFileSync(file, CONTENT, { mode: 0o600 });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ workspace_id: WORKSPACE }), { mode: 0o600 });
  writeFileSync(
    join(dir, "credentials.json"),
    JSON.stringify({ [api.baseUrl]: { token: TOKEN, expiresAt: "2999-01-01T00:00:00Z", scopes: [] } }),
    { mode: 0o600 },
  );
  const env = Object.fromEntries(
    Object.entries({
      ...process.env,
      SAVIA_CONFIG_DIR: dir,
      SAVIA_API_URL: api.baseUrl,
      SAVIA_CREDENTIAL_STORE: "file",
      NODE_OPTIONS: SENTINEL,
      NODE_DISABLE_COMPILE_CACHE: "1",
    }).filter(([name]) => !["SAVIA_TOKEN", "SAVIA_API_TIMEOUT_MS", "SAVIA_SENTINEL_LOG"].includes(name)),
  );
  const invoke = (args) =>
    new Promise((resolve, reject) => {
      const cli = new URL("../../dist/cli.mjs", import.meta.url).pathname;
      const child = spawn(process.execPath, [cli, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += d;
      });
      child.stderr.on("data", (d) => {
        stderr += d;
      });
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    await fn({ invoke, requests, file, dir });
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function multipartField(body, contentType, name) {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType);
  assert.ok(boundary, "multipart boundary present");
  const parts = body.toString("latin1").split(`--${boundary[1] ?? boundary[2]}`);
  const part = parts.find((p) => new RegExp(`name="${name}"`).test(p));
  if (part === undefined) return undefined;
  const value = part.slice(part.indexOf("\r\n\r\n") + 4, part.lastIndexOf("\r\n"));
  return { head: part.slice(0, part.indexOf("\r\n\r\n")), value: Buffer.from(value, "latin1") };
}

test("receipt scan uploads the file once with keyed workspace headers and prints the receipt", async () => {
  await fixture(async ({ invoke, requests, file }) => {
    const result = await invoke(["receipt", "scan", "--file", file, "--yes", "--idempotency-key", KEY]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(requests.length, 1);
    const [req] = requests;
    assert.equal(req.method, "POST");
    assert.equal(req.path, "/v1/receipts");
    assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(req.headers["x-workspace-id"], WORKSPACE);
    assert.equal(req.headers["idempotency-key"], KEY);
    assert.match(req.headers["content-type"], /^multipart\/form-data; boundary=/);
    const filePart = multipartField(req.body, req.headers["content-type"], "file");
    assert.ok(filePart.value.equals(CONTENT), "file bytes sent unchanged");
    assert.match(filePart.head, /filename="ticket\.jpg"/);
    assert.equal(multipartField(req.body, req.headers["content-type"], "processingPreference"), undefined);
    assert.equal(multipartField(req.body, req.headers["content-type"], "deviceOcrResult"), undefined);
    assert.match(result.stdout, /^ID\s+STATUS\s+FILE\s+LOCATION\s+MERCHANT\s+TOTAL\s+CREATED AT/);
    assert.match(result.stdout, new RegExp(`${ID}\\s+processing\\s+ticket\\.jpg\\s+savia`));
    assert.match(result.stderr, /^POST \/v1\/receipts\n/);
    assert.ok(!result.stderr.includes(TOKEN) && !result.stdout.includes(TOKEN), "token never printed");
  });
});

test("receipt scan generates a UUID Idempotency-Key when none is supplied", async () => {
  await fixture(async ({ invoke, requests, file }) => {
    const result = await invoke(["receipt", "scan", "--file", file, "--yes"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      requests[0].headers["idempotency-key"],
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

test("receipt scan --processing savia|external_provider is sent as processingPreference", async () => {
  for (const preference of ["savia", "external_provider"]) {
    await fixture(async ({ invoke, requests, file }) => {
      const result = await invoke(["receipt", "scan", "--file", file, "--processing", preference, "--yes"]);
      assert.equal(result.status, 0, result.stderr);
      const field = multipartField(requests[0].body, requests[0].headers["content-type"], "processingPreference");
      assert.equal(field.value.toString(), preference);
    });
  }
});

test("receipt scan rejects invalid invocations with exit 2 and sends nothing", async () => {
  await fixture(async ({ invoke, requests, file, dir }) => {
    const link = join(dir, "link.jpg");
    symlinkSync(file, link);
    const cases = [
      [["receipt", "scan"], "Error: --file <path> is required.\n"],
      [
        ["receipt", "scan", "--file", file, "--processing", "device_result", "--yes"],
        "Error: --processing must be savia|external_provider.\n",
      ],
      [
        ["receipt", "scan", "--file", file, "--idempotency-key", "nope", "--yes"],
        "Error: --idempotency-key must be a UUID.\n",
      ],
      [["receipt", "scan", "--file", file, "--workspace", "nope", "--yes"], "Error: --workspace must be a UUID.\n"],
      [["receipt", "scan", "--file", file, "extra", "--yes"], "Error: receipt scan accepts no positional arguments.\n"],
      [["receipt", "scan", "--file", file], "Error: noninteractive writes require --yes.\n"],
      [
        ["receipt", "scan", "--file", link, "--yes"],
        "Error: upload file must be readable, regular, without symlinks, and within the 20 MiB file limit.\n",
      ],
      [
        ["receipt", "scan", "--file", join(dir, "missing.jpg"), "--yes"],
        "Error: upload file must be readable, regular, without symlinks, and within the 20 MiB file limit.\n",
      ],
    ];
    for (const [args, expected] of cases) {
      const result = await invoke(args);
      assert.equal(result.status, 2, `${args.join(" ")}: ${result.stderr}`);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.endsWith(expected), `${args.join(" ")}: ${result.stderr}`);
    }
    assert.equal(requests.length, 0);
  });
});

test("receipt scan --quiet prints only the id and --output json the receipt", async () => {
  await fixture(async ({ invoke, file }) => {
    const quiet = await invoke(["receipt", "scan", "--file", file, "--yes", "--quiet"]);
    assert.equal(quiet.status, 0, quiet.stderr);
    assert.equal(quiet.stdout, `${ID}\n`);
    const json = await invoke(["receipt", "scan", "--file", file, "--yes", "--output", "json"]);
    assert.equal(json.status, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout), RECEIPT);
  });
});

test("receipt scan reports a failed receipt with exit 1", async () => {
  await fixture(
    async ({ invoke, file }) => {
      const result = await invoke(["receipt", "scan", "--file", file, "--yes"]);
      assert.equal(result.status, 1);
      assert.match(result.stdout, /failed/);
      assert.ok(result.stderr.endsWith("Error: receipt processing failed.\n"));
    },
    { response: { ...RECEIPT, status: "failed" } },
  );
});

test("receipt scan maps API problems to stable exit codes without retrying", async () => {
  for (const [status, code, exit] of [
    [403, "forbidden", 6],
    [409, "conflict", 8],
    [422, "validation-failed", 8],
    [503, "service-unavailable", 10],
  ]) {
    await fixture(
      async ({ invoke, requests, file }) => {
        const result = await invoke(["receipt", "scan", "--file", file, "--yes"]);
        assert.equal(result.status, exit, `${status}: ${result.stderr}`);
        assert.equal(result.stdout, "");
        assert.equal(requests.length, 1);
      },
      {
        status,
        contentType: "application/problem+json",
        response: { type: "about:blank", title: "Problem", status, code, traceId: "fixture-trace" },
      },
    );
  }
});

test("receipt scan with an unexpected response keeps the key for a manual retry", async () => {
  await fixture(
    async ({ invoke, requests, file }) => {
      const result = await invoke(["receipt", "scan", "--file", file, "--yes", "--idempotency-key", KEY]);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(requests.length, 1);
      assert.match(
        result.stderr,
        new RegExp(`Receipt outcome is unknown; retain Idempotency-Key: ${KEY}\\. No automatic retry\\.\\n$`),
      );
    },
    { response: { ...RECEIPT, status: "queued" } },
  );
});

test("receipt show reads one receipt with OCR fields escaped for display", async () => {
  await fixture(
    async ({ invoke, requests }) => {
      const result = await invoke(["receipt", "show", ID]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].method, "GET");
      assert.equal(requests[0].path, `/v1/receipts/${ID}`);
      assert.equal(requests[0].headers["x-workspace-id"], WORKSPACE);
      assert.equal(requests[0].headers["idempotency-key"], undefined);
      assert.match(result.stdout, /awaiting_review/);
      assert.ok(result.stdout.includes("Cafe \\u001b[31mLuna"), result.stdout);
      assert.ok(!result.stdout.includes("\u001b"), "raw control characters never printed");
      assert.match(result.stdout, /12500\.00/);
      const json = await invoke(["receipt", "show", ID, "--output", "json"]);
      assert.deepEqual(JSON.parse(json.stdout), REVIEWED);
    },
    { status: 200, response: REVIEWED },
  );
});

test("receipt show rejects a non-UUID id with exit 2 and maps 404 to exit 7", async () => {
  await fixture(async ({ invoke, requests }) => {
    const bad = await invoke(["receipt", "show", "nope"]);
    assert.equal(bad.status, 2);
    assert.equal(bad.stderr, "Error: receipt show requires exactly one receipt UUID.\n");
    assert.equal(requests.length, 0);
  });
  await fixture(
    async ({ invoke }) => {
      const missing = await invoke(["receipt", "show", ID]);
      assert.equal(missing.status, 7);
      assert.equal(missing.stdout, "");
    },
    {
      status: 404,
      contentType: "application/problem+json",
      response: { type: "about:blank", title: "Not found", status: 404, code: "not-found", traceId: "fixture-trace" },
    },
  );
});

test("receipt show rejects a malformed receipt with exit 1", async () => {
  await fixture(
    async ({ invoke }) => {
      const result = await invoke(["receipt", "show", ID]);
      assert.equal(result.status, 1);
      assert.equal(result.stderr, "Error: the Savia API returned an unexpected receipt.\n");
    },
    { status: 200, response: { ...REVIEWED, total: { value: 1, confidence: 2 } } },
  );
});

test("help documents receipt scan and receipt show", async () => {
  await fixture(async ({ invoke }) => {
    const { stdout } = await invoke(["--help"]);
    assert.ok(stdout.includes("savia receipt scan --file <path> [--processing savia|external_provider]"));
    assert.ok(stdout.includes("savia receipt show <uuid>"));
  });
});
