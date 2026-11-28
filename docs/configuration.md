# Configuration

[Command reference](commands.md) · [Authentication](authentication.md)

## Config file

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
  (see [Workspaces](finance.md#workspaces)); read by every workspace-scoped command as the
  fallback under `--workspace <uuid>`.
- `output` — the default output format, one of `table`, `json`, or `csv`.
  Read by commands supporting structured output (see [Output](output.md)) as the fallback under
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

## Environment variables

- `SAVIA_API_URL` — overrides the Savia API base URL. Must be an absolute
  `http` or `https` URL; `http` is only accepted against a loopback host
  (`127.0.0.1`, `::1`, `localhost`), which is what the test suite uses to
  point the CLI at an in-process fake API. Defaults to the production API
  (`https://api.savia.app`).
- `SAVIA_API_TIMEOUT_MS` — overrides the default 30 second request timeout,
  in milliseconds. Must be an integer between `1` and `300000` (5 minutes)
  inclusive; anything else (`0`, negative, non-numeric, fractional, or over
  the ceiling) is an invocation error. There is no `--timeout` flag.
- `SAVIA_CONFIG_DIR` — overrides the config directory (see [Config file](#config-file)).
  Mainly useful for tests, so they never read or write the real home
  directory.
- `SAVIA_TOKEN` — a Savia CLI token (`svt_` followed by 43 base64url
  characters) to use instead of the credential store, mainly for CI and
  automation. Takes precedence over any stored credential, is never
  persisted, and is never printed. An invalid value is rejected before any
  API call is made.
- `SAVIA_CREDENTIAL_STORE` — overrides credential storage backend selection
  (see [Authentication](authentication.md)). Must be `keychain` or `file`.
- `SAVIA_AUTH_POLL_INTERVAL_MS` — test/advanced only: overrides the wait
  between `auth login` polls (and the increment applied on a `slow_down`
  response) instead of honoring the server-given interval. Must be a
  non-negative integer; there is no reason to set this outside a test.
