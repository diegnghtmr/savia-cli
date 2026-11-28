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
  "src/cli/args.mts",
  "src/cli/product-args.mts",
  "src/cli/input.mts",
  "src/cli/upload-input.mts",
  "src/cli/sensitive-write.mts",
  "src/command-result.mts",
  "src/commands/account-list.mts",
  "src/commands/account-close.mts",
  "src/commands/account-create.mts",
  "src/commands/account-schema.mts",
  "src/commands/account-update.mts",
  "src/commands/ai-mcp.mts",
  "src/commands/ai-mcp-schema.mts",
  "src/commands/api-ping.mts",
  "src/commands/auth-login.mts",
  "src/commands/auth-logout.mts",
  "src/commands/auth-status.mts",
  "src/commands/config.mts",
  "src/commands/fund-contribute.mts",
  "src/commands/import.mts",
  "src/commands/import-schema.mts",
  "src/commands/receipt.mts",
  "src/commands/receipt-schema.mts",
  "src/commands/report-export.mts",
  "src/commands/export-schema.mts",
  "src/commands/forecast-balance.mts",
  "src/commands/forecast-schema.mts",
  "src/commands/scenario-run.mts",
  "src/commands/scenario-schema.mts",
  "src/commands/report-run.mts",
  "src/commands/report-schema.mts",
  "src/commands/budget-show.mts",
  "src/commands/budget-allocate.mts",
  "src/commands/budget-schema.mts",
  "src/commands/transaction-add.mts",
  "src/commands/transaction-list.mts",
  "src/commands/transaction-schema.mts",
  "src/commands/transaction-update.mts",
  "src/commands/transaction-void.mts",
  "src/commands/transfer-create.mts",
  "src/commands/transfer-exchange.mts",
  "src/commands/transfer-schema.mts",
  "src/commands/workspace.mts",
  "src/config/paths.mts",
  "src/config/schema.mts",
  "src/config/store.mts",
  "src/scopes.mts",
  "src/credentials/errors.mts",
  "src/credentials/file-store.mts",
  "src/credentials/linux-keychain-store.mts",
  "src/credentials/path-lookup.mts",
  "src/credentials/process-runner.mts",
  "src/credentials/resolve-store.mts",
  "src/credentials/resolve-token.mts",
  "src/credentials/store.mts",
  "src/credentials/token.mts",
  "src/credentials/windows-keychain-store.mts",
  "src/http/authenticated-request.mts",
  "src/http/base-url.mts",
  "src/http/client.mts",
  "src/http/errors.mts",
  "src/http/format-error.mts",
  "src/http/pagination.mts",
  "src/http/job-polling.mts",
  "src/http/job-schema.mts",
  "src/http/server-events.mts",
  "src/http/timeout.mts",
  "src/output/intl-format.mts",
  "src/output/render.mts",
  "src/version.mts",
  "test/cli.test.mjs",
  "test/commands/account-list.test.mjs",
  "test/commands/account-close.test.mjs",
  "test/commands/account-create.test.mjs",
  "test/commands/account-update.test.mjs",
  "test/commands/ai-mcp.test.mjs",
  "test/commands/transaction-add.test.mjs",
  "test/commands/transaction-list.test.mjs",
  "test/commands/transaction-update.test.mjs",
  "test/commands/transaction-void.test.mjs",
  "test/commands/transfer-create.test.mjs",
  "test/commands/transfer-exchange.test.mjs",
  "test/commands/budget-show.test.mjs",
  "test/commands/budget-allocate.test.mjs",
  "test/commands/fund-contribute.test.mjs",
  "test/commands/report-export.test.mjs",
  "test/commands/forecast-balance.test.mjs",
  "test/commands/scenario-run.test.mjs",
  "test/commands/import.test.mjs",
  "test/cli/upload-input.test.mjs",
  "test/http/multipart-upload.test.mjs",
  "test/http/job-schema.test.mjs",
  "test/commands/report-run.test.mjs",
  "test/http/job-polling.test.mjs",
  "test/cli/input.test.mjs",
  "test/cli/sensitive-write.test.mjs",
  "test/commands/api-ping.test.mjs",
  "test/commands/auth-login.test.mjs",
  "test/commands/auth-logout.test.mjs",
  "test/commands/auth-status.test.mjs",
  "test/commands/config.test.mjs",
  "test/credentials/keychain-store.test.mjs",
  "test/credentials/resolve-store.test.mjs",
  "test/network-sentinel.test.mjs",
  "test/package.test.mjs",
  "test/network-sentinel.mjs",
  "test/support/fake-api.mjs",
  "test/support/fake-secret-tool.mjs",
  "test/support/run-cli.mjs",
  "test/support/run-cli.test.mjs",
  "tsconfig.json",
];
// T1 (savia-cli HTTP client foundation) relaxation: the CLI now legitimately
// performs real HTTP calls (D7), so literal `fetch(` calls and `https://`
// URLs (e.g. the default API base URL) are expected in production source and
// no longer forbidden. Raw socket / core-HTTP modules stay forbidden: D7
// restricts the CLI to the global `fetch` API only, never Node's lower-level
// networking modules, keeping the zero-dependency HTTP surface small and
// auditable.
const forbidden = /node:(http|https|net|tls|dns|dgram)/i;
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
        'Savia CLI\n\nUsage:\n  savia --help\n  savia --version\n  savia doctor\n  savia api ping\n  savia config get <key>\n  savia config set <key> <value>\n  savia config unset <key>\n  savia config list\n  savia config path\n  savia auth status\n  savia auth logout\n  savia auth login [--scope <scope>]...\n  savia workspace list [--cursor <c>] [--all] [--limit <n>] [--output table|json|csv] [--quiet]\n  savia workspace use <id|name> [--output table|json|csv] [--quiet]\n  savia workspace show [<id>] [--output table|json|csv] [--quiet]\n  savia account list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--status active|archived|closed] [--output table|json|csv] [--quiet]\n  savia account create --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia account update <id> --input <file> [--workspace <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia account close <id> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia transaction list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--account-id <uuid>] [--category-id <uuid>] [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--status draft|pending|confirmed|reconciled|voided] [--query <text>] [--output table|json|csv] [--quiet]\n  savia transaction add --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia transaction update <id> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia transaction void <id> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia transfer create --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia transfer exchange --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia budget show <uuid> [--workspace <uuid>] [--output table|json|csv] [--quiet]\n  savia budget allocate <uuid> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <raw>] [--yes] [--output table|json|csv] [--quiet]\n  savia fund contribute <uuid> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia report run --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]\n  savia report export --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]\n  savia forecast balance --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]\n  savia scenario run <scenarioId> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia import --file <path> [--format-hint csv|xlsx|qif|ofx|qfx] [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia receipt scan --file <path> [--processing savia|external_provider] [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia receipt show <uuid> [--workspace <uuid>] [--output table|json|csv] [--quiet]\n  savia ai provider list [--workspace <uuid>] [--output table|json|csv] [--quiet]\n  savia ai ask "<question>" [--conversation <uuid>] [--workspace <uuid>]\n  savia ai conversation list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--output table|json|csv] [--quiet]\n  savia mcp grant list [--cursor <c>] [--all] [--limit <1..200>] [--output table|json|csv] [--quiet]\n  savia mcp grant revoke <uuid> [--idempotency-key <uuid>] [--yes]\n\nCommands:\n  doctor         Show local runtime diagnostics.\n  api ping       Check API connectivity (GET /health).\n  config get     Print a stored config value.\n  config set     Store a config value.\n  config unset   Remove a stored config value.\n  config list    List stored config values.\n  config path    Print the config file path.\n  auth status    Show whether the CLI is authenticated.\n  auth logout    Remove the stored Savia CLI credential.\n  auth login     Log in via device authorization.\n  workspace list List workspaces the token can see.\n  workspace use  Set the active workspace by id or exact name.\n  workspace show Show the active (or given) workspace.\n  account list   List accounts in the selected workspace.\n  account create Create an account after preview and consent.\n  account update Update account metadata after preview and consent.\n  account close  Close an account after preview and consent.\n  transaction list List transactions in the selected workspace.\n  transaction add Add a transaction after preview and consent.\n  transaction update Update a transaction after preview and consent.\n  transaction void Void a transaction with a reason after preview and consent.\n  transfer create Create a transfer after preview and consent.\n  transfer exchange Exchange currencies after preview and consent.\n  budget show    Show a budget in the selected workspace.\n  budget allocate Write budget allocations after preview and consent.\n  fund contribute Contribute to a fund after preview and consent.\n  report run     Run a report after preview and consent.\n  report export  Create export job metadata after preview and consent.\n  forecast balance Create forecast job metadata after preview and consent.\n  scenario run   Run a scenario after preview and consent.\n  import         Upload a statement after preview and consent.\n  receipt scan   Upload a receipt for OCR after preview and consent.\n  receipt show   Show a receipt and its OCR result.\n  ai provider list List supported AI providers.\n  ai ask         Ask the Savia agent; approve actions in the web or mobile app.\n  ai conversation list List agent conversations in the selected workspace.\n  mcp grant list List MCP authorization grants.\n  mcp grant revoke Revoke an MCP grant after preview and consent.\n\nReport run options:\n  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.\n\nReport export options:\n  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.\n\nForecast balance options:\n  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.\n',
      ],
    );
  } finally {
    rmSync(fixture.temp, { recursive: true, force: true });
  }
});
function listSourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(entryPath);
    return entry.name.endsWith(".mts") ? [entryPath] : [];
  });
}

