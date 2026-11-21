import assert from "node:assert/strict";
import "../network-sentinel.mjs";
import test from "node:test";
import { startFakeApi } from "../support/fake-api.mjs";
import {
  ApiProblemError,
  NetworkError,
  NotAuthenticatedError,
  RateLimitedError,
  TimeoutError,
  UnexpectedResponseError,
} from "../../dist/http/errors.mjs";
import { exitCodeForError, formatCliError } from "../../dist/http/format-error.mjs";

const ROUTE = "/v1/import-jobs";
const TOKEN = `svt_${"a".repeat(43)}`;
const WORKSPACE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
const KEY = "0c9e4f2a-1111-4b22-9c33-abcdefabcdef";
const PRIVATE_BYTES = Buffer.from([0, 255, 254, 13, 10, 128, 34, 123, 0]);
async function seam(keyed = false) {
  const module = await import(keyed ? "../../dist/http/authenticated-request.mjs" : "../../dist/http/client.mjs");
  const name = keyed ? "postMultipartKeyedWorkspaceScoped" : "postMultipartJson";
  assert.equal(typeof module[name], "function", `missing ${name} export (seam absence, not transport proof)`);
  return module[name];
}
function body(hint) {
  const form = new FormData();
  form.append("file", new Blob([PRIVATE_BYTES]), "private-upload.bin");
  if (hint !== undefined) form.append("formatHint", hint);
  return form;
}
// Parse real runtime-generated multipart, never JSON.parse the legacy serializer's '{}'.
async function parseMultipart(request) {
  assert.match(request.headers["content-type"] ?? "", /^multipart\/form-data;\s*boundary=.+/i);
  const form = await new Response(request.bytes, {
    headers: { "content-type": request.headers["content-type"] },
  }).formData();
  const file = form.get("file");
  assert.ok(file instanceof Blob, "file is a binary part");
  assert.ok(file.name === "private-upload.bin", "basename part exact");
  assert.equal(file.size, PRIVATE_BYTES.length);
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(PRIVATE_BYTES), "binary part exact, no text recoding");
  return form;
}
async function fixture(fn, options = {}) {
  const requests = [],
    samples = [];
  let failure;
  const api = await startFakeApi(async (req, res) => {
    const request = { method: req.method, path: req.url, headers: req.headers, bytes: Buffer.alloc(0) };
    requests.push(request); // ALL arrivals, unknown/root/probes included; no filtering.
    const started = performance.now();
    const route = (req.url ?? "").split("?")[0];
    const event = {
      method: /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(req.method ?? "") ? req.method : "[redacted]",
      route: ["/", ROUTE, "/redirect-target"].includes(route) ? route : "[redacted]",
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
    if (samples.length < 8) samples.push(event);
    res.once("finish", () => {
      event.status = res.statusCode;
      event.elapsedMs = Math.round(performance.now() - started);
    });
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      request.bytes = Buffer.concat(chunks);
      event.bodyBytes = request.bytes.length;
      if (options.reply) return options.reply(req, res, requests.length);
      res.writeHead(options.status ?? 202, {
        "content-type": options.contentType ?? "application/json",
        "retry-after": "0",
      });
      res.end(options.raw ?? JSON.stringify(options.response ?? { accepted: true }));
    } catch (error) {
      failure = error;
      res.destroy();
    }
  });
  try {
    await fn(new URL(api.baseUrl), requests);
    if (failure) throw failure;
  } catch (error) {
    if (error instanceof assert.AssertionError) {
      const stack = error.stack;
      const appendix = `\nFixture diagnostics: ${JSON.stringify({ totalArrivals: requests.length, samples })}`;
      error.message += appendix;
      error.stack = stack + appendix;
    }
    throw error;
  } finally {
    await api.close();
  }
}
function call(fn, keyed, url, form, options = {}) {
  const bounded = { timeoutMs: 1000, ...options };
  return keyed ? fn(url, ROUTE, TOKEN, WORKSPACE, KEY, form, bounded) : fn(url, ROUTE, form, bounded);
}
function one(requests, keyed) {
  assert.equal(requests.length, 1, "one ALL arrival, no retry/GET/root/unknown probe");
  const request = requests[0];
  assert.equal(request.method, "POST");
  assert.equal(request.path, ROUTE);
  assert.equal(request.headers["if-match"], undefined);
  if (keyed) {
    assert.ok(request.headers.authorization === `Bearer ${TOKEN}`, "authoritative bearer");
    assert.ok(request.headers["x-workspace-id"] === WORKSPACE, "authoritative workspace");
    assert.ok(request.headers["idempotency-key"] === KEY, "authoritative key");
  }
  return request;
}
for (const keyed of [false, true])
  for (const hint of [undefined, "csv", "xlsx", "qif", "ofx", "qfx"])
    test(`multipart: ${keyed ? "protected keyed" : "native"} file and explicit hint ${hint ?? "absent"}`, async () => {
      const fn = await seam(keyed);
      await fixture(async (url, requests) => {
        assert.deepEqual(await call(fn, keyed, url, body(hint)), { accepted: true });
        const form = await parseMultipart(one(requests, keyed));
        assert.deepEqual([...form.keys()].sort(), hint === undefined ? ["file"] : ["file", "formatHint"]);
        assert.equal(form.get("formatHint"), hint ?? null);
      });
    });
