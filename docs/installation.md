# Installation and Docker

[Back to Savia CLI](../README.md)

## From source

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

## From a local tarball

After building from source, package the current version and install it locally
with npm:

```sh
npm pack
npm install --offline --global ./savia-cli-0.1.0.tgz
savia --version
```

The tarball contains the compiled `dist/`, the README and its reference
docs, the [MIT license](../LICENSE), and the package manifest. It has no runtime
dependencies. `"private": true` prevents registry publication but does not
prevent local packaging or installation.

## Docker usage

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
