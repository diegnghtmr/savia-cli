# Savia CLI

Local executable and thin client of the Savia API; it does not provide finance, authentication, identity, workspace, SDK, or remote-data behavior.

## Install

```sh
pnpm add -g savia-cli
```

## Commands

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

Commands:
  doctor        Show local runtime diagnostics.
  api ping      Check API connectivity (GET /health).
  config get    Print a stored config value.
  config set    Store a config value.
  config unset  Remove a stored config value.
  config list   List stored config values.
  config path   Print the config file path.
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
- `workspace_id` — a UUID. Not read by any command in this slice; it exists
  so it can be set ahead of the command that will consume it.
- `output` — the default output format, one of `table`, `json`, or `csv`.
  Not yet consumed by any command; the shared output layer will read it.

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

Only `--help`, `--version`, `doctor`, `api ping`, and `config
get/set/unset/list/path` succeed. Other invocations print the generic usage
error to stderr and exit `2`; internal failures print a generic error and
exit `1`. Successful commands exit `0` with no stderr.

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
