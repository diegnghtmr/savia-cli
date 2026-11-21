# Savia CLI

Local executable and thin client of the Savia API. Account listing, creation, metadata updates, and close are available. Transaction listing, creation, updates, and void are available. Transfer creation and currency exchange are available. Budget show and allocation writes are available. Fund contributions, report runs, export-job metadata creation, balance-forecast Job metadata, and synchronous scenario runs are available. Statement uploads return immediate import-job metadata. Receipt uploads return the accepted receipt, and `receipt show` reads its OCR result. The CLI can list AI providers and agent conversations, ask the workspace agent, and list or revoke MCP grants. It does not provide identity or SDK behavior.

## Install

### From source

From the repository root, use Node.js 24.18.0 and the pnpm version pinned in
`package.json` (11.15.1). The build uses a locally cached Corepack release of
pnpm and a pnpm store populated with the locked development dependencies:

```sh
export COREPACK_ENABLE_NETWORK=0
corepack enable
pnpm install --offline --frozen-lockfile
pnpm run build
node dist/cli.mjs --help
```

### From a local tarball

After building from source, package the current version and install it locally
with npm:

```sh
npm pack
npm install --offline --global ./savia-cli-0.1.0.tgz
savia --version
```

The tarball contains the compiled `dist/`, this README, and the package
manifest; it has no runtime dependencies. `"private": true` prevents registry
publication but does not prevent local packaging or installation. The repository
provides no license file or package license declaration.

### Docker usage

`Dockerfile.cli` defines a non-root runtime recipe. The base image is pinned
by the `node:24.18.0-slim` tag, not by digest; no registry lookup was performed.
This repository does not build or publish an image. If an authorized
`savia-cli:0.1.0` image is already present locally, use `--pull=never` to prevent
a registry pull. The example uses Linux host networking so the container can
reach a local API on host loopback:

```sh
config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/savia-docker"
mkdir -p "$config_dir"
chmod 700 "$config_dir"
docker run --pull=never --rm -it --network host \
  --env SAVIA_API_URL=http://127.0.0.1:3000 \
  --env SAVIA_CONFIG_DIR=/config \
  --mount "type=bind,source=$config_dir,target=/config" \
  savia-cli:0.1.0 api ping
```

Create a dedicated config directory owned and writable by the image's non-root
`node` user (UID 1000). The mount persists the config and file-backed
credentials across runs. The image does not include a system keychain tool, so
credentials stored inside it use the unencrypted file backend; protect the
mounted directory. Host networking is not available in all Docker setups; if
you use a different network, choose a reachable local HTTPS API URL rather than
using plain HTTP for a non-loopback hostname.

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

`savia --help` prints:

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

`savia --version` prints `savia 0.1.0`.

`savia doctor` prints local, network-free diagnostics:

```text
node: <process.version>
platform: <process.platform>
arch: <process.arch>
network: disabled
```

`savia api ping` calls `GET /health` on the Savia API and prints:

```text
status: ok
time: <ISO 8601 timestamp>
```

On failure it prints a single `Error: ...` line to stderr and exits non-zero.
This covers a malformed API response, a network/timeout failure, and a
`application/problem+json` error from the API (its `title`, `code`, and, when
present, `detail` are shown).

### Budget show

`savia budget show <uuid>` makes one authenticated `GET /v1/budgets/{id}`
with `X-Workspace-Id` from `--workspace` or the active workspace config. The
CLI token needs `budgets:read`. An explicit budget UUID is required; there
is no default/current-budget lookup, pagination, query, consent or write.
The command makes one attempt, without automatic retries.

`--output json` preserves the entire validated Budget, including all
allocations, signed integer Money strings (even huge values and leading
zeros), nullable or omitted rollover targets, and original calendar dates.
`--quiet` takes precedence over the output format and prints the returned
budget ID, not necessarily the requested ID. Table and CSV provide a
singleton summary with ID, NAME, METHOD, PERIOD START, PERIOD END, CURRENCY,
and VERSION columns; allocation details are available in raw JSON only.
Summary names escape terminal controls and CSV fields use the existing
quoting rules. No derived utilization, projection, totals, period-order,
positivity or currency-matching business rules are calculated locally.
ETag is not displayed. Budget allocation and fund contribution commands
are not included in this read-only command.

### Budget allocate

`savia budget allocate <uuid> --input <file>` sends exactly one authenticated
`PUT /v1/budgets/{id}/allocations`. The token needs `budgets:write` and the
workspace comes from `--workspace` or active workspace config. There is no
lookup GET, automatic retry, or compensating write.

The input must be a regular file containing a fatal-UTF-8-decoded JSON object,
at most 64 KiB (65,536 bytes). Its only root field is the required `allocations`
array, which may be empty. Each entry requires `categoryId` (UUID), `planned`
(Money), and `rolloverPolicy` (`none`, `surplus`, `deficit`, `both`, `to_savings`,
`to_fund`, or `to_category`). The only optional entry field is
`rolloverTargetId`, a UUID or null. Money has exactly `amountMinor` (a signed
integer string) and `currency` (three uppercase ASCII letters). Extra fields
at any level are rejected. Huge values, negative amounts, leading zeros,
different currencies, and repeated categories are preserved without sums,
normalization, eligibility checks, target-policy rules, or reordering. The
server owns business semantics; the CLI does not infer merge or deletion rules.

```json
{
  "allocations": [
    {
      "categoryId": "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      "planned": { "amountMinor": "-000125000", "currency": "COP" },
      "rolloverPolicy": "to_category",
      "rolloverTargetId": null
    }
  ]
}
```

Supply `--idempotency-key <uuid>` or let the command generate one UUID once.
The same key appears in the preview and request. Optional `--if-match <raw>`
is passed unchanged (including quotes); it must be a nonblank transportable
HTTP field value, without imposing ETag grammar. `budget show` does not accept
this write-only flag.

Before consent or network writes, the command flushes an escaped PUT/path,
workspace, key, and complete raw payload preview to stderr, even with `--yes`
or `--quiet`. A TTY requires explicit `yes`; refusal, EOF, or Ctrl+C cancels
with exit `130` and no request. Noninteractive use requires `--yes` (otherwise
exit `2` with no request). Preview failure cannot authorize a write.

The response must satisfy the existing strict Budget contract. JSON preserves
the complete returned singleton, quiet prints its returned ID, and table/CSV
use the same summary columns as `budget show`. No request/response equality
or financial calculations are imposed. Generic JSON 2xx responses are accepted;
empty 204 and malformed success bodies fail with exit `1`. Missing, expired,
or rejected credentials exit `3` (401 uses the fixed authentication message);
403 exits `6`, 404 exits `7`, 409/412/422 exit `8`, 429 exits `9`, and server
errors exit `10`. Other failures exit `1`, without retrying.

### Fund contribute

`savia fund contribute <uuid> --input <file>` sends one authenticated
`POST /v1/funds/{fundId}/contributions`. The CLI token needs **both**
`transactions:write` and `budgets:write`; authorization remains server-owned,
without local scope grants or credential-scope eligibility checks. The workspace
comes from `--workspace` or active workspace config. `--if-match` is not accepted
and no If-Match header is sent. There is no lookup, automatic retry, or
compensating write, including after a timeout or dropped connection.

The input must be a regular file containing a UTF-8 JSON object of at most
64 KiB (65,536 bytes); invalid UTF-8 is rejected. Exactly three fields are
required: `accountId` (UUID), `amount` (Money), and `occurredAt` (a calendar-valid
date-time with a timezone). The only optional field is `notes`, null or a string
of at most 500 Unicode code points. Money contains exactly `amountMinor` (a
signed integer string) and `currency` (three uppercase ASCII letters). Extra
fields are rejected. Signed zero, huge amounts, leading zeros, timestamp offsets,
and omitted or nullable notes are preserved without financial calculations,
positivity rules, currency eligibility, or fund/account eligibility checks.

For example, save this as `contribution.json`:

```json
{
  "accountId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "amount": { "amountMinor": "-000125000", "currency": "COP" },
  "occurredAt": "2024-02-29T23:45:01.123456-05:00",
  "notes": null
}
```

```sh
savia fund contribute 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input contribution.json --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --yes --output json
```

Supply `--idempotency-key <uuid>` or let the command generate one UUID once.
The command flushes an escaped POST/path, workspace, key, and payload preview
to stderr before consent or a write, even with `--yes` or `--quiet`. A TTY
requires explicit `yes`; refusal, EOF, or Ctrl+C cancels with exit `130` and
no request. Noninteractive use requires `--yes` (otherwise exit `2` with no
request). The preview and request use the same key. If you deliberately repeat
an operation, retain and explicitly reuse its key rather than silently creating
a new one; the CLI does not automatically resend or promise backend replay or
atomicity behavior. Preview failure cannot authorize a write. Local config and
credentials are not changed.

The response is a bare, strict Transaction, not an envelope. Any valid Transaction
type is accepted without enforcing request/response equality. JSON preserves the
complete returned transaction; quiet prints its returned ID. Table and CSV use
the existing transaction columns and localized Money formatting, preserve the
returned timestamp, and escape display controls. Generic valid JSON 2xx responses
are accepted, including 200 and 202; empty 204 or malformed success bodies exit
`1`. Missing workspace exits `1`, invalid invocation/input exits `2`, missing,
expired, or rejected credentials exit `3` (401 uses the fixed authentication
message), and HTTP errors use the shared exit-code table below. No failure is
automatically retried.