for (const keyed of [false, true])
  test(`multipart: ${keyed ? "keyed" : "native"} discards every manual Content-Type spelling`, async () => {
    const fn = await seam(keyed);
    await fixture(async (url, requests) => {
      await call(fn, keyed, url, body(), {
        headers: {
          "Content-Type": "application/json",
          "cOnTeNt-TyPe": "multipart/form-data; boundary=attacker",
          "content-type": "text/plain",
          ...(keyed
            ? {
                Authorization: "attacker",
                AUTHORIZATION: "attacker",
                "X-Workspace-ID": "attacker",
                "x-WORKSPACE-id": "attacker",
                "IDEMPOTENCY-KEY": "attacker",
                "Idempotency-Key": "attacker",
                "If-Match": "attacker",
                "IF-MATCH": "attacker",
              }
            : {}),
          "x-safe-extra": "safe",
        },
      });
      const request = one(requests, keyed);
      await parseMultipart(request);
      assert.ok(!request.headers["content-type"].includes("attacker"));
      assert.equal(request.headers["x-safe-extra"], "safe");
    });
  });
for (const status of [200, 201, 202])
  test(`multipart: generic JSON success ${status}, no strict202/global parser change`, async () => {
    const fn = await seam();
    await fixture(
      async (url, requests) => {
        const response = { metadata: [null, { raw: "unchanged" }] };
        assert.deepEqual(await fn(url, ROUTE, body(), { timeoutMs: 1000 }), response);
        await parseMultipart(one(requests, false));
      },
      { status, response: { metadata: [null, { raw: "unchanged" }] } },
    );
  });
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
  test(`multipart: keyed HTTP ${status} fixed/D5 mapping ${exit}, no retry despite Retry-After`, async () => {
    const fn = await seam(true);
    await fixture(
      async (url, requests) => {
        let caught;
        try {
          await call(fn, true, url, body());
        } catch (error) {
          caught = error;
        }
        assert.ok(
          caught instanceof
            (status === 401 ? NotAuthenticatedError : status === 429 ? RateLimitedError : ApiProblemError),
        );
        assert.equal(exitCodeForError(caught), exit);
        const expected =
          status === 401
            ? "Error: not logged in or token expired — run 'savia auth login'.\n"
            : status === 429
              ? "Error: the Savia API is rate limiting this client; retry after 0s.\n"
              : `Error: Public API problem: Public diagnostic (code public_synthetic, trace public-trace${status === 403 ? ", required scope transactions:write" : ""})\n`;
        assert.equal(formatCliError(caught), expected); // Exactly existing formatter once, not double-formatted.
        await parseMultipart(one(requests, true));
        assert.ok(!formatCliError(caught).includes(TOKEN));
      },
      {
        status,
        contentType: "application/problem+json",
        response: {
          title: "Public API problem",
          detail: "Public diagnostic",
          code: "public_synthetic",
          traceId: "public-trace",
          status,
          requiredScope: status === 403 ? "transactions:write" : undefined,
          privateResult: "private-upload.bin",
        },
      },
    );
  });
