import assert from "node:assert/strict";
import test from "node:test";
import { runProcess } from "../../dist/credentials/process-runner.mjs";

test("process-runner:runs-a-command-and-captures-stdout-and-exit-status", async () => {
  const result = await runProcess(process.execPath, ["-e", "process.stdout.write('hi'); process.exit(0)"]);
  assert.deepEqual([result.status, result.stdout], [0, "hi"]);
});

test("process-runner:writes-stdin-and-captures-it-back-via-stdout", async () => {
  const result = await runProcess(
    process.execPath,
    ["-e", "process.stdin.on('data', (chunk) => process.stdout.write(chunk))"],
    { stdin: "secret-value" },
  );
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "secret-value");
});

// Item 6: a hung child (e.g. secret-tool stuck waiting on a keyring unlock
// prompt that never arrives) must not block the CLI forever -- runProcess
// has to kill it and reject once its timeout elapses.
test("process-runner:kills-a-hung-child-and-rejects-after-the-timeout", async () => {
  const start = Date.now();
  await assert.rejects(
    runProcess(process.execPath, ["-e", "setTimeout(() => {}, 3_000)"], { timeoutMs: 100 }),
    (error) => {
      assert.equal(error.name, "ProcessTimeoutError");
      assert.match(error.message, /timed out after 100ms/);
      return true;
    },
  );
  assert.ok(Date.now() - start < 5_000, "runProcess must reject promptly, not wait for the child to exit on its own");
});

// Item 6: writing to a child whose stdin is already gone (EPIPE) must
// reject the returned promise, never crash the process with an unhandled
// 'error' event on the stdin stream.
test("process-runner:rejects-instead-of-crashing-when-the-childs-stdin-is-already-closed", async () => {
  await assert.rejects(
    runProcess(process.execPath, ["-e", "process.stdin.destroy(); setTimeout(() => {}, 500)"], {
      stdin: "x".repeat(1_000_000),
      timeoutMs: 5_000,
    }),
  );
});