### Report run

`savia report run --input <file>` sends one authenticated, workspace-scoped
`POST /v1/report-runs`. CLI tokens need `reports:read`; authorization and report
eligibility remain server-owned. The workspace comes from `--workspace` or active
workspace config. There are no positional IDs, inline preset flags, query flags,
or `--if-match`, and no If-Match header is sent. Creation is keyed and never
retried automatically, including after a timeout, socket drop or server error.

The input must be a regular UTF-8 JSON object of at most **65,536 bytes**; invalid
UTF-8 is rejected. `format` is required and must be `json`, `csv` or `pdf`.
Exactly one selector **key must be present**: `definitionId` (UUID or null), or
`preset` (one of the following values or null):

`monthly_summary`, `cash_flow`, `expenses`, `income`, `budget`, `net_worth`,
`debts`, `funds`, `family_workspace`, `multi_currency`, `forecast`,
`period_comparison`.

A single null selector is valid: `{"definitionId":null,"format":"json"}` and
`{"preset":null,"format":"csv"}` both satisfy the contract. Both selector keys,
even both null, are invalid; neither key is also invalid. Optional `filters` is
an open JSON object (not null or an array), allowing arbitrary nested JSON
properties. No date-range, financial-limit or filter business rules are added.
Unknown top-level properties are rejected; input is not normalized or redacted.

Example `report.json`:

```json
{
  "preset": "monthly_summary",
  "format": "pdf",
  "filters": { "period": "2026-01", "categories": [] }
}
```

```sh
# Interactive preview and explicit consent; return immediately after acceptance.
savia report run --input report.json
# Automation: keep preview, then optionally wait for a terminal report resource.
savia report run --input report.json --yes --wait --output json
# Deliberate replay attempt: preserve the recorded key and original inputs.
savia report run --input report.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

Supply `--idempotency-key <uuid>` or let the CLI generate one UUID once. The
same key appears in the flushed stderr preview and request. Method/path,
workspace, key and escaped payload always preview before consent or POST, even
with `--yes` or `--quiet`; protect captured stderr because it contains report
filters. A TTY requires explicit `yes`. Refusal, EOF or Ctrl+C during confirmation
sends no request and exits `130`. Noninteractive use without `--yes` exits `2`
with no request. Preview failure cannot authorize creation. Config and
credentials are unchanged.

The response is a strict **ReportRun**, not a generic job or report rows.
Required metadata: UUID `id`, `status` (`queued`, `processing`, `completed`,
`failed`), `format` (`json`, `csv`, `pdf`), and calendar-valid `createdAt` with
a timezone. Optional nullable metadata: UUID `definitionId`/`snapshotId`, string
`preset` (not restricted to the request preset enum), URI `downloadUrl`, and
date-time `expiresAt`. Extra response fields are rejected. Returned ID, format
and other metadata need not equal request values. Generic valid JSON 2xx bodies
remain accepted, including 200/201/202; empty 204 or malformed bodies fail.

**Output:** JSON preserves the complete returned record, including original
timestamps, offsets, fractional seconds, nulls and omissions. Quiet prints the
returned report-run ID. Table/CSV show only `ID`, `STATUS`, `FORMAT`, `CREATED AT`,
using the validated raw timestamp rather than financial or timezone formatting.
Optional preset text and download links are not summary cells. A URI is
structural metadata, not permission to forward credentials or retrieve content:
the CLI never fetches a download link or saves a report file.

**Waiting is opt-in:** the default prints the accepted resource immediately,
without a GET. Queued, processing and completed resources exit `0`; failed
resources are printed with a fixed failure diagnostic and exit `1`. With
`--wait`, an already completed or failed resource still needs no GET. Otherwise,
GETs target only `/v1/report-runs/{returnedId}` at the configured API origin,
with authentication and workspace headers but no idempotency key or query.
Polling starts after a one-second sleep and proceeds sequentially every second.
Only queued/processing continue; completed/failed are terminal.

The overall waiting deadline is **120 seconds after acceptance**, separate from
the creation request's configured timeout (default 30 seconds). Each sleep and
GET is bounded by the remaining waiting budget, and each GET also respects the
configured request timeout. No request starts after cancellation or deadline.
Any GET API, transport or schema error stops immediately: no transient retry,
creation replay or compensating write occurs. Timeout exits `1`; HTTP failures
retain the shared exit codes, including fixed authentication text for 401.

Ctrl+C after acceptance cancels **local waiting only** (exit `130`), not the
server report run. Waiting failure, timeout or cancellation prints the last
validated resource and its accepted ID recovery diagnostic; it never claims
that no write was sent or that the server job was cancelled. The server continues
independently. Record the accepted ID and preview key for recovery. A deliberate
retry must explicitly reuse the key and original payload/workspace/API; a new
key is not a replay guarantee. The CLI does not promise backend exactly-once
behavior, replay availability, or report eligibility, and local tests do not
prove production integration.

Report downloads remain future work; a report preset named
`forecast` is distinct from the metadata-only `forecast balance` command described
below. Metadata-only export creation is described next.

### Report export: create metadata, not files

`savia report export --input <file>` sends one authenticated, workspace-scoped
`POST /v1/export-jobs` and prints the returned **ExportJob metadata**. It does not
retrieve, open or save export content. Select the workspace with `--workspace`
or active workspace config. There are no positional IDs, inline format/resource/
date filters, `--if-match`, download flags or output-file flags. No query or
If-Match header is sent.

**Authorization differs between creation and waiting:** POST requires
`reports:write`; optional waiting GETs require `reports:read`. Default
`savia auth login` requests read scopes only, not `reports:write`. Request the
needed scopes explicitly through the existing login flow, for example:

```sh
savia auth login --scope reports:write --scope reports:read
```

The server owns authorization and export eligibility. The command does not
locally reject a stored scope list, add scopes, log in, refresh credentials or
grant privileges. `--yes` bypasses confirmation only; it never grants a scope.
An API 403 retains exit `6`, including any required scope named by the server.

Input must be a regular UTF-8 JSON object of at most **65,536 bytes**. Invalid
UTF-8 is rejected. Required `format` is `csv`, `json_backup` or `xlsx`. Optional
nonnullable `resource` is `all`, `transactions`, `accounts`, `budgets`, `debts`
or `report`. Independent optional fields are nullable UUID `resourceId` and
nullable calendar dates `from`/`to` (`YYYY-MM-DD`). Unknown top-level properties
are rejected. No resource default, resourceId dependency, format/resource pairing,
date ordering, minimum date, or business rule is inferred. Format alone is valid;
null and omitted optionals remain distinct, and reversed valid dates are forwarded
unchanged.

Example `export.json`:

```json
{
  "format": "json_backup",
  "resource": "all",
  "resourceId": null,
  "from": null,
  "to": null
}
```

```sh
# Interactive: preview, then explicitly confirm creation; return immediately.
savia report export --input export.json
# Automation: preview remains on stderr; optionally wait for terminal metadata.
savia report export --input export.json --yes --wait --output json
# Deliberate retry attempt: retain the recorded key and all original inputs.
savia report export --input export.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

Supply `--idempotency-key <uuid>` or let the command generate one UUID once.
Method/path, workspace, that same key and the complete escaped payload are flushed
to stderr before consent or POST, including with `--yes`/`--quiet`. Protect
captured previews. Explicit TTY `yes` is required without `--yes`; refusal, EOF
or Ctrl+C during confirmation sends no request and exits `130`. Noninteractive
use without `--yes` exits `2` with no request. Preview failure cannot authorize
creation. Local config and credentials are not changed, and no automatic POST
retry or compensating write occurs after timeout, drop or API failure.

The strict response contains required UUID `id`, `status` (`queued`, `processing`,
`completed`, `failed`), `format` (`csv`, `json_backup`, `xlsx`) and calendar-valid
`createdAt` with a timezone. Optional nullable fields are URI `downloadUrl` and
date-time `expiresAt`; no report-run fields, progress, rows or error payload are
invented. A completed job need not have a download URL. Returned ID and format
need not match the request. Generic valid JSON 2xx handling remains, including
200/201/202; empty 204 and malformed successful bodies fail with exit `1`.

JSON preserves the complete validated record, raw timestamps/offsets/fractions,
nulls and omissions. Quiet prints the returned export ID. Table/CSV show only
`ID`, `STATUS`, `FORMAT`, `CREATED AT`, retaining the raw timestamp without
financial or timezone formatting. Link values may contain sensitive metadata:
protect captured JSON. Structural URI validation accepts non-HTTP schemes but
never authorizes fetching a link, forwarding credentials, opening a browser or
saving a file. Even a completed job remains metadata-only output.

**Default is immediate:** queued, processing and completed metadata exit `0`,
without a GET. Failed metadata is still printed with a fixed diagnostic and exit
`1`. With `--wait`, an initially completed/failed job also needs no GET. Otherwise,
the first GET follows a one-second sleep, then polling is sequential every second
at `/v1/export-jobs/{returnedId}` on the configured API origin, with auth/workspace
headers and no key, query or body. Only queued/processing continue; completed/
failed are terminal.

