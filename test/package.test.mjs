import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = new URL("../", import.meta.url).pathname;
const authored = [
  ".github/workflows/ci.yml",
  ".gitignore",
  ".node-version",
  "README.md",
  "biome.json",
  "package.json",
  "pnpm-lock.yaml",
  "src/cli.mts",
  "test/cli.test.mjs",
  "test/package.test.mjs",
  "test/network-sentinel.mjs",
  "tsconfig.json",
];
const forbidden = /node:(http|https|net|tls|dns|dgram)|\bfetch\s*\(|https?:\/\//i;
const install = () => {
  const temp = mkdtempSync(join(tmpdir(), "savia-pack-"));
  execFileSync("pnpm", ["pack", "--pack-destination", temp], { cwd: root });
  const tarball = join(
    temp,
    readdirSync(temp).find((name) => name.endsWith(".tgz")),
  );
  const prefix = join(temp, "prefix");
  mkdirSync(prefix);
  execFileSync("pnpm", ["add", "--ignore-scripts", "--prefix", prefix, tarball]);
  return {
    temp,
    tarball,
    bin: join(prefix, "node_modules/.bin/savia"),
    path: `${join(prefix, "node_modules/.bin")}:${process.env.PATH}`,
  };
};
const invoke = (path, args, env = {}) =>
  spawnSync("savia", args, { cwd: tmpdir(), encoding: "utf8", env: { PATH: path, ...env } });

test("package:installed-bin", () => {
  const fixture = install();
  try {
    const shim = readFileSync(fixture.bin, "utf8");
    assert.match(shim, /savia-cli\/dist\/cli\.mjs/);
    assert.equal(shim.includes(root), false);
    assert.ok(statSync(fixture.bin).mode & 0o100);
    assert.deepEqual(
      [invoke(fixture.path, ["--help"]).status, invoke(fixture.path, ["--help"]).stdout],
      [
        0,
        "Savia CLI\n\nUsage:\n  savia --help\n  savia --version\n  savia doctor\n\nCommands:\n  doctor  Show local runtime diagnostics.\n",
      ],
    );
  } finally {
    rmSync(fixture.temp, { recursive: true, force: true });
  }
});
test("audit:product-boundary", () =>
  assert.doesNotMatch(
    readFileSync(join(root, "src/cli.mts"), "utf8"),
    /\b(http|api|auth|identity|workspace|finance|sdk|remote)\b/i,
  ));
test("package:static-audit", () => {
  const fixture = install();
  try {
    const production = authored
      .filter((file) => !file.startsWith("test/"))
      .map((file) => readFileSync(join(root, file), "utf8"))
      .join("\n")
      .replace("https://biomejs.dev/schemas/2.2.4/schema.json", "");
    assert.doesNotMatch(production, forbidden);
    assert.match(readFileSync(join(root, "test/network-sentinel.mjs"), "utf8"), /network blocked/);
    const entries = execFileSync("tar", ["-tf", fixture.tarball], { encoding: "utf8" }).trim().split("\n").sort();
    assert.deepEqual(entries, ["package/README.md", "package/dist/cli.mjs", "package/package.json"]);
    const packed = entries
      .map((entry) => execFileSync("tar", ["-xOf", fixture.tarball, entry], { encoding: "utf8" }))
      .join("\n");
    assert.doesNotMatch(packed, forbidden);
    const manifest = JSON.parse(readFileSync(join(root, "package.json")));
    assert.deepEqual(manifest.dependencies ?? {}, {});
    assert.doesNotMatch(readFileSync(join(root, "pnpm-lock.yaml"), "utf8").split("\npackages:")[0], /dependencies:/);
  } finally {
    rmSync(fixture.temp, { recursive: true, force: true });
  }
});
test("process:network-zero-matrix", () => {
  const fixture = install();
  try {
    const log = join(fixture.temp, "network.json");
    for (const args of [
      ["--help"],
      ["--version"],
      ["doctor"],
      [],
      ["-h"],
      ["-v"],
      ["unknown"],
      ["--unknown"],
      ["doctor", "extra"],
      ["unknown", "SECRET=do-not-leak"],
    ]) {
      invoke(fixture.path, args, {
        NODE_OPTIONS: `--import=${new URL("./network-sentinel.mjs", import.meta.url)}`,
        SAVIA_SENTINEL_LOG: log,
      });
      assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), []);
    }
  } finally {
    rmSync(fixture.temp, { recursive: true, force: true });
  }
});
test("package:readme-parity", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.match(readme, /network: disabled/);
  assert.match(
    readme,
    /does not provide finance, network, API, authentication, identity, workspace, SDK, or remote-data behavior/,
  );
});
