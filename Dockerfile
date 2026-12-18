FROM node:22-alpine
WORKDIR /app
COPY --from=runtime --chown=1000:1000 /node_modules/ ./node_modules/
COPY --chown=1000:1000 server ./server
COPY --chown=1000:1000 scripts/import-sqlite.ts ./scripts/import-sqlite.ts
COPY --chown=1000:1000 dist ./dist
COPY --chown=1000:1000 package.json shared.ts ./
ENV PATH="/app/node_modules/.bin:${PATH}"
USER 1000:1000
RUN cocell --version && node -e "Promise.all([import('@cocell/acp-chat/state'),import('httpxy'),import('@agentclientprotocol/sdk/unstable')])"
CMD ["node","server/index.ts"]