The waiting deadline is **120 seconds after acceptance**, independent of the
creation request timeout (default 30 seconds). Waiting sleeps and GETs are bounded
by that deadline. GETs also retain the configured per-request timeout, or the
transport's 30-second default when no override is set; cancellation signals prevent
a fresh request timeout from extending the wait deadline. Any GET API, transport
or schema error stops immediately, without transient retries or POST replay.

Waiting failure, timeout or local Ctrl+C prints the last validated metadata and:

```text
Export job <accepted ID> was accepted; the server continues independently. No automatic retry.
```

Timeout exits `1`; local waiting cancellation exits `130`. API failures retain the
shared exit mappings, including fixed authentication text for 401 (exit `3`).
Cancellation stops local waiting only, not the server job; after acceptance the
CLI never claims no write was sent. Retain the accepted ID and preview key for
recovery. If deliberately retrying, explicitly reuse the original key and unchanged
payload/workspace/API rather than silently choosing a new key. Backend atomicity,
exactly-once behavior, replay availability/retention, authorization and production
job readiness are not proven by these local CLI behaviors or tests.

Download/file export behavior and Forecast result retrieval remain future work.

### Forecast balance: Job metadata only

`savia forecast balance --input <file>` creates one balance-forecast job with
`POST /v1/forecasts/balance`. Its output is generic **Job metadata**, not a Forecast
result, balance series, projection or financial calculation. It never follows
`resultResourceId`, fetches `/v1/forecasts/{id}`, follows ProblemDetails URLs,
opens a browser or saves a result file. No `forecast show` command is implemented.

Creation requires a bearer token authorized for `reports:read`, a UUID workspace
from `--workspace` or active workspace config, and a UUID idempotency key.
Default `savia auth login` already requests `reports:read`. Waiting GETs use
`/v1/jobs/{acceptedJobId}` with authentication and the selected workspace but no
named scope requirement in the contract. The server owns authorization and account
eligibility; the command does not gate on stored scope lists, log in, refresh
credentials or grant privileges. Config and credentials remain unchanged.

Input must be a regular UTF-8 JSON object of at most **65,536 bytes**; invalid UTF-8
is rejected. There are no required properties, so `{}` is valid, but the input file
itself is still required. Only these optional, nonnullable properties are accepted:

| Property | Contract |
| --- | --- |
| `horizonDays` | Integer from 1 through 730 |
| `accountIds` | Array of unique UUID strings; empty is valid |
| `includeScenarios` | Boolean |

Unknown fields are rejected. Uniqueness follows raw JSON string equality, without
case normalization. The server's `horizonDays: 90` and `includeScenarios: false`
defaults are not inserted into the payload. Omission remains omission; no account
lookup, minimum eligible balance, account-scope rule, date ordering or other
business decision is inferred client-side.

Example `forecast.json`:

```json
{
  "horizonDays": 90,
  "accountIds": [],
  "includeScenarios": false
}
```

```sh
# Interactive: preview, then explicit yes/no consent; return accepted metadata.
savia forecast balance --input forecast.json
# Automation: preview remains on stderr; optionally wait for terminal Job metadata.
savia forecast balance --input forecast.json --yes --wait --output json
# A deliberately repeated attempt must retain its original key and inputs.
savia forecast balance --input forecast.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

No positional IDs, inline horizon/account/scenario flags, If-Match, download or
output-file flags are accepted. Supply `--idempotency-key <uuid>` or let the CLI
generate one UUID once. The complete escaped method/path, workspace, key and
payload preview is flushed to stderr before consent and POST, even with `--yes`
or `--quiet`. Protect captured previews. A TTY requires explicit `yes` without
`--yes`; refusal, EOF or Ctrl+C during confirmation sends no request and exits
`130`. Noninteractive use without `--yes` exits `2` with no request. Preview failure
cannot authorize creation. No creation request is automatically retried, including
after a timeout, socket drop or API error. No query or If-Match is sent.

The strict Job contains required UUID `id`, unconstrained string `type` (including
empty strings), `status`, and calendar-valid timezone-bearing `createdAt`.
Statuses are `queued`, `processing`, `completed`, `failed`, `cancelled`,
`dead_letter`. Optional nullable metadata is integer `progressPercent` (0–100),
UUID `resultResourceId`, `error` (ProblemDetails), and date-times `startedAt`/
`completedAt`. There is no type-equals-forecast, lifecycle/date-order, progress/
status-consistency or required completed-result/failed-error rule. Unknown Job
fields are rejected. Generic valid JSON 2xx bodies remain accepted, including
200/201/202; empty 204 and malformed successful bodies fail.

Embedded ProblemDetails is raw data, not a normalized HTTP error. Required fields
are URI-reference `type`, string `title`/`code`/`traceId`, and integer `status`
(100–599). Relative, absolute and empty URI references are allowed. Optional
nonnullable fields are string `detail`, URI-reference `instance`, boolean
`retryable`, and `errors`: an array of strict FieldViolation objects containing
only required string `field`, `code`, `message`, with empty strings permitted.
ProblemDetails allows arbitrary additional JSON properties, but known fields and
every violation entry are validated without filtering invalid entries or inserting
defaults. URI references never authorize retrieval or credential forwarding.

**Output:** JSON preserves the complete Job, nested problem extras, raw timestamp
fractions/offsets, nulls and omissions. Quiet prints the latest returned **Job ID**,
never `resultResourceId`. Table/CSV columns are `ID`, `STATUS`, `PROGRESS`,
`CREATED AT`; missing/null progress is an empty cell, integers are decimal text.
The arbitrary `type`, problem messages and linked result ID are not summary cells.
Timestamps remain raw; no Money or configured-timezone formatting is claimed.
Raw metadata can contain sensitive details, so protect captured JSON.

**Default is immediate:** queued/processing/completed metadata exits `0` with no
GET. Failed, server-cancelled and dead-letter metadata is still printed, with
`Error: forecast job <status>.` and exit `1`; arbitrary nested error text is not
used as that diagnostic. With `--wait`, all four terminal statuses return without
a GET. Otherwise, the first GET follows a one-second sleep, then polls sequentially
every second using the initially accepted Job ID—even if later returned IDs differ.
No idempotency key, body, query or If-Match is sent on GETs, and no Forecast result
or linked URL is fetched after completion.

Waiting lasts at most **120 seconds after acceptance**, separate from creation's
request timeout. Each sleep/GET is bounded by the waiting deadline. GETs retain
the configured per-request timeout, or the existing transport's 30-second default
when unset; the polling cancellation signal prevents a request from extending
the overall deadline. Any GET API, transport or schema failure stops immediately,
with no transient retry, POST replay or compensating write.

Waiting failure, timeout or local Ctrl+C outputs the last validated Job and:

```text
Forecast job <accepted ID> was accepted; the server continues independently. No automatic retry.
```

Timeout exits `1`; local cancellation exits `130` with
`Cancelled: local forecast waiting stopped.` This differs from a returned server
`cancelled` status (exit `1`). API errors retain the shared exit mappings, including
the fixed authentication line for 401 (exit `3`) and 403 exit `6`. After acceptance,
the CLI never claims no write was sent or that local cancellation cancelled the
server job. Retain the accepted ID and preview key for recovery. Deliberate repeats
must explicitly reuse the original key and unchanged payload/workspace/API.
Backend authorization, job lifecycle/readiness, atomicity, exactly-once execution,
replay availability and production integration remain unproven by local CLI tests.
Forecast result/series retrieval and downloads remain deferred.

### Scenario run: synchronous, bodyless result

`savia scenario run <scenarioId>` sends one authenticated, keyed, workspace-scoped
`POST /v1/scenarios/{scenarioId}/runs` and prints the synchronous **ScenarioRun**
result. Supply exactly one whole UUID scenario ID. The workspace comes from
`--workspace <uuid>` or active workspace config. The token needs `reports:read`,
which default `savia auth login` already requests. Authorization remains
server-owned: the command does not gate on stored scopes, grant scopes, refresh
credentials, or change local config or credentials.

```sh
# Interactive: preview the bodyless operation, then explicitly consent.
savia scenario run 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d
# Automation: preview remains on stderr; print the complete returned result.
savia scenario run 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --yes --output json
# A deliberately repeated attempt must retain its original key and target.
savia scenario run 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

**No request body:** the POST sends zero body bytes, not `{}` or JSON `null`,
and adds no automatic JSON Content-Type. There is no input file or local JSON
loader, query, If-Match, assumption override, download or output-file option.
`--input` and `--wait` are rejected. No GET, run-status lookup, polling, server
cancellation or compensating write is implemented; this is not a generic Job.

Supply `--idempotency-key <uuid>` or let the CLI generate one UUID once. The
same key appears in preview and request, without case normalization. After local
config/workspace/output/authentication preflight, the complete escaped method/path,
workspace, key and `Body: none` preview is flushed to stderr before any write,
even with `--yes` or `--quiet`. Without `--yes`, a TTY requires explicit `yes`;
refusal, EOF or Ctrl+C during confirmation sends no request and exits `130`.
Noninteractive use without `--yes` exits `2` after preview, with no request.
Preview failure cannot authorize a write; `--yes` grants no API privilege.

