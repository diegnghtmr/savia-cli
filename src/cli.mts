#!/usr/bin/env node
import type { CommandResult } from "./command-result.mjs";
import { runAccountClose } from "./commands/account-close.mjs";
import { runAccountCreate } from "./commands/account-create.mjs";
import { runAccountList } from "./commands/account-list.mjs";
import { runAccountUpdate } from "./commands/account-update.mjs";
import {
  runAiAsk,
  runAiConversationList,
  runAiProviderList,
  runMcpGrantList,
  runMcpGrantRevoke,
} from "./commands/ai-mcp.mjs";
import { runApiPing } from "./commands/api-ping.mjs";
import { runAuthLogin } from "./commands/auth-login.mjs";
import { runAuthLogout } from "./commands/auth-logout.mjs";
import { runAuthStatus } from "./commands/auth-status.mjs";
import { runBudgetAllocate } from "./commands/budget-allocate.mjs";
import { runBudgetShow } from "./commands/budget-show.mjs";
import { runConfigGet, runConfigList, runConfigPath, runConfigSet, runConfigUnset } from "./commands/config.mjs";
import { runForecastBalance } from "./commands/forecast-balance.mjs";
import { runFundContribute } from "./commands/fund-contribute.mjs";
import { runImport } from "./commands/import.mjs";
import { runReceiptScan, runReceiptShow } from "./commands/receipt.mjs";
import { runReportExport } from "./commands/report-export.mjs";
import { runReportRun } from "./commands/report-run.mjs";
import { runScenarioRun } from "./commands/scenario-run.mjs";
import { runTransactionAdd } from "./commands/transaction-add.mjs";
import { runTransactionList } from "./commands/transaction-list.mjs";
import { runTransactionUpdate } from "./commands/transaction-update.mjs";
import { runTransactionVoid } from "./commands/transaction-void.mjs";
import { runTransferCreate } from "./commands/transfer-create.mjs";
import { runTransferExchange } from "./commands/transfer-exchange.mjs";
import { runWorkspaceList, runWorkspaceShow, runWorkspaceUse } from "./commands/workspace.mjs";
import { getVersion } from "./version.mjs";

const help =
  'Savia CLI\n\nUsage:\n  savia --help\n  savia --version\n  savia doctor\n  savia api ping\n  savia config get <key>\n  savia config set <key> <value>\n  savia config unset <key>\n  savia config list\n  savia config path\n  savia auth status\n  savia auth logout\n  savia auth login [--scope <scope>]...\n  savia workspace list [--cursor <c>] [--all] [--limit <n>] [--output table|json|csv] [--quiet]\n  savia workspace use <id|name> [--output table|json|csv] [--quiet]\n  savia workspace show [<id>] [--output table|json|csv] [--quiet]\n  savia account list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--status active|archived|closed] [--output table|json|csv] [--quiet]\n  savia account create --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia account update <id> --input <file> [--workspace <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia account close <id> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia transaction list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--account-id <uuid>] [--category-id <uuid>] [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--status draft|pending|confirmed|reconciled|voided] [--query <text>] [--output table|json|csv] [--quiet]\n  savia transaction add --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia transaction update <id> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia transaction void <id> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]\n  savia transfer create --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia transfer exchange --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia budget show <uuid> [--workspace <uuid>] [--output table|json|csv] [--quiet]\n  savia budget allocate <uuid> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <raw>] [--yes] [--output table|json|csv] [--quiet]\n  savia fund contribute <uuid> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia report run --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]\n  savia report export --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]\n  savia forecast balance --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]\n  savia scenario run <scenarioId> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia import --file <path> [--format-hint csv|xlsx|qif|ofx|qfx] [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia receipt scan --file <path> [--processing savia|external_provider] [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]\n  savia receipt show <uuid> [--workspace <uuid>] [--output table|json|csv] [--quiet]\n  savia ai provider list [--workspace <uuid>] [--output table|json|csv] [--quiet]\n  savia ai ask "<question>" [--conversation <uuid>] [--workspace <uuid>]\n  savia ai conversation list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--output table|json|csv] [--quiet]\n  savia mcp grant list [--cursor <c>] [--all] [--limit <1..200>] [--output table|json|csv] [--quiet]\n  savia mcp grant revoke <uuid> [--idempotency-key <uuid>] [--yes]\n\nCommands:\n  doctor         Show local runtime diagnostics.\n  api ping       Check API connectivity (GET /health).\n  config get     Print a stored config value.\n  config set     Store a config value.\n  config unset   Remove a stored config value.\n  config list    List stored config values.\n  config path    Print the config file path.\n  auth status    Show whether the CLI is authenticated.\n  auth logout    Remove the stored Savia CLI credential.\n  auth login     Log in via device authorization.\n  workspace list List workspaces the token can see.\n  workspace use  Set the active workspace by id or exact name.\n  workspace show Show the active (or given) workspace.\n  account list   List accounts in the selected workspace.\n  account create Create an account after preview and consent.\n  account update Update account metadata after preview and consent.\n  account close  Close an account after preview and consent.\n  transaction list List transactions in the selected workspace.\n  transaction add Add a transaction after preview and consent.\n  transaction update Update a transaction after preview and consent.\n  transaction void Void a transaction with a reason after preview and consent.\n  transfer create Create a transfer after preview and consent.\n  transfer exchange Exchange currencies after preview and consent.\n  budget show    Show a budget in the selected workspace.\n  budget allocate Write budget allocations after preview and consent.\n  fund contribute Contribute to a fund after preview and consent.\n  report run     Run a report after preview and consent.\n  report export  Create export job metadata after preview and consent.\n  forecast balance Create forecast job metadata after preview and consent.\n  scenario run   Run a scenario after preview and consent.\n  import         Upload a statement after preview and consent.\n  receipt scan   Upload a receipt for OCR after preview and consent.\n  receipt show   Show a receipt and its OCR result.\n  ai provider list List supported AI providers.\n  ai ask         Ask the Savia agent; approve actions in the web or mobile app.\n  ai conversation list List agent conversations in the selected workspace.\n  mcp grant list List MCP authorization grants.\n  mcp grant revoke Revoke an MCP grant after preview and consent.\n\nReport run options:\n  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.\n\nReport export options:\n  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.\n\nForecast balance options:\n  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.\n';
