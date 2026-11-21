import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import { runCliAsync } from "../support/run-cli.mjs";

const ID = "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const OTHER_WORKSPACE = "ab1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const V4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const TOKEN = `svt_${"b".repeat(43)}`;
const DATE = "2026-11-20T10:00:00Z";
const CONVERSATIONS = "/v1/agent/conversations";
const MESSAGES = `${CONVERSATIONS}/${ID}/messages`;
const GRANTS = "/v1/mcp/grants";
const PROVIDERS = "/v1/ai/providers";
const PROVIDER = {
  providerId: "local",
  displayName: "Local",
  credentialTypes: ["local_endpoint"],
  enabled: true,
  policyStatus: "approved",
  models: ["demo"],
};
const CONVERSATION = { id: ID, title: "November", modelRef: null, createdAt: DATE, updatedAt: DATE };
const GRANT = { id: ID, clientName: "Desktop", scopes: ["reports:read"], status: "active", createdAt: DATE };
const JSON_OUT = (value) => `${JSON.stringify(value, null, 2)}\n`;
const approval = "Action requires approval in the Savia web or mobile app.\n";
const conversationLine = `Conversation: ${ID}\n`;
const preview = `DELETE ${GRANTS}/${ID}\nWorkspace: none\nIdempotency-Key: ${KEY}\nBody: none\n`;

async function fixture(reply, check) {
  const dir = mkdtempSync(join(tmpdir(), "savia-ai-mcp-"));
  const requests = [];
  const api = await startFakeApi(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const record = { method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() };
    requests.push(record);
    reply(record, res);
  });
  try {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ workspace_id: WORKSPACE }), { mode: 0o600 });
    writeFileSync(
      join(dir, "credentials.json"),
      JSON.stringify({ [api.baseUrl]: { token: TOKEN, expiresAt: "2999-01-01T00:00:00Z", scopes: [] } }),
      { mode: 0o600 },
    );
    const invoke = (args) =>
      runCliAsync(args, {
        SAVIA_CONFIG_DIR: dir,
        SAVIA_API_URL: api.baseUrl,
        SAVIA_CREDENTIAL_STORE: "file",
        SAVIA_TOKEN: undefined,
        SAVIA_API_TIMEOUT_MS: undefined,
        NODE_OPTIONS: `--import=${new URL("../network-sentinel.mjs", import.meta.url)}`,
        NODE_DISABLE_COMPILE_CACHE: "1",
        SAVIA_SENTINEL_LOG: undefined,
      });
    await check(invoke, requests);
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function json(res, body, status = 200, media = "application/json") {
  res.writeHead(status, { "content-type": media });
  res.end(JSON.stringify(body));
}

function event(type, data) {
  return `event: ${type}\r\ndata: ${JSON.stringify({ type, runId: ID, timestamp: DATE, data })}\r\n\r\n`;
}

function result(status, stdout = "", stderr = "") {
  return { status, stdout, stderr };
}

function request(req, method, path, workspace, body = "", key) {
  assert.deepEqual([req.method, req.path, req.body], [method, path, body]);
  assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(req.headers["x-workspace-id"], workspace);
  assert.equal(req.headers["content-type"], body ? "application/json" : undefined);
  assert.equal(req.headers["if-match"], undefined);
  if (key === V4) assert.match(req.headers["idempotency-key"], V4);
  else assert.equal(req.headers["idempotency-key"], key);
}

test("ai provider list validates and renders the workspace provider array in all output modes", async () => {
  await fixture(
    (_req, res) => json(res, [PROVIDER]),
    async (invoke, requests) => {
      const args = ["ai", "provider", "list"];
      assert.deepEqual(
        await invoke(args),
        result(
          0,
          "PROVIDER  NAME   CREDENTIAL TYPES  ENABLED  POLICY    MODELS\nlocal     Local  local_endpoint    true     approved  demo\n",
        ),
      );
      assert.deepEqual(await invoke([...args, "--output", "json"]), result(0, JSON_OUT([PROVIDER])));
      assert.deepEqual(
        await invoke([...args, "--output", "csv"]),
        result(
          0,
          "PROVIDER,NAME,CREDENTIAL TYPES,ENABLED,POLICY,MODELS\nlocal,Local,local_endpoint,true,approved,demo\n",
        ),
      );
      assert.deepEqual(await invoke([...args, "--quiet", "--workspace", OTHER_WORKSPACE]), result(0, "local\n"));
      assert.equal(requests.length, 4);
      for (const [i, req] of requests.entries()) {
        request(req, "GET", PROVIDERS, i === 3 ? OTHER_WORKSPACE : WORKSPACE);
      }
    },
  );
});