The closed response requires UUID `id` and `scenarioId`, status `completed` or
`failed`, and nonnull open objects `baseline`, `projected`, and `difference`.
Optional `risks` is a nonnull array of strings; empty objects, empty arrays and
empty risk strings are valid. Open result objects preserve arbitrary nested JSON,
including arrays, nulls and control text. Unknown top-level fields are rejected.
There are no dates, Money, progress, error fields, result links, arithmetic rules,
lifecycle restrictions or request/response ID-equality requirements.

**Output:** default table (or config `output`) and CSV show only `ID`,
`SCENARIO ID`, `STATUS`, using safe validated UUIDs and the status enum. No result
objects, risks, financial summaries or date formatting enter those cells.
`--output json` preserves the entire validated record; protect captured JSON
because arbitrary result and risk text may contain private data. `--quiet` takes
precedence and prints the returned **run ID**, not the requested scenario ID.
A completed resource exits `0`. A failed resource is still printed in the selected
format, followed on stderr by the fixed `Error: scenario run failed.` line and
exit `1`, without displaying arbitrary risk text as an error.

The contract documents `200`; inherited generic valid JSON 2xx handling is
unchanged. Empty/non-JSON successful bodies and invalid ScenarioRun records fail
with exit `1`, without echoing arbitrary response values. Missing workspace or
corrupt config exits `1`, invalid invocation/UUID exits `2`, and absent/expired/
rejected authentication exits `3` (401 uses the fixed authentication line).
API errors retain the shared exit mappings: 403 `6`, 404 `7`, 409/422 `8`,
429 `9`, 5xx `10`, and other errors `1`.

No automatic retry occurs after timeout, dropped connection, API error or invalid
response. Such failures may follow a successful server operation; after sending,
the CLI never promises that no write occurred. Retain the preview key and reuse
the unchanged scenario/workspace/API for a deliberate retry attempt. A new key is
not a replay guarantee. Backend authorization, atomicity, exactly-once execution,
replay availability and production integration are not proven by local CLI tests.

### Import: upload once, return immediate metadata

`savia import --file <path>` sends one authenticated, workspace-scoped native
multipart `POST /v1/import-jobs`. CLI tokens need `transactions:write`; default
login requests read scopes only. Request this write scope through the existing
login flow when needed. Authorization and import eligibility remain server-owned:
there is no local stored-scope grant, credential refresh or config change.

```sh
savia auth login --scope transactions:write
# Interactive: capture bytes, preview metadata, then explicitly consent.
savia import --file statement.csv --format-hint csv
# Automation: preview still appears on stderr; return the raw ImportJob.
savia import --file statement.bin --yes --output json
```

**File policy:** the owner-selected client FILE-byte cap is **20 MiB
(20,971,520 bytes)**, not a backend limit or a limit on the complete multipart
body. Empty files and arbitrary binary bytes are allowed. No text/JSON parsing,
recoding, extension filtering, MIME inference or format inference occurs.
`--format-hint` accepts only an explicit `csv`, `xlsx`, `qif`, `ofx` or `qfx`;
when omitted, no formatHint part is sent. The runtime generates the multipart
boundary and the file part uses the captured basename, never the full local path.

Capture finishes before consent using a bounded read with a cap-plus-one overflow
check. Missing, unreadable, nonregular files and symlinks in any user-path
component are rejected, including components hidden by `..`. Opening requires
no-follow and nonblocking facilities and a regular-file descriptor check;
unavailable facilities fail closed. FIFO/socket input does not authorize upload.
The detached bytes are not reread after consent even if the path is changed.
Component inspection does **not** eliminate concurrent ancestor replacement
races, and reading a concurrently modified file is not an atomic immutable
snapshot. No permission or privilege workaround is attempted.

**Metadata-only preview:** the existing consent helper flushes escaped method,
route, workspace, key, captured basename, FILE-byte count, explicit hint (if any),
and credential-free configured API origin before POST, even with `--yes` or
`--quiet`. It never previews file contents or the full private file path. Protect
captured stderr: basenames and workspace/key metadata may still be private.
Supply a UUID `--idempotency-key` or let the CLI generate one UUID once for both
preview and request. Without `--yes`, a TTY requires explicit `yes`; no, EOF or
Ctrl+C during confirmation exits `130` without POST. Noninteractive use requires
`--yes` (otherwise exit `2` after preview). Preview failure cannot authorize a
write, and `--yes` is not an authorization grant. Duplicate flags are rejected.

**Immediate response only:** the closed ImportJob requires UUID `id`, status
`uploaded`, `analyzing`, `awaiting_mapping`, `awaiting_confirmation`, `processing`,
`completed`, `failed` or `rolled_back`, any string `fileName`, and timezone-bearing
calendar-valid `createdAt`. Optional nullable fields are UUID `accountId`,
`detectedFormat` (the five formats above), and integer `totalRows`, `validRows`,
`duplicateRows`, `errorRows`. Missing and null stay distinct; signed/large integer
counts are not summed or constrained by positivity, safe-integer, ownership,
request equality or lifecycle rules. Date-time validation follows the existing
report calendar/offset/fraction precedent; second 60 is a structural allowance,
not validation against announced leap seconds or a claim of full RFC strictness.

JSON preserves the raw validated resource, timestamps, fractions, offsets, nulls
and omissions. Quiet prints its returned ID. Table/CSV columns are `ID`, `STATUS`,
`FILE`, `CREATED AT`; filename display controls are escaped, not rejected by the
schema, and dates remain raw. Failed metadata is still visible with fixed
`Error: import failed.` and exit `1`; all other immediate statuses exit `0`,
without promising completion. Generic valid JSON 2xx handling remains unchanged;
empty/non-JSON/malformed success bodies or invalid resources fail with exit `1`.
API failures retain the shared D5 public diagnostic and exit-code mapping.

There is no `--input`, `--wait`, implicit commit/rollback, mapping/confirmation
write, GET, polling, download, receipt or provider action. Uploads reject both
same-origin and cross-origin redirects rather than following them; legacy JSON
request redirect behavior is unchanged. No automatic retry or replay occurs.
After a dispatched network/timeout/redirect/unexpected-response failure, stdout
is empty and a fixed uncertainty diagnostic retains the key without inventing an
accepted ID or claiming no write occurred. Retain the key and original file bytes,
workspace and API for manual recovery; do not infer safe replay, exactly-once
execution or server cancellation. Backend replay availability, authorization,
import lifecycle and production readiness remain unproven by local CLI behavior.

### Receipts: upload once, read the OCR result later

`savia receipt scan --file <path>` sends one authenticated, workspace-scoped
multipart `POST /v1/receipts` with an `Idempotency-Key` (generated as a UUID
unless `--idempotency-key` is given). CLI tokens need `transactions:write`.
The same upload policy as `savia import` applies: regular files only, no
symlinks, at most 20 MiB, read once before the metadata-only preview on stderr.

`--processing savia|external_provider` sends `processingPreference`; when it is
omitted the API default (`savia`) applies. `device_result` is not offered
because the CLI never produces on-device OCR output.

```sh
savia receipt scan --file ticket.jpg
savia receipt scan --file ticket.jpg --yes --quiet   # prints the receipt ID
savia receipt show <receipt-id>                       # status and OCR fields
```

The command returns the accepted receipt (columns `ID STATUS FILE LOCATION
MERCHANT TOTAL CREATED AT`) without waiting for OCR. A `failed` receipt prints
`Error: receipt processing failed.` and exits `1`. API problems use the stable
exit codes; an uncertain outcome after dispatch prints the key to retain and is
never retried automatically. `savia receipt show <uuid>` (`transactions:read`)
reads the receipt; OCR values are escaped for display. Confirming a receipt into
a transaction is not a CLI command yet.

### AI providers and agent conversations

`savia ai provider list` uses the selected workspace and needs a CLI token with
`workspace:admin`. It lists supported providers, their credential types, policy
status, and available models. `--output json` prints the descriptor array;
`--quiet` prints provider IDs only.

`savia ai ask` takes one question (1–20,000 characters) as an argument. It
creates a conversation unless `--conversation` supplies an existing UUID,
then sends the question to that conversation. Each POST carries a separate
UUID `Idempotency-Key`. The CLI reads the `text/event-stream` response once
and writes assistant text to stdout and the conversation ID to stderr. Agent
errors exit `1`; there are no automatic retries. If an action requires approval,
approve it in the Savia web or mobile app. The CLI never decides an approval.

```sh
savia ai ask "What did I spend on groceries last month?"
savia ai ask "What about this month?" --conversation <conversation-id>
savia ai conversation list --all --output json
```

Both conversation commands need `reports:read` and honor `--workspace` or the
active workspace. Conversation listing uses cursor pagination. The CLI does not
manage AI credentials or change the default AI model.

### MCP grants

`savia mcp grant list` lists grants with cursor pagination. `savia mcp grant
revoke <uuid>` previews the bodyless DELETE on stderr before prompting for
consent; noninteractive use requires `--yes`. Revocation sends an
`Idempotency-Key` generated as a UUID unless `--idempotency-key` is provided,
and is never retried automatically. Neither operation sends `X-Workspace-Id`.
Both need `workspace:admin`; `--yes` does not grant authorization. The CLI
does not create grants.

