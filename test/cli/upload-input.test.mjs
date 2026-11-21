import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  constants,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import test from "node:test";

const CAP = 20 * 1024 * 1024; // Owner-selected client FILE-byte policy, not a backend/multipart limit.
const moduleUrl = new URL("../../dist/cli/upload-input.mjs", import.meta.url);
async function seam() {
  let module;
  try {
    module = await import(moduleUrl);
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND" || error.url !== moduleUrl.href) throw error;
    assert.fail("missing upload-input module (seam absence, not file-safety proof)");
  }
  assert.equal(typeof module.captureUploadInput, "function", "missing captureUploadInput export");
  assert.equal(typeof module.UploadInputError, "function", "missing UploadInputError export");
  return module;
}
async function fixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), "savia-upload-input-"));
  try {
    await fn(dir, await seam());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function privateFailure(module, path) {
  return (error) => {
    assert.ok(error instanceof module.UploadInputError, "fixed local upload error class");
    for (const text of [path, basename(path), "private-file-content"])
      assert.ok(!error.message.includes(text), "no private path, basename or content in error");
    assert.ok(error.message.length > 0);
    return true;
  };
}
const facilities =
  typeof constants.O_NOFOLLOW === "number" &&
  constants.O_NOFOLLOW !== 0 &&
  typeof constants.O_NONBLOCK === "number" &&
  constants.O_NONBLOCK !== 0;
for (const [label, bytes] of [
  ["empty", Buffer.alloc(0)],
  ["opaque invalid UTF8, NUL and non-JSON", Buffer.from([0, 255, 254, 123, 0, 13, 10, 128])],
  ["larger than legacy JSON 64KiB", Buffer.alloc(65537, 0xa5)],
  ["exact owner 20MiB cap", Buffer.alloc(CAP, 0x9f)],
])
  test(`upload input: ${label} captured without parsing or extension inference`, () =>
    fixture(async (dir, module) => {
      const path = join(dir, "private-file.unknown");
      writeFileSync(path, bytes);
      if (!facilities) {
        await assert.rejects(module.captureUploadInput(path), privateFailure(module, path));
        return; // Unsupported no-follow/nonblocking platform fails closed, not a portability success claim.
      }
      const captured = await module.captureUploadInput(path);
      assert.ok(captured.bytes instanceof Uint8Array, "captured bytes are Buffer/Uint8Array");
      assert.equal(captured.byteLength, bytes.length);
      assert.equal(captured.fileName, basename(path));
      assert.ok(Buffer.from(captured.bytes).equals(bytes), "literal bytes unchanged");
      assert.deepEqual(Object.keys(captured).sort(), ["byteLength", "bytes", "fileName"]);
      writeFileSync(path, "private-file-content changed after capture");
      assert.ok(Buffer.from(captured.bytes).equals(bytes), "detached capture survives later pathname modification");
    }));
test("upload input: owner cap plus one rejected, never truncated", () =>
  fixture(async (dir, module) => {
    const path = join(dir, "private-overflow.bin");
    writeFileSync(path, Buffer.alloc(CAP + 1, 0x81));
    await assert.rejects(module.captureUploadInput(path), privateFailure(module, path));
  }));
for (const kind of ["missing", "directory"])
  test(`upload input: ${kind} rejected`, () =>
    fixture(async (dir, module) => {
      const path = join(dir, "private-target");
      if (kind === "directory") mkdirSync(path);
      await assert.rejects(module.captureUploadInput(path), privateFailure(module, path));
    }));
test("upload input: relative regular path accepted without exposing ancestors", () =>
  fixture(async (dir, module) => {
    const path = join(dir, "private-relative.bin");
    const bytes = Buffer.from([255, 0, 1]);
    writeFileSync(path, bytes);
    if (!facilities) return assert.rejects(module.captureUploadInput(path), privateFailure(module, path));
    const captured = await module.captureUploadInput(relative(process.cwd(), path));
    assert.equal(captured.fileName, basename(path));
    assert.ok(Buffer.from(captured.bytes).equals(bytes));
  }));
for (const kind of ["final", "ancestor", "ancestor hidden by dot-dot"])
  test(`upload input: rejects ${kind} symlink`, { skip: process.platform === "win32" }, () =>
    fixture(async (dir, module) => {
      const target = join(dir, "target");
      mkdirSync(target);
      mkdirSync(join(target, "child"));
      writeFileSync(join(target, "private-file.bin"), "private-file-content");
      const link = join(dir, "private-link");
      symlinkSync(kind === "final" ? join(target, "private-file.bin") : target, link);
      const path =
        kind === "final"
          ? link
          : kind === "ancestor"
            ? join(link, "private-file.bin")
            : `${link}/child/../private-file.bin`;
      await assert.rejects(module.captureUploadInput(path), privateFailure(module, path));
    }),
  );
test(
  "upload input: unreadable regular file EACCES (non-root host complement)",
  {
    skip:
      typeof process.getuid === "function" && process.getuid() === 0
        ? "UID0 bypasses permissions; independent non-root host case required"
        : false,
  },
  () =>
    fixture(async (dir, module) => {
      const path = join(dir, "private-unreadable.bin");
      writeFileSync(path, "private-file-content");
      chmodSync(path, 0);
      try {
        await assert.rejects(module.captureUploadInput(path), privateFailure(module, path));
      } finally {
        chmodSync(path, 0o600);
      }
    }),
);
// Isolate special files so a missing O_NONBLOCK regression cannot hang the parent runner.
async function boundedRejection(path) {
  const script = `import assert from 'node:assert/strict'; const m=await import(${JSON.stringify(moduleUrl.href)}); await assert.rejects(m.captureUploadInput(process.argv[1]), e=>e instanceof m.UploadInputError && !e.message.includes(process.argv[1]));`;
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "--eval", script, path], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let failure,
      killTimer,
      bytes = 0;
    const fail = (error) => {
      if (failure) return;
      failure = error;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
    };
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
    });
    child.stderr.on("data", (chunk) => {
      bytes += chunk.length;
    });
    const deadline = setTimeout(
      () =>
        fail(
          new assert.AssertionError({
            message: "special-file capture must reject without blocking",
            actual: "deadline",
            expected: "close within 2000ms",
            operator: "strictEqual",
          }),
        ),
      2000,
    );
    child.once("error", fail);
    child.once("close", (code) => {
      clearTimeout(deadline);
      clearTimeout(killTimer);
      if (failure) reject(failure);
      else {
        try {
          assert.equal(code, 0, "special-file isolated assertion must pass");
          assert.equal(bytes, 0, "no private child diagnostic output");
          resolve();
        } catch (error) {
          reject(error);
        }
      }
    });
  });
}
test("upload input: FIFO rejected without blocking or reading a producer", { skip: process.platform === "win32" }, () =>
  fixture(async (dir) => {
    const path = join(dir, "private-fifo");
    const result = spawnSync("mkfifo", [path], { encoding: "utf8", timeout: 2000 });
    assert.equal(result.status, 0, "FIFO fixture creation succeeded");
    await boundedRejection(path);
  }),
);
test("upload input: Unix socket rejected as nonregular", { skip: process.platform === "win32" }, () =>
  fixture(async (dir) => {
    const path = join(dir, "private-socket");
    const server = createServer();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
    try {
      await boundedRejection(path);
    } finally {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  }),
);
test("upload input: dangling final symlink rejected", { skip: process.platform === "win32" }, () =>
  fixture(async (dir, module) => {
    const path = join(dir, "private-dangling");
    symlinkSync(join(dir, "absent"), path);
    await assert.rejects(module.captureUploadInput(path), privateFailure(module, path));
  }),
);
// Verify this test's fixture bytes are not accidentally replaced by a JSON serializer.
test("upload input: byte fixture is literal on disk", () =>
  fixture(async (dir) => {
    const path = join(dir, "opaque");
    const bytes = Buffer.from([255, 0, 13, 10]);
    writeFileSync(path, bytes);
    assert.ok(readFileSync(path).equals(bytes));
  }));