test("audit:product-boundary", () => {
  // T1 relaxation: the CLI now legitimately performs HTTP calls and exposes
  // an `api ping` command (D7, ADR-0013 slice T1), so "http" and "api" are
  // removed from the forbidden-word list. T3 relaxation: `savia auth
  // status`/`savia auth logout` and the credential store they use (D4) make
  // "auth" a genuine part of this CLI now, so it is dropped here too.
  // identity, finance, sdk, and remote stay forbidden: those product
  // surfaces are still out of scope until their own tasks (T6+ finance, T12
  // sdk/ai; "identity" specifically is never used by this slice, so it
  // stays forbidden as an extra guardrail). The check is also broadened
  // from src/cli.mts alone to every src/**/*.mts module, since the client is
  // now split across several small cohesive files and the entrypoint alone
  // no longer reflects the whole product-boundary surface. T5 relaxation:
  // `savia workspace list/use/show` (D5 Part B, src/commands/workspace.mts)
  // make "workspace" a genuine part of this CLI now, so it is dropped from
  // the forbidden list -- the T4-era `workspace(?!:admin)` negative
  // lookahead is no longer needed either, since every use of the word is
  // now legitimate.
  const forbiddenWords = /\b(identity|finance|sdk|remote)\b/i;
  for (const file of listSourceFiles(join(root, "src"))) {
    assert.doesNotMatch(readFileSync(file, "utf8"), forbiddenWords, file);
  }
});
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
    assert.deepEqual(entries, [
      "package/LICENSE",
      "package/README.md",
      "package/dist/cli.mjs",
      "package/dist/cli/args.mjs",
      "package/dist/cli/input.mjs",
      "package/dist/cli/product-args.mjs",
      "package/dist/cli/sensitive-write.mjs",
      "package/dist/cli/upload-input.mjs",
      "package/dist/command-result.mjs",
      "package/dist/commands/account-close.mjs",
      "package/dist/commands/account-create.mjs",
      "package/dist/commands/account-list.mjs",
      "package/dist/commands/account-schema.mjs",
      "package/dist/commands/account-update.mjs",
      "package/dist/commands/ai-mcp-schema.mjs",
      "package/dist/commands/ai-mcp.mjs",
      "package/dist/commands/api-ping.mjs",
      "package/dist/commands/auth-login.mjs",
      "package/dist/commands/auth-logout.mjs",
      "package/dist/commands/auth-status.mjs",
      "package/dist/commands/budget-allocate.mjs",
      "package/dist/commands/budget-schema.mjs",
      "package/dist/commands/budget-show.mjs",
      "package/dist/commands/config.mjs",
      "package/dist/commands/export-schema.mjs",
      "package/dist/commands/forecast-balance.mjs",
      "package/dist/commands/forecast-schema.mjs",
      "package/dist/commands/fund-contribute.mjs",
      "package/dist/commands/import-schema.mjs",
      "package/dist/commands/import.mjs",
      "package/dist/commands/receipt-schema.mjs",
      "package/dist/commands/receipt.mjs",
      "package/dist/commands/report-export.mjs",
      "package/dist/commands/report-run.mjs",
      "package/dist/commands/report-schema.mjs",
      "package/dist/commands/scenario-run.mjs",
      "package/dist/commands/scenario-schema.mjs",
      "package/dist/commands/transaction-add.mjs",
      "package/dist/commands/transaction-list.mjs",
      "package/dist/commands/transaction-schema.mjs",
      "package/dist/commands/transaction-update.mjs",
      "package/dist/commands/transaction-void.mjs",
      "package/dist/commands/transfer-create.mjs",
      "package/dist/commands/transfer-exchange.mjs",
      "package/dist/commands/transfer-schema.mjs",
      "package/dist/commands/workspace.mjs",
      "package/dist/config/paths.mjs",
      "package/dist/config/schema.mjs",
      "package/dist/config/store.mjs",
      "package/dist/credentials/errors.mjs",
      "package/dist/credentials/file-store.mjs",
      "package/dist/credentials/linux-keychain-store.mjs",
      "package/dist/credentials/path-lookup.mjs",
      "package/dist/credentials/process-runner.mjs",
      "package/dist/credentials/resolve-store.mjs",
      "package/dist/credentials/resolve-token.mjs",
      "package/dist/credentials/store.mjs",
      "package/dist/credentials/token.mjs",
      "package/dist/credentials/windows-keychain-store.mjs",
      "package/dist/http/authenticated-request.mjs",
      "package/dist/http/base-url.mjs",
      "package/dist/http/client.mjs",
      "package/dist/http/errors.mjs",
      "package/dist/http/format-error.mjs",
      "package/dist/http/job-polling.mjs",
      "package/dist/http/job-schema.mjs",
      "package/dist/http/pagination.mjs",
      "package/dist/http/server-events.mjs",
      "package/dist/http/timeout.mjs",
      "package/dist/output/intl-format.mjs",
      "package/dist/output/render.mjs",
      "package/dist/scopes.mjs",
      "package/dist/version.mjs",
      "package/docs/authentication.md",
      "package/docs/commands.md",
      "package/docs/configuration.md",
      "package/docs/finance.md",
      "package/docs/installation.md",
      "package/docs/jobs-and-integrations.md",
      "package/docs/output.md",
      "package/package.json",
    ]);
    const packed = entries
      .map((entry) => execFileSync("tar", ["-xOf", fixture.tarball, entry], { encoding: "utf8" }))
      .join("\n");
    assert.doesNotMatch(packed, forbidden);
    const manifest = JSON.parse(execFileSync("tar", ["-xOf", fixture.tarball, "package/package.json"]));
    assert.equal(manifest.private, true);
    assert.equal(manifest.license, "MIT");
    assert.equal(manifest.description, "Command-line client for the Savia API.");
    assert.deepEqual(manifest.repository, { type: "git", url: "git+https://github.com/diegnghtmr/savia-cli.git" });
    assert.equal(manifest.homepage, "https://github.com/diegnghtmr/savia-cli#readme");
    assert.deepEqual(manifest.keywords, ["savia", "cli", "personal-finance"]);
    assert.deepEqual(manifest.files, ["dist", "README.md", "docs"]);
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
      ["auth"],
      ["auth", "unknown"],
      ["fund"],
      ["fund", "unknown"],
      ["fund", "list"],
      ["fund", "show"],
      ["fund", "create"],
      ["report"],
      ["report", "unknown"],
      ["report", "list"],
      ["report", "show"],
      ["report", "export"],
      ["report", "export", "--if-match", "etag"],
      ["report", "export", "--download"],
      ["report", "export", "--output-file", "file"],
      ["report", "download"],
      ["forecast"],
      ["forecast", "unknown"],
      ["forecast", "show"],
      ["forecast", "balance"],
      ["forecast", "balance", "--if-match", "etag"],
      ["forecast", "balance", "--download"],
      ["forecast", "balance", "--output-file", "file"],
      ["scenario"],
      ["scenario", "unknown"],
      ["scenario", "list"],
      ["scenario", "show"],
      ["scenario", "status"],
      ["scenario", "cancel"],
      ["scenario", "download"],
      ["scenario", "run"],
      ["import"],
      ["import", "--file"],
      ...[
        ["--input", "private-file"],
        ["--wait"],
        ["--if-match", "private-etag"],
        ["--cursor", "private-cursor"],
        ["--all"],
        ["--commit"],
        ["--rollback"],
        ["--format-hint", "null"],
        ["--format-hint", "pdf"],
      ].map((flags) => ["import", "--file", "private-file", ...flags]),
      ...[
        ["--input", "private-file"],
        ["--wait"],
        ["--if-match", "private-etag"],
        ["--assumptions", "{}"],
        ["--download"],
        ["--output-file", "private-file"],
        ["--poll-interval", "1"],
        ["--wait-timeout", "1"],
      ].map((flags) => ["scenario", "run", "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d", ...flags]),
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
test("package:docker-recipe", () => {
  const dockerfile = readFileSync(join(root, "Dockerfile.cli"), "utf8");
  const [build, runtime] = dockerfile.split(/^FROM node:24\.18\.0-slim AS runtime$/m);
  assert.match(build, /^FROM node:24\.18\.0-slim AS build$/m);
  assert.match(build, /^COPY package\.json pnpm-lock\.yaml \.\/$/m);
  assert.match(build, /^RUN corepack enable && pnpm install --frozen-lockfile$/m);
  assert.match(build, /^RUN pnpm run build$/m);
  assert.ok(runtime, "expected a separate, pinned runtime stage");
  assert.match(runtime, /^WORKDIR \/app$/m);
  assert.deepEqual(runtime.match(/^(?:COPY|ADD) .+$/gm), [
    "COPY --from=build /app/dist ./dist",
    "COPY --from=build /app/package.json ./package.json",
  ]);
  assert.match(runtime, /^USER node$/m);
  assert.match(runtime, /^ENTRYPOINT \["node","\/app\/dist\/cli\.mjs"\]$/m);

  const context = readFileSync(join(root, ".dockerignore"), "utf8").trim().split("\n");
  assert.deepEqual(context, ["*", "!package.json", "!pnpm-lock.yaml", "!tsconfig.json", "!src/", "!src/**"]);
});