```sh
savia mcp grant list --all --quiet
savia mcp grant revoke <grant-id> --yes
```

### Config

`savia config` reads and writes `$XDG_CONFIG_HOME/savia/config.json`
(`~/.config/savia/config.json` when `XDG_CONFIG_HOME` is unset), or
`%APPDATA%\savia\config.json` on Windows. `SAVIA_CONFIG_DIR` overrides the
config directory outright (it names the directory itself, not a parent to
nest `savia` under). The directory is created `0700` and the file `0600`,
written atomically (temp file + rename); a config file with any group- or
world-access permission bit set is refused rather than read, and a config
file that is not valid JSON, not an object, or holds an unknown key or an
invalid value is refused as corrupt -- either way the error names the file
path and never echoes its content.

Keys:

- `api_url` — validated with the exact same rule as `SAVIA_API_URL` (an
  absolute `http`/`https` URL, `http` only against a loopback host). Base
  URL precedence for every networked command is `SAVIA_API_URL` env var >
  config `api_url` > the built-in production default.
- `workspace_id` — a UUID: the active workspace. Set by `savia workspace use`
  (see Workspaces below); read by every workspace-scoped command as the
  fallback under `--workspace <uuid>`.
- `output` — the default output format, one of `table`, `json`, or `csv`.
  Read by commands supporting structured output (see Output below) as the fallback under
  `--output`.

Commands:

- `savia config get <key>` — prints the stored value, or fails with a clear
  `<key> is not set.` error if it has none. There is no built-in default
  applied here; a command that has one (like `output`) applies it itself.
- `savia config set <key> <value>` — validates and stores the value.
- `savia config unset <key>` — removes the value; a no-op if it was never
  set.
- `savia config list` — prints every stored key as `key=value`, one per
  line, in `api_url`, `workspace_id`, `output` order; empty output when
  nothing is stored.
- `savia config path` — prints the resolved config file path (whether or
  not the file exists yet).

An unknown key is rejected on every subcommand with a clear error; it is
never an "internal failure".

### Authentication

`savia` never accepts a token as a command-line argument, never prints one,
and never includes one in an error message.

Credentials are stored per API base URL (D4), so switching `api_url` (or
`SAVIA_API_URL`) never mixes up tokens between environments. The storage
backend is chosen at runtime and never depends on an npm package:

- **Linux** — GNOME Keyring / libsecret via `secret-tool`, when it is on
  `PATH`. The token is written to `secret-tool`'s stdin, never its argv.
- **Windows** — Windows Credential Manager via a small PowerShell script
  (P/Invoke against `advapi32.dll`), when `powershell.exe`/`pwsh` is on
  `PATH`. The token travels on the child process's stdin, never argv or an
  environment variable. Linux tests use a fake PowerShell to check exit-code
  handling; native Windows Credential Manager and P/Invoke remain unverified.
  A missing credential is reported as not authenticated; a keychain read or
  PowerShell failure is reported as an error instead.
- **macOS** — not implemented. `security add-generic-password -w` reads its
  value from `/dev/tty` when no value is given (never stdin), and otherwise
  requires the token as a literal argument that any process owned by the
  same user can read via `ps`. The `security -i` batch mode has not been
  verified to keep secrets out of exposed command text and is not used.
  Automatic backend selection falls back to the file store below; explicitly
  requesting the keychain fails.
- **Fallback (any platform)** — an unencrypted `credentials.json` file next
  to `config.json` (same directory, `0600`, atomic write). Used whenever no
  OS keychain tool is available; a `Warning: ...` line is printed to stderr
  the first time a command *stores* a token that way (never on a read,
  never on `auth logout` -- deleting a credential never stores anything
  unencrypted -- and never when the file backend was chosen explicitly).

`SAVIA_CREDENTIAL_STORE=keychain|file` overrides backend selection.
`keychain` fails clearly if no keychain backend exists on this platform
instead of silently falling back. Keychain failures show the helper's exit
status and, when available, the first nonempty line that does not contain a
credential token.

Commands:

- `savia auth status` — prints whether the CLI is authenticated (the
  backend holding the token, its expiry and scopes, and the API base URL),
  then calls `GET /v1/me` to confirm the token still works and prints the
  confirmed profile. A locally expired stored token is reported without a
  network call. Exits `3` (not `1`) whenever the CLI is not authenticated:
  nothing stored, a locally expired token, or a live `401` from the API.
- `savia auth logout` — removes the stored credential for the current API
  base URL. Idempotent (logging out twice, or with nothing stored, still
  exits `0`). If reading the credential fails but deletion succeeds, the CLI
  prints `Logged out`, not `Already logged out`, because it could not confirm
  the credential was absent. `docs/savia-openapi.yaml` has no CLI-token revocation
  endpoint today (only AI credentials, workspace invitations, and MCP
  grants have one), so this only ever deletes the local credential.
- `savia auth login [--scope <scope>]...` — OAuth-style device
  authorization (ADR-0019): starts a device authorization
  (`POST /v1/cli/device/authorize`), prints the verification URL and user
  code to stderr, then polls `POST /v1/cli/device/token` at the
  server-given interval until it succeeds, is denied, expires, or the
  device code's own expiry elapses locally (this CLI's fallback stop
  condition, since the current backend answers pending, denied and
  expired identically -- see DESIGN NOTES in the T4 delivery record). On
  success the token is stored like any other credential (D4), keyed by
  the current API base URL. `--no-browser` is this command's only
  behavior: it never opens a browser, so there is no flag for it.
  Ctrl+C cancels cleanly (exit `130`, nothing stored). The device code and
  the token itself are never printed; only the user code and verification
  URL are shown. `--scope` is repeatable and validated against the nine
  `SaviaScope` values in `docs/savia-openapi.yaml`; with none given, it
  requests the four read scopes (`accounts:read`, `transactions:read`,
  `budgets:read`, `reports:read`) rather than the contract's own default
  of no scopes at all. Transient polling failures back off without shortening
  the current interval, including one raised by `slow_down` or `Retry-After`.
  If the next poll would be after expiry, the CLI stops at the expiry deadline
  with exit `5` rather than waiting out the full interval.

Unrecognized commands print a usage error to stderr and exit `2`. Recognized
commands may return their own validation errors; `auth login` exits `1` for
invalid local flags or scope values. See the exit-code table below.

### Output and exit codes

Every product command past `auth`/`config` (`savia workspace list/use/show`
and `savia account list/create/update/close`, plus `savia transaction list/add/update/void`, `savia transfer create/exchange`, `savia budget show/allocate`, and `savia fund contribute`, and `savia report run/export`, and `savia forecast balance`, and `savia scenario run`, `savia import`, `savia receipt scan/show`, `savia ai provider list`, `savia ai conversation list`, and `savia mcp grant list`) shares the same small flag/rendering layer:

- `--output table|json|csv` — selects the renderer for a successful result;
  default is config `output`, else `table`. Table is aligned columns with a
  header row and no ANSI colors. JSON preserves API field values and key
  order: workspace lists print the items; account lists print the response
  object with `items` and `pageInfo` (transaction lists do too). CSV is RFC 4180 field quoting with a header row. Money and supported date views
  in table/CSV output are formatted with `Intl` (transaction timestamps are preserved, as described below), using the locale from
  `LC_ALL`/`LC_MESSAGES`/`LANG` (first one set, POSIX `C`/`POSIX` treated as
  unset), falling back to `en-US` -- JSON output is never touched by this,
  since it stays raw.
- `--quiet` — prints nothing on success except what a script needs: for a
  list command, just each item's id, one per line.
- `--workspace <uuid>` — overrides config `workspace_id` for a
  workspace-scoped call (`X-Workspace-Id`). Neither set is a clear error:
  "no active workspace — run 'savia workspace use \<id>'".
- A list operation backed by the contract's `cursor`/`PageInfo` pagination
  additionally takes `--cursor <c>` (fetch exactly that one page),
  `--all` (follow every page until exhausted, capped at 1000 pages so a
  non-converging server cannot hang the CLI forever), and `--limit <n>`
  (page size, when the operation supports it). Without `--all`, the next
  page's cursor is printed to stderr when more pages exist.
- An unknown flag is an invocation error (exit `2`) naming exactly that
  flag, e.g. `Error: unknown flag: --bogus`.

A `application/problem+json` error from the API is printed as `Error:
<title>: <detail> (code <code>, trace <traceId>)` (the trailing `: <detail>`
is omitted when the response has none), with the required scope appended
when a `403` body names one. Commands using the shared API error mapper use
the HTTP mappings below; local failures and command-specific outcomes use the
remaining codes:

| Exit | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Generic failure |
| `2` | Invalid invocation |
| `3` | Missing or locally expired credentials, or an authenticated API request rejected with `401` |
| `4` | Device authorization denied (`auth login` only) |
| `5` | Device authorization expired/timed out (`auth login` only) |
| `6` | Forbidden (`403`, e.g. missing CLI scope) |
| `7` | Not found (`404`) |
| `8` | Conflict, stale precondition, or validation (`409`/`412`/`422`) |
| `9` | Rate limited (`429`) |
| `10` | Server error (`5xx`) |
| `130` | Cancelled (`auth login`, refusal/EOF/Ctrl+C during write confirmation, or local report/export/forecast waiting) |

