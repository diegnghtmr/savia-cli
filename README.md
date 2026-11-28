<!-- markdownlint-disable-next-line MD041 -->
<div align="center">

<h1>Savia CLI</h1>

<p><strong>Manage your Savia accounts, transactions, and budgets from the terminal.</strong></p>

<p>
<a href="https://github.com/diegnghtmr/savia-cli/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/diegnghtmr/savia-cli/ci.yml?branch=main&style=for-the-badge&labelColor=1F1F28&label=CI" alt="CI"></a>
<img src="https://img.shields.io/badge/Node.js-24-E0C15A?style=for-the-badge&labelColor=1F1F28" alt="Node.js 24">
<img src="https://img.shields.io/badge/TypeScript-5.9-E0C15A?style=for-the-badge&labelColor=1F1F28" alt="TypeScript 5.9">
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-7FB4CA?style=for-the-badge&labelColor=1F1F28" alt="License: MIT"></a>
</p>

<p>
<a href="https://diegnghtmr.me/en/work/savia/"><strong>Case study</strong></a> &bull;
<a href="#quick-start"><strong>Quick start</strong></a> &bull;
<a href="#architecture"><strong>Architecture</strong></a> &bull;
<a href="https://github.com/diegnghtmr/savia-backend"><strong>Backend API</strong></a> &bull;
<a href="https://github.com/diegnghtmr/savia-web"><strong>Web app</strong></a> &bull;
<a href="https://github.com/diegnghtmr/savia-mobile"><strong>Mobile app</strong></a> &bull;
<a href="https://github.com/diegnghtmr/savia-mcp"><strong>MCP server</strong></a>
</p>

</div>

Savia CLI is a thin client for the Savia API. Use it to work in an existing workspace interactively or in scripts. It talks directly to the API without runtime dependencies; the backend still owns authorization, financial rules, and job state.

## Features

- **Workspaces and accounts.** Select a workspace by ID or exact name, then list, create, update, or close accounts.
- **Transactions and transfers.** Filter, add, update, or void transactions. Move funds and record currency exchanges with explicit amounts and rates.
- **Budgets and funds.** Read budgets, write allocations, and contribute to funds.
- **Reports and planning.** Run reports, request export or balance-forecast metadata, and run scenarios synchronously. Waiting is optional for supported jobs; exports do not download files.
- **Statements and receipts.** Upload a statement to receive import-job metadata, or submit a receipt for OCR and fetch the result later.
- **Agent and MCP access.** List AI providers and conversations, ask the Savia agent, and list or revoke MCP grants. Review proposed agent actions in Savia Web or Mobile.
- **Scriptable output and explicit consent.** Commands that support structured output offer table, JSON, and CSV. Writes that require consent preview the request on stderr; `--yes` skips the prompt, not the preview or authorization checks.

## Quick start

Install Node.js **24.18.0** and pnpm **11.15.1**. A reachable Savia API and the appropriate scopes are required for authenticated actions, not for help, version, or local diagnostics.

```sh
git clone https://github.com/diegnghtmr/savia-cli.git
cd savia-cli
pnpm install --frozen-lockfile
pnpm build
node dist/cli.mjs --version
```

```text
savia 0.1.0
```

Run `node dist/cli.mjs --help` for usage. `node dist/cli.mjs doctor` prints local runtime diagnostics and `network: disabled` without contacting the API. To check API connectivity and sign in:

```sh
node dist/cli.mjs api ping
node dist/cli.mjs auth login
node dist/cli.mjs auth status
node dist/cli.mjs workspace list
```

`auth login` prints a verification URL and user code; open that URL in a browser to authorize the device. The default login requests read scopes; use repeatable `--scope` options when you need to request different scopes. Without a credential, `auth status` exits `3` and prints to stderr:

```text
Error: not logged in or token expired — run 'savia auth login'.
```

Use `workspace use` with a workspace ID or its exact name to make it active. `account list --output json` then uses that workspace unless you override it with `--workspace`. The CLI uses the production API by default; set `SAVIA_API_URL` or `config set api_url` to use another endpoint. Plain HTTP is accepted only on loopback.

## Architecture

The CLI validates arguments before sending a request, resolves workspace and credentials locally, and renders the API response. The CLI does not provide identity or SDK behavior. Local config holds preferences, not tokens. Credentials are scoped to the API base URL, using the system keychain where supported or a restricted-permission file fallback. The fallback is not encrypted.

```mermaid
flowchart LR
    User["Terminal or script"] --> CLI["Savia CLI"]
    CLI --- Local["Config and credential storage"]
    CLI -->|"Scoped HTTP requests"| API["Savia Backend"]
    App["Savia Web or Mobile"] -->|"Reviews agent approvals"| API
    CLI -->|"Results on stdout; previews and errors on stderr"| User
```

## Tech stack

| Layer | Technology |
| --- | --- |
| Runtime | Node.js 24.18.0, native `fetch` and `Intl`, no runtime dependencies |
| Language and build | TypeScript 5.9.2, ES modules, pnpm 11.15.1 |
| Quality | Biome 2.2.4, Node.js test runner, GitHub Actions |
| Container | Optional non-root Node.js slim runtime recipe |

## Testing

```sh
pnpm quality
```

CI uses the same command for a frozen install, format and lint checks, type checking, build, and tests. After building, use `pnpm test` to rerun the suite. Tests exercise the built CLI, the locally installed tarball, and API behavior against loopback fakes, without requiring a Savia account or a running backend.

## Documentation

- [Command reference and built-in help](docs/commands.md)
- [Workspaces, accounts, transactions, transfers, budgets, and funds](docs/finance.md)
- [Reports, forecasts, scenarios, uploads, AI, and MCP grants](docs/jobs-and-integrations.md)
- [Configuration and environment variables](docs/configuration.md)
- [Authentication and credential storage](docs/authentication.md)
- [Output formats and exit codes](docs/output.md)
- [Offline builds, local tarball installation, and Docker](docs/installation.md)

## Related repositories

- [savia-backend](https://github.com/diegnghtmr/savia-backend) — HTTP API, background worker, and OpenAPI contract.
- [savia-web](https://github.com/diegnghtmr/savia-web) — browser workspace and approval review.
- [savia-mobile](https://github.com/diegnghtmr/savia-mobile) — Expo app for Android and iOS.
- [savia-mcp](https://github.com/diegnghtmr/savia-mcp) — MCP interface for scoped reads and proposals.

## License

[MIT](LICENSE).
