FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/cocell-ai/cocell-web"
WORKDIR /app
COPY --from=runtime --chown=1000:1000 /node_modules/ ./node_modules/
COPY --chown=1000:1000 server ./server
COPY --chown=1000:1000 host/cocell-codex-acp ./host/
COPY --chown=1000:1000 scripts/import-sqlite.ts ./scripts/import-sqlite.ts
COPY --chown=1000:1000 dist ./dist
COPY --chown=1000:1000 package.json shared.ts ./
USER 1000:1000
RUN node -e "Promise.all([import('@cocell/cli/api'),import('@cocell/acp-chat/state'),import('httpxy'),import('ws'),import('@agentclientprotocol/sdk'),import('@agentclientprotocol/sdk/experimental/ws-client'),import('@agentclientprotocol/sdk/experimental/http-client')])"
CMD ["node","server/index.ts"]