### Workspaces

`docs/savia-openapi.yaml`'s `listWorkspaces`/`getWorkspace` back these
commands; neither is a workspace-scoped operation itself (no
`X-Workspace-Id` is sent), since they are exactly how a workspace gets
selected in the first place.

- `savia workspace list` — lists every workspace the token can see, table
  columns `ID`, `NAME`, `ROLE`, `CURRENCY`, and `ACTIVE` (`*` marks the one
  matching config `workspace_id`); `--output json` prints the raw API items
  without the `ACTIVE` marker.
- `savia workspace use <id|name>` — resolves `<id|name>`: a UUID is used
  directly, anything else is matched by exact name against every visible
  workspace (zero matches is "not found", exit `7`; more than one is an
  "ambiguous workspace name" error listing every match, exit `1`). Verifies
  the resolved id with `GET /v1/workspaces/{id}`, stores it as config
  `workspace_id`, and prints the selected workspace.
- `savia workspace show [<id>]` — shows the given workspace, or the active
  one (config `workspace_id`) when none is given; a clear error (exit `1`)
  when neither is available, checked before any network call.

### Create a transfer safely

`savia transfer create --input transfer.json` sends exactly one authenticated,
keyed `POST /v1/transfers` in the selected UUID workspace. CLI tokens need
`transactions:write`. The API describes this as a same-currency transfer;
account eligibility and financial business rules remain server-owned.
The CLI does not look up accounts or synthesize two transaction writes.

Example `transfer.json`:

```json
{
  "sourceAccountId": "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "destinationAccountId": "0c9e4f2a-1111-4b22-9c33-abcdefabcdef",
  "amount": { "amountMinor": "12500", "currency": "USD" },
  "occurredAt": "2026-01-15T23:45:01-05:00",
  "description": "Move funds between accounts"
}
```

```sh
savia transfer create --input transfer.json
savia transfer create --input transfer.json --yes --output json
# Deliberate retry: reuse the recorded key and all original inputs.
savia transfer create --input transfer.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

| Input | Contract |
| --- | --- |
| `sourceAccountId`, `destinationAccountId` | Required whole UUID strings |
| `amount` | Required strict Money: signed integer-string `amountMinor`, uppercase three-letter `currency` |
| `occurredAt` | Required valid date-time; preserve the supplied timestamp/offset |
| `fee` | Optional strict Money; null is not allowed |
| `description` | Optional string up to 500 Unicode code points, or null |

Input is a regular UTF-8 JSON object of at most **65,536 bytes**. Unknown fields
are rejected. Omitted fields remain omitted, null description is retained, and
signed/huge/leading-zero amounts are not converted to Number. No positivity,
account-inequality, fee-currency or sum restrictions are invented client-side.
No rate calculations, provenance fields or configuration writes are added.

**Preview and consent:** stderr always shows method/path, workspace, key and
escaped payload, even with `--yes` or `--quiet`. A supplied UUID key is preserved;
otherwise one key is generated and reused for preview/header. TTY confirmation
requires explicit consent; no/EOF/Ctrl+C during confirmation sends no write.
Noninteractive input requires `--yes`, which bypasses confirmation only, not
preview or API authorization. `--if-match`, query/filter flags and exchange
rate flags are not supported.

**Uncertain failures:** there is no automatic retry after Retry-After, server
failure, socket drop or timeout. An error can follow a successful write. Record
the preview key for a deliberate retry with unchanged payload and workspace/API;
a new key is not a replay guarantee. Local fake API tests do not prove backend
atomicity, replay behavior or production integration.

**Output:** the documented `201` response is a raw, strict Transfer; existing
schema-valid JSON 2xx handling remains, while empty `204` fails validation.
Required fields are `id`, source/destination account IDs and Money amounts,
`occurredAt` and status (`draft`, `pending`, `confirmed`, `reconciled`, `voided`).
Optional fee and transactionId are nonnullable; exchangeRate/referenceRate may
be null or signed decimal strings. Description, executedRate, source, createdAt,
version and ConvertedMoney are not response fields. Returned values need not
match the request. JSON preserves the raw singleton, quiet prints its returned
ID, and table/CSV use ID, STATUS, SOURCE ACCOUNT ID, DESTINATION ACCOUNT ID,
SOURCE AMOUNT, DESTINATION AMOUNT, OCCURRED AT. Both amount columns use exact
currency-aware minor-unit Intl formatting; timestamps retain original offsets,
with no timezone policy expansion. Currency exchange is described below.

### Exchange currencies with explicit amounts and rates

`savia transfer exchange --input exchange.json` sends one authenticated,
workspace-scoped, keyed `POST /v1/currency-exchanges`. CLI tokens need
`transactions:write`. The CLI does not fetch rates, infer a destination amount,
allocate fees, calculate gains/losses or synthesize multiple transaction writes.

Example `exchange.json`:

```json
{
  "sourceAccountId": "4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "destinationAccountId": "0c9e4f2a-1111-4b22-9c33-abcdefabcdef",
  "sourceAmount": { "amountMinor": "10000", "currency": "USD" },
  "destinationAmount": { "amountMinor": "9200", "currency": "EUR" },
  "executedRate": "0.920000000000000000",
  "occurredAt": "2026-01-15T23:45:01-05:00",
  "description": "Currency exchange recorded from receipt"
}
```

```sh
savia transfer exchange --input exchange.json
savia transfer exchange --input exchange.json --yes --output json
# Deliberate retry: preserve the original key, payload and workspace/API.
savia transfer exchange --input exchange.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

| Input | Contract |
| --- | --- |
| `sourceAccountId`, `destinationAccountId` | Required whole UUID strings |
| `sourceAmount`, `destinationAmount` | Required strict Money objects, supplied independently |
| `executedRate` | Required signed decimal string; null is not allowed |
| `occurredAt` | Required valid date-time, preserved with its original offset |
| `referenceRate` | Optional signed decimal string; null is not allowed in the request |
| `fee` | Optional strict Money; null is not allowed |
| `description` | Optional string up to 500 Unicode code points, or null |

Money follows create's strict signed integer-string / uppercase three-letter
currency contract. Rates match `^-?[0-9]+(?:\.[0-9]+)?$`; negative values, zero,
leading zeros and arbitrary decimal precision remain strings. Input uses the
same regular UTF-8 JSON object reader, capped at **65,536 bytes**. Omitted
optionals remain omitted and null description is retained. Unknown fields,
including `amount`, `exchangeRate` and provenance fields, are rejected. The
server decides financial eligibility; no positivity, account-inequality,
currency-difference or amount/rate consistency rules are added client-side.

Preview, generated/supplied UUID key lifecycle and consent match transfer
create: always-on escaped stderr preview, even with yes/quiet; explicit TTY
confirmation or `--yes` for noninteractive input. Refusal/EOF/Ctrl+C during
confirmation sends no write. Confirmation grants no scope. There is no lookup
GET, If-Match, config mutation or automatic retry after Retry-After, server
failure, drop or timeout. An uncertain failure can follow a successful write;
a new key is not a replay guarantee. Fake API tests do not establish backend
atomicity, production integration or exactly-once behavior.

**Executed versus returned rates:** `executedRate` is a required request field,
not a Transfer response field. Returned `exchangeRate` is optional and nullable;
returned `referenceRate` is also nullable, unlike request `referenceRate`.
Do not infer an equality relation between requested and returned rates or
amounts. Exchange reuses create's strict raw Transfer response, generic valid
JSON 2xx policy (not empty `204`), all valid statuses and seven output columns.
JSON preserves returned values; quiet prints the returned ID; table/CSV retain
exact minor-unit Intl amounts and original timestamps with no timezone expansion.

### Transactions

`savia transaction list` calls only `GET /v1/transactions` with bearer auth
and the selected UUID workspace's `X-Workspace-Id`. CLI tokens need
`transactions:read`. It does not mutate data, request consent, resolve names,
or persist a workspace override. Creation, updates, and reason-bearing void
operations are described below.

```sh
savia transaction list
savia transaction list --account-id 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --from 2026-01-01 --to 2026-01-31
savia transaction list --category-id 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --status confirmed --query 'groceries' --output csv
savia transaction list --all --output json
savia transaction list --cursor '<opaque cursor>' --quiet
```

- Default: exactly one page, limit `50`; `--limit` accepts `1`–`200`.
  Cursors are opaque. `--all` retains every filter while following pages,
  with the shared 1000-page cap. A nonterminal page needs a usable cursor;
  terminal `nextCursor` can be absent or null. Without `--all`, a next cursor
  is printed on stderr.
- `--account-id` and `--category-id` accept UUIDs, not names. `--from` and
  `--to` require real `YYYY-MM-DD` calendar dates and are sent unchanged.
  The CLI does not infer a timezone, promise inclusive boundaries, or
  impose an undocumented date-range ordering rule.
- `--status`: `draft`, `pending`, `confirmed`, `reconciled`, or `voided`.
  `--query` accepts up to 200 Unicode code points. There are no type, sort,
  name-resolution, or timezone flags.