test("package:readme-parity", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  assert.match(readme, /network: disabled/);
  assert.match(readme, /\]\(docs\/commands\.md\)/);
  const reference = readFileSync(join(root, "docs/commands.md"), "utf8");
  const help = spawnSync(process.execPath, [join(root, "dist/cli.mjs"), "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.equal(help.stderr, "");
  const usage = help.stdout.split("\nUsage:\n")[1].split("\n\n")[0];
  const commands = Array.from(usage.matchAll(/^ {2}savia ([a-z]+(?: [a-z]+)*|--[a-z]+)/gm), ([, command]) => command);
  const documented = Array.from(reference.matchAll(/^\| `savia ([^`]+)` \| /gm), ([, command]) => command);
  assert.deepEqual(documented, commands);
  const documentedHelp = reference.match(/```text\n(Savia CLI\n[\s\S]*?)```/)?.[1];
  assert.equal(documentedHelp, help.stdout);
  assert.match(reference, /Account listing, creation, metadata updates, and close are available/);
  assert.match(reference, /does not provide identity or SDK behavior/);
  assert.match(reference, /savia account list/);
  assert.match(reference, /savia transaction list/);
  assert.match(reference, /savia transaction add --input/);
  assert.match(reference, /Transaction listing, creation, updates, and void are available/);
  assert.match(reference, /savia transaction void <id> --input/);
  assert.match(reference, /Transfer creation and currency exchange are available/);
  assert.match(reference, /savia transfer exchange --input/);
  assert.match(reference, /savia budget show <uuid>/);
  assert.match(reference, /savia scenario run <scenarioId>/);
  assert.match(reference, /savia import --file <path>/);
  assert.match(reference, /savia transfer create --input/);
  assert.match(reference, /savia transaction update <id> --input/);
  const finance = readFileSync(join(root, "docs/finance.md"), "utf8");
  assert.match(finance, /preserve their original timestamp and offset/);
  assert.match(reference, /savia api ping/);
  assert.match(reference, /savia auth status/);
  assert.match(reference, /savia auth login/);
  assert.match(reference, /savia auth logout/);
  assert.match(reference, /savia workspace list/);
  assert.match(reference, /savia workspace use/);
  assert.match(reference, /savia workspace show/);
});