for (const [status, raw, contentType] of [
  [204, "", "application/json"],
  [202, "{private", "application/json"],
  [202, "private-body", "text/plain"],
])
  test(`multipart: malformed/nonJSON/empty success ${status} keeps fixed transport error`, async () => {
    const fn = await seam();
    await fixture(
      async (url, requests) => {
        await assert.rejects(fn(url, ROUTE, body(), { timeoutMs: 1000 }), (error) => {
          assert.ok(error instanceof UnexpectedResponseError);
          assert.equal(
            formatCliError(error),
            `Error: the Savia API returned an unexpected response (status ${status})\n`,
          );
          return true;
        });
        await parseMultipart(one(requests, false));
      },
      { status, raw, contentType },
    );
  });
for (const kind of ["timeout", "socket drop"])
  test(`multipart: ${kind} after actual upload, no automatic retry`, async () => {
    const fn = await seam(true);
    await fixture(
      async (url, requests) => {
        await assert.rejects(call(fn, true, url, body(), { timeoutMs: 150 }), (error) => {
          assert.ok(error instanceof (kind === "timeout" ? TimeoutError : NetworkError));
          assert.ok(!formatCliError(error).includes(TOKEN));
          return true;
        });
        await parseMultipart(one(requests, true));
      },
      {
        reply: (req) => {
          if (kind === "socket drop") req.socket.destroy();
        },
      },
    );
  });
test("multipart: caller abort after actual upload propagates with no mutation retry", async () => {
  const fn = await seam(true),
    controller = new AbortController();
  await fixture(
    async (url, requests) => {
      await assert.rejects(call(fn, true, url, body(), { signal: controller.signal }), NetworkError);
      await parseMultipart(one(requests, true));
    },
    { reply: () => controller.abort() },
  );
});
for (const status of [301, 302, 303, 307, 308])
  for (const destination of ["same origin", "cross origin"])
    test(`multipart: reject ${status} ${destination} redirects, actual first upload and zero second hop`, async () => {
      const fn = await seam(true);
      const second = [];
      const other = await startFakeApi(async (req, res) => {
        let bytes = 0;
        for await (const chunk of req) bytes += chunk.length;
        second.push({ method: req.method, bytes, auth: req.headers.authorization !== undefined });
        res.writeHead(202, { "content-type": "application/json" });
        res.end('{"accepted":true}');
      });
      try {
        await fixture(
          async (url, requests) => {
            await assert.rejects(call(fn, true, url, body()), NetworkError);
            await parseMultipart(one(requests, true));
            assert.equal(second.length, 0, "no ALL-arrival second origin request or forwarded auth/file");
          },
          {
            reply: (_req, res) => {
              res.writeHead(status, {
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
test("multipart: legacy JSON body and bodyless JSON POST remain unchanged", async () => {
  const { postJson } = await import("../../dist/http/client.mjs");
  await fixture(async (url, requests) => {
    await postJson(url, ROUTE, { amount: "1234567890123456789012345" }, { timeoutMs: 1000 });
    await postJson(url, ROUTE, undefined, { timeoutMs: 1000 });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].headers["content-type"], "application/json");
    assert.equal(requests[0].bytes.toString(), '{"amount":"1234567890123456789012345"}');
    assert.equal(requests[1].bytes.length, 0);
    assert.equal(requests[1].headers["content-type"], undefined);
  });
});