- Table/CSV columns: `ID`, `TYPE`, `STATUS`, `ACCOUNT ID`, `AMOUNT`,
  `OCCURRED AT`, `DESCRIPTION`. Amounts are scaled from exact integer-string
  minor units using Intl currency fraction metadata and locale conventions;
  no amount passes through JavaScript Number. Controls and bidi formatting
  are escaped in rendered cells. `--quiet` prints transaction IDs only.
- **Timestamp policy:** table/CSV preserve their original timestamp and offset.
  No timezone flag or configured timezone conversion is implemented; the PRD's
  localized, configured-timezone requirement therefore remains unmet.
- JSON preserves the raw response, including signed huge/leading-zero money
  strings, ConvertedMoney, splits, timestamps, and envelope extras. `--all`
  combines items in page order and retains the final page's raw metadata.
  Response checks follow Transaction and its nested contracts, not financial
  sum/rate/business rules. Malformed pages produce no partial output.

These are local CLI behaviors; loopback tests do not prove production API
integration or native platform credential storage.

#### Add a transaction safely

`savia transaction add --input transaction.json` sends one authenticated
`POST /v1/transactions` with a UUID workspace and UUID `Idempotency-Key`.
CLI tokens need `transactions:write`; default login requests read scopes only,
and `--yes` never grants privileges. There is no lookup GET, automatic retry,
If-Match flag, or response ETag output for this command.

Example `transaction.json`:

```json
{
  "type": "expense",
  "accountId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "amount": { "amountMinor": "1234", "currency": "USD" },
  "occurredAt": "2026-01-15T23:45:01-05:00",
  "description": "Groceries",
  "categoryId": null
}
```

```sh
# Interactive: preview, then explicitly confirm yes or no.
savia transaction add --input transaction.json
# Automation: preview still goes to stderr, with no prompt.
savia transaction add --input transaction.json --yes --output json
# Deliberate retry uses the recorded key and identical payload/workspace/API.
savia transaction add --input transaction.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

- Input must be a readable regular UTF-8 JSON object file, at most **64 KiB**.
  Required: `type`, UUID `accountId`, `amount`, and date-time `occurredAt`.
  Types: `income`, `expense`, `adjustment`, `refund`, `debt_payment`,
  `fund_contribution`. Money contains only signed integer-string `amountMinor`
  and uppercase three-letter `currency`; huge values and leading zeros stay
  unchanged, never converted to Number.
- Optional `status`: `draft`, `pending`, `confirmed`. Omission is preserved;
  the contract's confirmed default belongs to the server. Optional nullable
  UUIDs: `categoryId`, `payeeId`, `receiptId`. Nullable text: `description`
  up to 500 code points and `notes` up to 2000. `tagIds` must contain unique
  UUIDs. Each split requires Money `amount` and a nonnullable category UUID,
  with optional nullable `notes` up to 500 and unique UUID `tagIds`.
  Unknown fields, including `source`, are rejected. The CLI does not impose
  positivity, split sums, matching currencies, or other business rules.
- The key, method, path, workspace and payload always preview on **stderr**,
  even with `--yes`/`--quiet`; controls are escaped and tokens excluded.
  Financial payloads are visible: protect captured stderr. Without `--yes`,
  explicit TTY consent is required. Refusal, EOF or Ctrl+C during confirmation
  sends zero writes; noninteractive use without `--yes` fails after preview.
- A supplied key must be a UUID; otherwise one is generated once and displayed.
  Record it for deliberate retries. A timeout, network or server failure may
  follow a successful write: **no automatic retry** occurs. A new key is a new
  operation, not a replay guarantee; local fake requests do not prove backend
  exactly-once behavior.
- The documented success is a raw Transaction, not a wrapper or empty 204.
  JSON preserves returned fields; quiet prints its ID. Table/CSV reuse the
  exact minor-unit amounts, escaped cells and original timestamp/offset policy
  above. Returned values are validated against Transaction, not forced to
  match requested status/type/account. API failures use shared exit codes.

#### Update a transaction safely

`savia transaction update <id> --input update.json` sends exactly one
`PATCH /v1/transactions/{id}`. It requires a UUID transaction ID, UUID workspace,
a bearer token authorized for `transactions:write`, and a UUID idempotency key.
**Financial PATCH is keyed:** the account metadata exemption does not apply.

Example `update.json`:

```json
{
  "occurredAt": "2026-01-15T23:45:01-05:00",
  "categoryId": null,
  "notes": "Updated receipt details",
  "status": "pending"
}
```

```sh
savia transaction update 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input update.json
savia transaction update 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input update.json --yes --if-match '"version-1"' --output json
# Deliberate retry: reuse the original key, payload, workspace/API and precondition.
savia transaction update 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input update.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

- Input follows the same regular UTF-8 JSON object / **64 KiB** reader as add,
  but must be nonempty. Only `occurredAt`, nullable UUID `categoryId`/`payeeId`,
  nullable `description` (up to 500 code points), nullable `notes` (up to 2000),
  unique UUID `tagIds`, strict `splits`, and `status` (`draft`, `pending`,
  `confirmed`) are editable. Omitted fields remain omitted; null clears are
  passed unchanged. Split Money/category UUID/nullable notes/tags follow the
  same contract as add, without inferred sums, positivity or currency matching.
- Top-level `type`, `accountId`, `amount`, `currency`, `receiptId`, `source`,
  and other unknown/response-only fields are rejected before any request.
- `--if-match` optionally sends the supplied ETag header unchanged, retaining
  quotes. Blank, control-containing or unrepresentable header values are
  rejected; no additional ETag grammar is imposed. A stale precondition maps
  HTTP `412` to exit `8`. The CLI does not fetch an ETag or print response ETags.
- Key generation/supplied-key validation, always-on stderr preview and explicit
  TTY consent are the same as add. `--yes` bypasses only confirmation, not
  scope checks or preview. Noninteractive input without it fails after preview;
  refusal, EOF or Ctrl+C during confirmation sends zero writes.
- No lookup GET or automatic retry occurs, even after Retry-After, timeout,
  dropped connection or server failure. Such a failure can follow a successful
  write. Record the displayed key for a deliberate retry with unchanged inputs;
  a new key is not a replay guarantee, and local tests do not prove backend
  exactly-once behavior.
- The documented success is a raw Transaction. JSON preserves returned money
  strings and timestamps; quiet prints the returned ID. Table/CSV reuse the
  exact minor-unit formatting and original timestamp/offset policy above.
  Validation does not force returned fields to equal requested values.

#### Void a transaction with a reason

`savia transaction void <id> --input void.json` sends one authenticated,
keyed `POST /v1/transactions/{id}/void`. This is a **server-side compensating
operation**, not physical deletion, DELETE, or a bodyless close. CLI tokens
need `transactions:write`; the server decides business eligibility, including
restrictions on reconciled transactions.

Example `void.json`:

```json
{ "reason": "Duplicate entry recorded in error" }
```

