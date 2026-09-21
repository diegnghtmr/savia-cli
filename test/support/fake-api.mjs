import { createServer } from "node:http";

/**
 * An in-process loopback fake API for black-box CLI tests. It always binds
 * to 127.0.0.1 on a random free port, never touches the real network, and is
 * reusable by every future slice that needs to stand in for the Savia API.
 *
 * @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void} handler
 */
export async function startFakeApi(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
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
