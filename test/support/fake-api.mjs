import { createServer } from "node:http";

const PROBE_USER_AGENT = "Go-http-client/1.1";

export function isRootProbe({ method, url, headers }) {
  return (
    method === "GET" &&
    url === "/" &&
    headers["user-agent"] === PROBE_USER_AGENT &&
    headers.authorization === undefined &&
    headers["x-workspace-id"] === undefined &&
    headers["transfer-encoding"] === undefined &&
    (headers["content-length"] === undefined || headers["content-length"] === "0")
  );
}

/**
 * An in-process loopback fake API for black-box CLI tests. It always binds
 * to 127.0.0.1 on a random free port, never touches the real network, and is
 * reusable by every future slice that needs to stand in for the Savia API.
 *
 * @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void} handler
 */
export async function startFakeApi(handler, host = "127.0.0.1") {
  const rootProbes = [];
  const server = createServer((req, res) => {
    // Local port discovery can send this Go HTTP probe as soon as a fixture listens.
    // Record it separately so it cannot consume a scripted reply or inflate CLI counts.
    if (isRootProbe(req)) {
      rootProbes.push({ method: req.method, path: req.url, body: "", userAgent: PROBE_USER_AGENT });
      res.writeHead(404, { connection: "close" });
      res.end();
      return;
    }
    handler(req, res);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  const { port } = server.address();
  const hostForUrl = host.includes(":") ? `[${host}]` : host;
  return {
    baseUrl: `http://${hostForUrl}:${port}`,
    rootProbes,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Responds to GET /health with a body that does not match the health response schema. */
export function malformedHealthHandler(body) {
  return (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      sendJson(res, 200, "application/json", body);
      return;
    }
    sendJson(res, 404, "application/problem+json", {
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "not_found",
      traceId: "fake-trace-404",
    });
  };
}

function sendJson(res, status, contentType, body) {
  res.writeHead(status, { "content-type": contentType });
  res.end(JSON.stringify(body));
}

/** Responds to GET /health like the real Savia API's healthy path. */
export function healthyHandler(req, res) {
  if (req.method === "GET" && req.url === "/health") {
    sendJson(res, 200, "application/json", { status: "ok", time: new Date().toISOString() });
    return;
  }
  sendJson(res, 404, "application/problem+json", {
    type: "about:blank",
    title: "Not Found",
    status: 404,
    code: "not_found",
    traceId: "fake-trace-404",
  });
}

/** Responds to every request with a fixed problem+json body. */
export function problemHandler(status, problem) {
  return (_req, res) => sendJson(res, status, "application/problem+json", problem);
}

/** Responds 200 with a body that is not JSON, to exercise the unexpected-response path. */
export function nonJsonHandler(_req, res) {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("not json");
}

/** Delays a wrapped handler by `ms`, to exercise the client timeout path. */
export function delayedHandler(ms, next) {
  return (req, res) => {
    setTimeout(() => next(req, res), ms);
  };
}

const DEVICE_POLL_CODES = {
  pending: "authorization_pending",
  slow_down: "slow_down",
  denied: "access_denied",
  expired: "expired_token",
};

/**
 * A stateful in-process fake for the CLI device authorization flow
 * (POST /v1/cli/device/authorize, POST /v1/cli/device/token), for `savia
 * auth login` (T4). `outcomes` is a queue of poll results consumed one per
 * poll, in order; the last entry repeats for every poll past the end of the
 * queue. Each entry is one of:
 *
 * - `"pending"`, `"slow_down"`, `"denied"`, `"expired"` -- a 400
 *   problem+json response, per docs/savia-openapi.yaml's `pollCliDeviceToken`
 *   (`title: "Authorization is pending, denied or expired."`). The current
 *   reference backend (savia-backend's cli-device.controller.ts) always
 *   sends the same flat `code: "bad-request"` for all three outcomes -- this
 *   fake additionally supports sending the RFC 8628 standard `code` values
 *   the CLI recognizes, so this exact suite can exercise the CLI's
 *   forward-compatible handling of each one (see DESIGN NOTES in the T4
 *   delivery record).
 * - `{ rateLimited: <retryAfterSeconds> }` -- a 429 with that `Retry-After`.
 * - `"success"` -- a 200 CliDeviceTokenResponse.
 */
export function deviceAuthHandler({
  userCode = "ABCD2345",
  verificationUri = "https://example.savia.internal/device",
  verificationUriComplete,
  intervalSeconds = 1,
  expiresIn = 600,
  scope = "accounts:read",
  accessToken = `svt_${"a".repeat(43)}`,
  outcomes = ["success"],
} = {}) {
  const deviceCode = "fake-device-code";
  let cursor = 0;
  return (req, res) => {
    if (req.method === "POST" && req.url === "/v1/cli/device/authorize") {
      drain(req, () => {
        const body = { deviceCode, userCode, verificationUri, expiresIn, interval: intervalSeconds };
        if (verificationUriComplete !== undefined) body.verificationUriComplete = verificationUriComplete;
        sendJson(res, 200, "application/json", body);
      });
      return;
    }
    if (req.method === "POST" && req.url === "/v1/cli/device/token") {
      drain(req, () => {
        const outcome = outcomes[Math.min(cursor, outcomes.length - 1)];
        cursor++;
        if (outcome === "success") {
          sendJson(res, 200, "application/json", { accessToken, tokenType: "Bearer", expiresIn: 2_592_000, scope });
          return;
        }
        if (typeof outcome === "object" && outcome !== null && "rateLimited" in outcome) {
          res.writeHead(429, {
            "content-type": "application/problem+json",
            "retry-after": String(outcome.rateLimited),
          });
          res.end(
            JSON.stringify({
              type: "about:blank",
              title: "Rate limit exceeded",
              status: 429,
              code: "bad-request",
              traceId: "fake-trace-429",
            }),
          );
          return;
        }
        sendJson(res, 400, "application/problem+json", {
          type: "about:blank",
          title: "Authorization is pending, denied or expired.",
          status: 400,
          code: DEVICE_POLL_CODES[outcome] ?? outcome,
          traceId: "fake-trace-400",
        });
      });
      return;
    }
    sendJson(res, 404, "application/problem+json", {
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "not_found",
      traceId: "fake-trace-404",
    });
  };
}

function drain(req, next) {
  req.on("data", () => {});
  req.on("end", next);
}

/**
 * A stateful in-process fake for `GET /v1/workspaces` (listWorkspaces) and
 * `GET /v1/workspaces/{workspaceId}` (getWorkspace), for `savia workspace
 * list/use/show` (T5). `workspaces` is the full backing list; listing pages
 * through it via an index-string cursor (opaque to the CLI, per
 * `components/parameters/Cursor`'s "opaque cursor" contract -- the CLI must
 * never parse it) and `limit` (default 50, mirroring the contract's
 * `components/parameters/Limit` default). `token`, when set, is the exact
 * bearer token every request must present or get a 401.
 */
export function workspacesHandler({ token, workspaces = [] } = {}) {
  return (req, res) => {
    if (token !== undefined && req.headers.authorization !== `Bearer ${token}`) {
      sendJson(res, 401, "application/problem+json", {
        type: "about:blank",
        title: "Unauthorized",
        status: 401,
        code: "unauthorized",
        traceId: "fake-trace-401",
      });
      return;
    }

    const url = new URL(req.url, "http://fake-savia-api.internal");

    if (req.method === "GET" && url.pathname === "/v1/workspaces") {
      const limit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : 50;
      const start = url.searchParams.has("cursor") ? Number(url.searchParams.get("cursor")) : 0;
      const page = workspaces.slice(start, start + limit);
      const nextIndex = start + limit;
      const hasNextPage = nextIndex < workspaces.length;
      sendJson(res, 200, "application/json", {
        items: page,
        pageInfo: { nextCursor: hasNextPage ? String(nextIndex) : null, hasNextPage },
      });
      return;
    }

    const match = /^\/v1\/workspaces\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && match) {
      const workspace = workspaces.find((candidate) => candidate.id === match[1]);
      if (workspace === undefined) {
        sendJson(res, 404, "application/problem+json", {
          type: "about:blank",
          title: "Not Found",
          status: 404,
          code: "not_found",
          traceId: "fake-trace-404",
        });
        return;
      }
      sendJson(res, 200, "application/json", workspace);
      return;
    }

    sendJson(res, 404, "application/problem+json", {
      type: "about:blank",
      title: "Not Found",
      status: 404,
      code: "not_found",
      traceId: "fake-trace-404",
    });
  };
}