```sh
savia transaction void 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input void.json
savia transaction void 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input void.json --yes --if-match '"version-1"' --output json
# For a deliberate retry, reuse the recorded key and all original inputs.
savia transaction void 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --input void.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

- Input must be a regular UTF-8 JSON object of at most **64 KiB**, containing
  **only** `reason`: a required string of **3–500 Unicode code points**.
  Null, unknown keys, and shorter/longer strings are rejected before a request.
  The reason is preserved verbatim: no trimming, normalization or additional
  nonblank rule. Whitespace-only strings meeting the length bounds are valid.
- Transaction ID, workspace and supplied idempotency key must be whole UUIDs.
  If the key is omitted, one key is generated and reused in preview/header.
  Optional `--if-match` follows update's transportability policy and sends the
  raw quoted value; stale `412` maps to exit `8`. No ETag fetch/output is added.
- Preview always goes to stderr, including with `--yes` or `--quiet`, and
  escapes controls without changing the reason. TTY confirmation is explicit;
  refusal, EOF or Ctrl+C during confirmation sends no write. Noninteractive
  input requires `--yes` after preview. This flag grants no API scope.
- No lookup GET or automatic retry occurs, including after Retry-After,
  timeout, socket drop or server failure. An uncertain failure may follow a
  successful operation. Record the preview key and reuse unchanged payload,
  target, workspace/API and precondition for a deliberate retry; a new key is
  not a replay guarantee. Fake API invocations do not prove backend exactly-once.
- The documented `200` response is a raw Transaction. Existing schema-valid
  generic 2xx handling remains; empty `204` is not a valid Transaction.
  Validation does not invent a returned-status-equals-voided or matching-ID
  restriction. JSON preserves returned money strings/timestamps; quiet prints
  the returned ID. Table/CSV reuse exact minor-unit formatting and original
  timestamp/offset rendering, with no timezone policy expansion.

### Accounts

`savia account list` calls `GET /v1/accounts` with a bearer token and the
selected workspace's `X-Workspace-Id`. CLI tokens need `accounts:read`;
API authorization errors use the shared exit codes above. Select a UUID
with `--workspace <uuid>` or use config `workspace_id`. An override is
never persisted. This read needs no mutation confirmation.

```sh
savia account list
savia account list --workspace 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --status active --limit 100
savia account list --all --output json
savia account list --cursor '<opaque cursor>' --quiet
```

- `--limit` accepts integers from `1` to `200`, default `50`.
- `--status` filters by `active`, `archived`, or `closed`; omitted means no
  status filter. Cursors are opaque and sent unchanged.
- Table/CSV columns are `ID`, `NAME`, `TYPE`, `CURRENCY`, `STATUS`, and
  `NET WORTH` (the boolean `includeInNetWorth`). The Account schema has no
  balance field. `--quiet` prints only account IDs, one per line.
- `--output json` prints the raw single-page response, including
  `pageInfo`. With `--all`, it combines items in page order and retains the
  final response's metadata. No account fields or timestamps are reformatted.
- Without `--all`, more pages mean `next cursor: <cursor>` on stderr.
  Terminal pages may omit `nextCursor` or set it to null. A page reporting
  `hasNextPage: true` without a usable cursor fails clearly; `--all` also
  fails if the API has not terminated after 1000 pages.

#### Create an account safely

`savia account create --input account.json` calls `POST /v1/accounts`.
It requires a bearer token authorized for `accounts:write`, a UUID workspace,
and a UUID `Idempotency-Key`. The default login requests **read scopes only**;
`--yes` never grants write privileges. Obtain a token with the required scope
through the existing authorization flow; server authorization remains authoritative.

Example `account.json` (money minor units are strings, even for huge amounts):

```json
{
  "name": "Everyday",
  "type": "checking",
  "currency": "COP",
  "openingBalance": { "amountMinor": "-125000", "currency": "COP" },
  "openingBalanceDate": "2026-01-15",
  "includeInNetWorth": true
}
```

```sh
# Interactive: preview, then explicitly type yes or no.
savia account create --input account.json
# Automation: still previews on stderr, but does not prompt.
savia account create --input account.json --yes --output json
# Deliberate retry: use the original key, workspace, and identical body.
savia account create --input account.json --yes --idempotency-key 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
```

- Input must be a regular UTF-8 JSON object file, at most **64 KiB**.
  Invalid files/shapes fail before any POST, without echoing file contents.
  Required: `name` (1–120 characters), `type` (`cash`, `savings`, `checking`,
  `digital_wallet`, `credit_card`, `loan`, `investment_manual`, `receivable`,
  or `generic`), and uppercase three-letter `currency`. The server checks
  active ISO 4217 codes. Optional: `openingBalance` (only `amountMinor`, a
  signed integer string, and `currency`), `openingBalanceDate` (valid
  `YYYY-MM-DD`), `institution` (up to 120), `maskedNumber` (up to 32),
  `description` (up to 500), and boolean `includeInNetWorth`. Unknown fields
  are rejected; omitted defaults are left to the API.
- Preview always goes to **stderr**, including with `--yes`/`--quiet`, before
  the request: method, path, workspace, payload and idempotency key. Terminal
  controls are escaped; bearer tokens and secret headers are never included.
  Financial input is intentionally visible there: protect captured stderr.
- Without `--yes`, stdin must be a TTY and explicit `yes` is required.
  Refusal, EOF or Ctrl+C during confirmation sends zero writes (exit `130`).
  Noninteractive input without `--yes` fails (exit `2`), after preview.
- Omit `--idempotency-key` to generate a UUID once per invocation. Record the
  displayed key for a deliberate retry. **No automatic retries** occur on
  network, timeout or server errors: the write may already have succeeded.
  Reuse the same key and identical body in the same workspace/API when
  retrying; a changed body can conflict (`409`). A new key is a new operation,
  not a replay guarantee. Replay availability/retention is server-controlled;
  if uncertain, reconcile account state before attempting another operation.
- Success uses the list's table/CSV columns. JSON prints the raw **Account**,
  not an envelope; `--quiet` prints only the created account's ID. Output flags
  never suppress preview or API authorization errors.

#### Update account metadata

`savia account update <id> --input metadata.json` sends one authenticated
`PATCH /v1/accounts/{id}` in the selected workspace. The account id must be a
UUID; the token needs `accounts:write`. No lookup GET is performed.

```json
{
  "name": "Everyday",
  "institution": null,
  "includeInNetWorth": false,
  "status": "archived"
}
```

```sh
savia account update 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --input metadata.json
savia account update 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --input metadata.json --if-match 'W/"version-1"' --yes --output json
```

- Input uses the same regular UTF-8 JSON-object file limit of **64 KiB**.
  At least one field is required. Allowed fields: non-null `name` (1–120
  characters); `institution`, `maskedNumber`, and `description` (strings up
  to 120/32/500 characters, or null to clear them); boolean `includeInNetWorth`;
  and `status` (`active` or `archived`). Omitted fields are not sent or defaulted.
  Immutable fields, unknown properties, and `status: "closed"` are rejected.
- Preview always goes to stderr, including with `--yes` and `--quiet`, with
  terminal controls escaped and no token. Interactive confirmation and
  zero-write refusal/EOF/Ctrl+C behavior match create. NonTTY requires `--yes`;
  this flag grants no token privileges.
- Metadata PATCH intentionally sends **no Idempotency-Key**, accepts no
  `--idempotency-key`, and never retries automatically. An uncertain timeout
  or connection failure may follow a successful update; reconcile state before
  deliberately issuing another update. There is no replay guarantee.
- Optional `--if-match` is forwarded without an ETag grammar check or quote
  removal. Supply the API's ETag to detect a stale update (`412`, exit `8`).
  Blank, invalid HTTP-header bytes, and values outside the transport's
  single-byte range are rejected before any request. If-Match is a precondition,
  not idempotency. This command does not print the response ETag.
- The documented successful response is `200` with an Account. Table/CSV use
  the existing account columns; JSON prints that raw Account, and `--quiet`
  prints its ID. API errors retain the shared exit-code mapping.

#### Close an account

`savia account close <id>` sends one authenticated, workspace-scoped
`POST /v1/accounts/{id}/close`. It requires a UUID account id and a token with
`accounts:write`. There is **no request body**, JSON content type, `--input`,
or lookup GET. The documented response is `200` with an Account, not `204`.

```sh
# Interactive preview and explicit yes/no confirmation.
savia account close 0c9e4f2a-1111-4b22-9c33-abcdefabcdef
# Automation still previews on stderr; --yes grants no token privileges.
savia account close 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --yes --output json
# Deliberate retry with the original key and optional original precondition.
savia account close 0c9e4f2a-1111-4b22-9c33-abcdefabcdef --yes --idempotency-key 4b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d --if-match 'W/"version-1"'
```

- Preview always prints method/path, workspace, UUID key, and `Body: none`
  to stderr, including with `--yes`/`--quiet`. It escapes terminal controls
  and never prints bearer tokens or secret headers. TTY confirmation requires
  explicit `yes`; refusal, EOF, or Ctrl+C sends no writes. NonTTY requires `--yes`.
- `--idempotency-key <uuid>` supplies a deliberate retry key; otherwise a UUID
  is generated once per invocation and displayed before the write. No automatic
  retry occurs, even after timeout, connection failure, or Retry-After. The
  operation may already have succeeded: reconcile account state before retrying.
  Reuse the original key, account, workspace/API, and optional precondition for
  the same bodyless operation. A new key does not guarantee replay; replay
  availability/retention remains server-controlled.
- Optional `--if-match` uses update's raw-header transport validation, preserving
  ETag quotes without imposing ETag grammar. A stale precondition (`412`) exits
  `8`; the response ETag is not printed. If-Match is not an idempotency key.
- Table/CSV use the existing Account columns, JSON prints the raw Account, and
  `--quiet` prints its ID. The response must match the Account schema; the CLI
  adds no extra `status === closed` restriction or success-status policy.

No other financial commands are implemented by this slice.

## Environment variables

- `SAVIA_API_URL` — overrides the Savia API base URL. Must be an absolute
  `http` or `https` URL; `http` is only accepted against a loopback host
  (`127.0.0.1`, `::1`, `localhost`), which is what the test suite uses to
  point the CLI at an in-process fake API. Defaults to the production API
  (`https://api.savia.app`).
- `SAVIA_API_TIMEOUT_MS` — overrides the default 30 second request timeout,
  in milliseconds. Must be an integer between `1` and `300000` (5 minutes)
  inclusive; anything else (`0`, negative, non-numeric, fractional, or over
  the ceiling) is an invocation error. Mainly useful for tests; a `--timeout`
  flag is planned once the shared output/flags layer lands.
- `SAVIA_CONFIG_DIR` — overrides the config directory (see Config above).
  Mainly useful for tests, so they never read or write the real home
  directory.
- `SAVIA_TOKEN` — a Savia CLI token (`svt_` followed by 43 base64url
  characters) to use instead of the credential store, mainly for CI and
  automation. Takes precedence over any stored credential, is never
  persisted, and is never printed. An invalid value is rejected before any
  API call is made.
- `SAVIA_CREDENTIAL_STORE` — overrides credential storage backend selection
  (see Authentication above). Must be `keychain` or `file`.
- `SAVIA_AUTH_POLL_INTERVAL_MS` — test/advanced only: overrides the wait
  between `auth login` polls (and the increment applied on a `slow_down`
  response) instead of honoring the server-given interval. Must be a
  non-negative integer; there is no reason to set this outside a test.
