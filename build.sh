#!/bin/sh
set -eu
cd "$(dirname "$0")"
artifacts=$(mktemp -d)
trap 'find "$artifacts" -depth -delete' EXIT
mkdir "$artifacts/cli" "$artifacts/runtime"
(cd ../acp-chat && pnpm install --frozen-lockfile && pnpm typecheck && pnpm build)
(cd ../co-cell && pnpm build)
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
(cd ../co-cell && npm pack --ignore-scripts --pack-destination "$artifacts/cli")
# Install the Core API library and the Web server's runtime dependencies.
npm install --prefix "$artifacts/runtime" --prefer-offline --no-audit --no-fund \
  --ignore-scripts --omit=optional "$artifacts"/cli/cocell-cli-*.tgz \
  "@agentclientprotocol/sdk@$(node -p "require('./package.json').dependencies['@agentclientprotocol/sdk']")" \
  "postgres@$(node -p "require('./package.json').dependencies.postgres")" \
  "httpxy@$(node -p "require('./package.json').dependencies.httpxy")" \
  "ws@$(node -p "require('./package.json').dependencies.ws")"
rm -f "$artifacts/runtime/node_modules/.bin/cocell" \
  "$artifacts/runtime/node_modules/.bin/cocelld" \
  "$artifacts/runtime/node_modules/@cocell/cli/dist/cli.js" \
  "$artifacts/runtime/node_modules/@cocell/cli/dist/cocelld.js"
# The reducer is a standalone JS entry, without browser dependencies.
chat="$artifacts/runtime/node_modules/@cocell/acp-chat"
mkdir -p "$chat/dist"
cp ../acp-chat/package.json "$chat/"
cp ../acp-chat/dist/state.js "$chat/dist/"
docker buildx build --load --build-context runtime="$artifacts/runtime" -t co-cell-web:dev .