test("ai provider list rejects closed-schema violations before rendering anything", async () => {
  const pages = [
    [PROVIDER, { ...PROVIDER, secret: "not a descriptor field" }],
    [{ ...PROVIDER, credentialTypes: ["password"] }],
    [{ ...PROVIDER, policyStatus: "unknown" }],
    [{ ...PROVIDER, enabled: undefined }],
    [{ ...PROVIDER, models: null }],
    { items: [PROVIDER] },
  ];
  let page = 0;
  await fixture(
    (_req, res) => json(res, pages[page++]),
    async (invoke, requests) => {
      for (const _payload of pages) {
        assert.deepEqual(
          await invoke(["ai", "provider", "list", "--output", "json"]),
          result(1, "", "Error: the Savia API returned unexpected AI provider descriptors.\n"),
        );
      }
      assert.equal(requests.length, pages.length);
    },
  );
});

test("ai ask creates once, sends once, and renders SSE text and out-of-band approval instructions", async () => {
  await fixture(
    (req, res) => {
      if (req.path === CONVERSATIONS) return json(res, CONVERSATION, 201);
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.write(': keepalive\r\n\r\nevent: text_delta\r\ndata: {"type":"text_delta",\r');
      res.end(
        `\ndata: "data":{"text":"Café "}}\r\n\r\n${event("unknown_event", { text: "ignore me" })}${event("approval_required", { secret: TOKEN })}${event("text_delta", { text: "expenses" })}data: not-json\r\n\r\n`,
      );
    },
    async (invoke, requests) => {
      const question = "What did I spend on cafés?";
      assert.deepEqual(
        await invoke(["ai", "ask", question]),
        result(0, "Café expenses\n", conversationLine + approval),
      );
      assert.equal(requests.length, 2);
      request(requests[0], "POST", CONVERSATIONS, WORKSPACE, "{}", V4);
      request(requests[1], "POST", MESSAGES, WORKSPACE, JSON.stringify({ message: question }), V4);
      assert.notEqual(requests[0].headers["idempotency-key"], requests[1].headers["idempotency-key"]);
      assert.match(requests[1].headers.accept, /^text\/event-stream\b/);
    },
  );
});

test("ai ask resumes an existing conversation and reports stream errors without retrying", async () => {
  let kind = "error";
  await fixture(
    (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(event(kind, { message: TOKEN }));
    },
    async (invoke, requests) => {
      for (kind of ["error", "run_failed"]) {
        assert.deepEqual(
          await invoke(["ai", "ask", "continue", "--conversation", ID, "--workspace", OTHER_WORKSPACE]),
          result(1, "", `${conversationLine}Error: the agent run failed.\n`),
        );
      }
      assert.equal(requests.length, 2);
      for (const req of requests) {
        request(req, "POST", MESSAGES, OTHER_WORKSPACE, '{"message":"continue"}', V4);
      }
    },
  );
});

test("ai ask rejects invalid argv before creating or sending anything", async () => {
  await fixture(
    (_req, res) => json(res, CONVERSATION, 201),
    async (invoke, requests) => {
      for (const args of [[], [""], ["one", "two"], ["😀".repeat(20_001)]]) {
        assert.deepEqual(
          await invoke(["ai", "ask", ...args]),
          result(2, "", "Error: ai ask requires one question of 1 to 20000 characters.\n"),
        );
      }
      assert.deepEqual(
        await invoke(["ai", "ask", "question", "--conversation", "nope"]),
        result(2, "", "Error: --conversation must be a UUID.\n"),
      );
      assert.equal(requests.length, 0);
    },
  );
});

