# Command reference

[Back to Savia CLI](../README.md)

Local executable and thin client of the Savia API. Account listing, creation, metadata updates, and close are available. Transaction listing, creation, updates, and void are available. Transfer creation and currency exchange are available. Budget show and allocation writes are available. Fund contributions, report runs, export-job metadata creation, balance-forecast Job metadata, and synchronous scenario runs are available. Statement uploads return immediate import-job metadata. Receipt uploads return the accepted receipt, and `receipt show` reads its OCR result. The CLI can list AI providers and agent conversations, ask the workspace agent, and list or revoke MCP grants. It does not provide identity or SDK behavior.

- [Workspace and finance commands](finance.md)
- [Jobs, imports, receipts, AI, and MCP grants](jobs-and-integrations.md)
- [Configuration and environment variables](configuration.md)
- [Authentication and credential storage](authentication.md)
- [Output and exit codes](output.md)

## Commands

| Command | What it does |
| --- | --- |
| `savia --help` | Show usage and options. |
| `savia --version` | Print the installed version. |
| `savia doctor` | Show local runtime diagnostics without networking. |
| `savia api ping` | Check API health. |
| `savia config get` | Print a stored setting. |
| `savia config set` | Store a setting. |
| `savia config unset` | Remove a setting. |
| `savia config list` | List stored settings. |
| `savia config path` | Print the active config path. |
| `savia auth status` | Check authentication. |
| `savia auth logout` | Remove the local credential for the active API. |
| `savia auth login` | Authorize the CLI using a device code. |
| `savia workspace list` | List visible workspaces. |
| `savia workspace use` | Set the active workspace by ID or exact name. |
| `savia workspace show` | Show the active workspace or a workspace by ID. |
| `savia account list` | List accounts. |
| `savia account create` | Create an account after preview and consent. |
| `savia account update` | Update account metadata after preview and consent. |
| `savia account close` | Close an account after preview and consent. |
| `savia transaction list` | List or filter transactions. |
| `savia transaction add` | Add a transaction after preview and consent. |
| `savia transaction update` | Update a transaction after preview and consent. |
| `savia transaction void` | Void a transaction with a reason after preview and consent. |
| `savia transfer create` | Create a transfer after preview and consent. |
| `savia transfer exchange` | Exchange currencies after preview and consent. |
| `savia budget show` | Show a budget by ID. |
| `savia budget allocate` | Write allocations after preview and consent. |
| `savia fund contribute` | Contribute to a fund after preview and consent. |
| `savia report run` | Create a report run, with optional waiting. |
| `savia report export` | Create export-job metadata, with optional waiting; no file download. |
| `savia forecast balance` | Create forecast-job metadata, with optional waiting. |
| `savia scenario run` | Run a scenario and print its result. |
| `savia import` | Upload a statement and print the import-job metadata. |
| `savia receipt scan` | Upload a receipt for OCR. |
| `savia receipt show` | Show a receipt and its OCR result. |
| `savia ai provider list` | List supported AI providers. |
| `savia ai ask` | Ask the workspace agent; approve actions in the web or mobile app. |
| `savia ai conversation list` | List agent conversations. |
| `savia mcp grant list` | List MCP authorization grants. |
| `savia mcp grant revoke` | Revoke an MCP grant after preview and consent. |

## Built-in help

`node dist/cli.mjs --help` prints:

```text
Savia CLI

Usage:
  savia --help
  savia --version
  savia doctor
  savia api ping
  savia config get <key>
  savia config set <key> <value>
  savia config unset <key>
  savia config list
  savia config path
  savia auth status
  savia auth logout
  savia auth login [--scope <scope>]...
  savia workspace list [--cursor <c>] [--all] [--limit <n>] [--output table|json|csv] [--quiet]
  savia workspace use <id|name> [--output table|json|csv] [--quiet]
  savia workspace show [<id>] [--output table|json|csv] [--quiet]
  savia account list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--status active|archived|closed] [--output table|json|csv] [--quiet]
  savia account create --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]
  savia account update <id> --input <file> [--workspace <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]
  savia account close <id> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]
  savia transaction list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--account-id <uuid>] [--category-id <uuid>] [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--status draft|pending|confirmed|reconciled|voided] [--query <text>] [--output table|json|csv] [--quiet]
  savia transaction add --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]
  savia transaction update <id> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]
  savia transaction void <id> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <etag>] [--yes] [--output table|json|csv] [--quiet]
  savia transfer create --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]
  savia transfer exchange --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]
  savia budget show <uuid> [--workspace <uuid>] [--output table|json|csv] [--quiet]
  savia budget allocate <uuid> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--if-match <raw>] [--yes] [--output table|json|csv] [--quiet]
  savia fund contribute <uuid> --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]
  savia report run --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]
  savia report export --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]
  savia forecast balance --input <file> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--wait] [--output table|json|csv] [--quiet]
  savia scenario run <scenarioId> [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]
  savia import --file <path> [--format-hint csv|xlsx|qif|ofx|qfx] [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]
  savia receipt scan --file <path> [--processing savia|external_provider] [--workspace <uuid>] [--idempotency-key <uuid>] [--yes] [--output table|json|csv] [--quiet]
  savia receipt show <uuid> [--workspace <uuid>] [--output table|json|csv] [--quiet]
  savia ai provider list [--workspace <uuid>] [--output table|json|csv] [--quiet]
  savia ai ask "<question>" [--conversation <uuid>] [--workspace <uuid>]
  savia ai conversation list [--workspace <uuid>] [--cursor <c>] [--all] [--limit <1..200>] [--output table|json|csv] [--quiet]
  savia mcp grant list [--cursor <c>] [--all] [--limit <1..200>] [--output table|json|csv] [--quiet]
  savia mcp grant revoke <uuid> [--idempotency-key <uuid>] [--yes]

Commands:
  doctor         Show local runtime diagnostics.
  api ping       Check API connectivity (GET /health).
  config get     Print a stored config value.
  config set     Store a config value.
  config unset   Remove a stored config value.
  config list    List stored config values.
  config path    Print the config file path.
  auth status    Show whether the CLI is authenticated.
  auth logout    Remove the stored Savia CLI credential.
  auth login     Log in via device authorization.
  workspace list List workspaces the token can see.
  workspace use  Set the active workspace by id or exact name.
  workspace show Show the active (or given) workspace.
  account list   List accounts in the selected workspace.
  account create Create an account after preview and consent.
  account update Update account metadata after preview and consent.
  account close  Close an account after preview and consent.
  transaction list List transactions in the selected workspace.
  transaction add Add a transaction after preview and consent.
  transaction update Update a transaction after preview and consent.
  transaction void Void a transaction with a reason after preview and consent.
  transfer create Create a transfer after preview and consent.
  transfer exchange Exchange currencies after preview and consent.
  budget show    Show a budget in the selected workspace.
  budget allocate Write budget allocations after preview and consent.
  fund contribute Contribute to a fund after preview and consent.
  report run     Run a report after preview and consent.
  report export  Create export job metadata after preview and consent.
  forecast balance Create forecast job metadata after preview and consent.
  scenario run   Run a scenario after preview and consent.
  import         Upload a statement after preview and consent.
  receipt scan   Upload a receipt for OCR after preview and consent.
  receipt show   Show a receipt and its OCR result.
  ai provider list List supported AI providers.
  ai ask         Ask the Savia agent; approve actions in the web or mobile app.
  ai conversation list List agent conversations in the selected workspace.
  mcp grant list List MCP authorization grants.
  mcp grant revoke Revoke an MCP grant after preview and consent.

Report run options:
  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.

Report export options:
  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.

Forecast balance options:
  --wait         Poll every 1s for up to 120s after acceptance; cancellation is local only.
```

## Diagnostics and API health

`savia --version` prints `savia 0.1.0`. `savia doctor` prints the local Node.js
version, platform, architecture, and `network: disabled` without an API call.

`savia api ping` calls `GET /health` on the Savia API. On success it prints
`status: ok` and a `time:` line containing an ISO 8601 timestamp.

On failure it prints a single `Error: ...` line to stderr and exits non-zero.
This covers a malformed API response, a network/timeout failure, and a
`application/problem+json` error from the API (its `title`, `code`, and, when
present, `detail` are shown).