const invalid = "Error: invalid invocation.\nRun 'savia --help' for usage.\n";

function ok(stdout: string): CommandResult {
  return { stdout, stderr: "", exitCode: 0 };
}

async function dispatch(): Promise<CommandResult | undefined> {
  const args = process.argv.slice(2);
  if (args[0] === "import") return runImport(args.slice(1));
  if (args.length === 1) {
    switch (args[0]) {
      case "--help":
        return ok(help);
      case "--version":
        return ok(`savia ${getVersion()}\n`);
      case "doctor":
        return ok(
          `node: ${process.version}\nplatform: ${process.platform}\narch: ${process.arch}\nnetwork: disabled\n`,
        );
      default:
        return undefined;
    }
  }
  if (args.length === 2 && args[0] === "api" && args[1] === "ping") return runApiPing();
  if (args[0] === "config") {
    const [, sub, ...rest] = args;
    if (sub === "path" && rest.length === 0) return runConfigPath();
    if (sub === "list" && rest.length === 0) return runConfigList();
    if (sub === "get" && rest.length === 1) return runConfigGet(rest[0]);
    if (sub === "set" && rest.length === 2) return runConfigSet(rest[0], rest[1]);
    if (sub === "unset" && rest.length === 1) return runConfigUnset(rest[0]);
    return undefined;
  }
  if (args[0] === "auth") {
    const [, sub, ...rest] = args;
    if (sub === "status" && rest.length === 0) return runAuthStatus();
    if (sub === "logout" && rest.length === 0) return runAuthLogout();
    if (sub === "login") return runAuthLogin(rest);
    return undefined;
  }
  if (args[0] === "ai") {
    const [, sub, action, ...rest] = args;
    if (sub === "ask") return runAiAsk(args.slice(2));
    if (sub === "provider" && action === "list") return runAiProviderList(rest);
    if (sub === "conversation" && action === "list") return runAiConversationList(rest);
    return undefined;
  }
  if (args[0] === "mcp") {
    const [, sub, action, ...rest] = args;
    if (sub === "grant" && action === "list") return runMcpGrantList(rest);
    if (sub === "grant" && action === "revoke") return runMcpGrantRevoke(rest);
    return undefined;
  }
  if (args[0] === "receipt") {
    const [, sub, ...rest] = args;
    if (sub === "scan") return runReceiptScan(rest);
    if (sub === "show") return runReceiptShow(rest);
    return undefined;
  }
  if (args[0] === "scenario") {
    const [, sub, ...rest] = args;
    if (sub === "run") return runScenarioRun(rest);
    return undefined;
  }
  if (args[0] === "forecast") {
    const [, sub, ...rest] = args;
    if (sub === "balance") return runForecastBalance(rest);
    return undefined;
  }
  if (args[0] === "budget") {
    const [, sub, ...rest] = args;
    if (sub === "show") return runBudgetShow(rest);
    if (sub === "allocate") return runBudgetAllocate(rest);
    return undefined;
  }
  if (args[0] === "fund") {
    const [, sub, ...rest] = args;
    if (sub === "contribute") return runFundContribute(rest);
    return undefined;
  }
  if (args[0] === "report") {
    const [, sub, ...rest] = args;
    if (sub === "run") return runReportRun(rest);
    if (sub === "export") return runReportExport(rest);
    return undefined;
  }
  if (args[0] === "transfer") {
    const [, sub, ...rest] = args;
    if (sub === "create") return runTransferCreate(rest);
    if (sub === "exchange") return runTransferExchange(rest);
    return undefined;
  }
  if (args[0] === "transaction") {
    const [, sub, ...rest] = args;
    if (sub === "list") return runTransactionList(rest);
    if (sub === "add") return runTransactionAdd(rest);
    if (sub === "update") return runTransactionUpdate(rest);
    if (sub === "void") return runTransactionVoid(rest);
    return undefined;
  }
  if (args[0] === "account") {
    const [, sub, ...rest] = args;
    if (sub === "list") return runAccountList(rest);
    if (sub === "create") return runAccountCreate(rest);
    if (sub === "update") return runAccountUpdate(rest);
    if (sub === "close") return runAccountClose(rest);
    return undefined;
  }
  if (args[0] === "workspace") {
    const [, sub, ...rest] = args;
    if (sub === "list") return runWorkspaceList(rest);
    if (sub === "use") return runWorkspaceUse(rest);
    if (sub === "show") return runWorkspaceShow(rest);
    return undefined;
  }
  return undefined;
}

try {
  const result = await dispatch();
  if (result === undefined) {
    process.stderr.write(invalid);
    process.exitCode = 2;
  } else {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exitCode = result.exitCode;
  }
} catch {
  process.stderr.write("Error: internal failure.\n");
  process.exitCode = 1;
}