test("ai ask does not send a message after a failed create or accept JSON instead of SSE", async () => {
  let wrongMedia = false;
  await fixture(
    (_req, res) => {
      if (wrongMedia) return json(res, { answer: "not SSE" });
      json(
        res,
        { title: "Unavailable", status: 503, code: "service-unavailable", traceId: "trace" },
        503,
        "application/problem+json",
      );
    },
    async (invoke, requests) => {
      assert.deepEqual(
        await invoke(["ai", "ask", "question"]),
        result(10, "", "Error: Unavailable (code service-unavailable, trace trace)\n"),
      );
      assert.equal(requests.length, 1);
      request(requests[0], "POST", CONVERSATIONS, WORKSPACE, "{}", V4);
      wrongMedia = true;
      assert.deepEqual(
        await invoke(["ai", "ask", "question", "--conversation", ID]),
        result(1, "", `${conversationLine}Error: the Savia API returned an unexpected response (status 200)\n`),
      );
      assert.equal(requests.length, 2);
      request(requests[1], "POST", MESSAGES, WORKSPACE, '{"message":"question"}', V4);
    },
  );
});

test("ai conversation list forwards cursor and limit with workspace scope", async () => {
  const page = { items: [CONVERSATION], pageInfo: { hasNextPage: true, nextCursor: "next/one" } };
  await fixture(
    (_req, res) => json(res, page),
    async (invoke, requests) => {
      assert.deepEqual(
        await invoke(["ai", "conversation", "list", "--limit", "1", "--cursor", "opaque +", "--output", "json"]),
        result(0, JSON_OUT(page), "next cursor: next/one\n"),
      );
      assert.equal(requests.length, 1);
      request(requests[0], "GET", `${CONVERSATIONS}?limit=1&cursor=opaque+%2B`, WORKSPACE);
    },
  );
});

test("mcp grant list follows pages without a workspace header and preserves terminal page metadata", async () => {
  const second = { ...GRANT, id: OTHER_WORKSPACE, status: "expired", expiresAt: DATE };
  const firstPage = { items: [GRANT], pageInfo: { hasNextPage: true, nextCursor: "more" } };
  const lastPage = { items: [second], pageInfo: { hasNextPage: false } };
  await fixture(
    (req, res) => json(res, req.path.includes("cursor=") ? lastPage : firstPage),
    async (invoke, requests) => {
      const args = ["mcp", "grant", "list"];
      assert.deepEqual(await invoke([...args, "--quiet"]), result(0, `${ID}\n`, "next cursor: more\n"));
      assert.deepEqual(
        await invoke([...args, "--all", "--output", "json"]),
        result(0, JSON_OUT({ ...lastPage, items: [GRANT, second] })),
      );
      assert.deepEqual(
        await invoke([...args, "--limit", "201"]),
        result(2, "", "Error: --limit must be an integer between 1 and 200.\n"),
      );
      assert.equal(requests.length, 3);
      for (const [i, req] of requests.entries()) {
        request(req, "GET", `${GRANTS}?limit=50${i === 2 ? "&cursor=more" : ""}`, undefined);
      }
    },
  );
});

test("mcp grant revoke validates UUIDs, previews, and requires consent before a bodyless keyed DELETE", async () => {
  await fixture(
    (_req, res) => res.writeHead(204).end(),
    async (invoke, requests) => {
      const args = ["mcp", "grant", "revoke", ID, "--idempotency-key", KEY];
      assert.deepEqual(
        await invoke(["mcp", "grant", "revoke", "not-a-uuid", "--yes"]),
        result(2, "", "Error: mcp grant revoke requires exactly one grant UUID.\n"),
      );
      assert.deepEqual(await invoke(args), result(2, "", `${preview}Error: noninteractive writes require --yes.\n`));
      assert.equal(requests.length, 0);
      assert.deepEqual(await invoke([...args, "--yes"]), result(0, `Revoked MCP grant ${ID}.\n`, preview));
      assert.equal(requests.length, 1);
      request(requests[0], "DELETE", `${GRANTS}/${ID}`, undefined, "", KEY);
    },
  );
});

test("mcp grant revoke maps server errors without retrying", async () => {
  await fixture(
    (_req, res) =>
      json(
        res,
        { title: "Forbidden", status: 403, code: "forbidden", traceId: "trace" },
        403,
        "application/problem+json",
      ),
    async (invoke, requests) => {
      assert.deepEqual(
        await invoke(["mcp", "grant", "revoke", ID, "--idempotency-key", KEY, "--yes"]),
        result(6, "", `${preview}Error: Forbidden (code forbidden, trace trace)\n`),
      );
      assert.equal(requests.length, 1);
      request(requests[0], "DELETE", `${GRANTS}/${ID}`, undefined, "", KEY);
    },
  );
});
