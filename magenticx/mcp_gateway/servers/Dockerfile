# mcp_servers — the platform's own MCP servers, for services with no public one.
#
# ``mcp_gateway/egress`` is the door every MCP connection leaves through; this
# is what runs on our side of it. One container for all of them, a folder and a
# port each. Today there is one:
#
#   outlook (8101)  Outlook mail and calendar over Microsoft Graph, by the
#                   open-source @softeria/ms-365-mcp-server (MIT), pinned with
#                   its whole dependency tree in outlook/package-lock.json.
#
# It holds no secret and stores nothing: each request brings the user's own
# short-lived Microsoft token (Authorization: Bearer), which the bridge keeps
# encrypted and refreshes. It sits on ``mcp_net`` alone, which has no route
# out, so it reaches Microsoft only through ``mcp_gateway`` (HTTPS_PROXY), and
# only ``agents`` and ``dialogue_bridge`` reach it.
#
# To update it: pick a release at least 14 days old, change the version in
# outlook/package.json, run ``npm install --package-lock-only --ignore-scripts
# --omit=optional`` there, and read its changelog for renamed tools.

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /servers/outlook
COPY outlook/package.json outlook/package-lock.json ./
# No install scripts, and none of the optional packages (an OS keychain, Azure
# Key Vault): this server keeps no credentials.
RUN npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
# The release tag, passed in by CD; recorded as a label only.
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="magenticx_mcp_servers" \
      org.opencontainers.image.description="The platform's own MCP servers (Outlook)" \
      dev.magenticx.app-version="${APP_VERSION}"
# Nothing is installed at run time.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-*
COPY --from=build --chown=root:root /servers /servers
COPY --chmod=0444 outlook/tools.txt /servers/outlook/tools.txt
# NODE_USE_ENV_PROXY: Node's own fetch goes through HTTPS_PROXY.
# Its log files are a copy of nothing we keep (/tmp is memory). Its audit log
# would write each user's address to ours, so it is off. Its rate limit counts
# by address, and every user comes from the same two: ours count by user.
# The last two keep it small for the model: a list's longest page, and the size
# of one tool's definition (some describe every field of an email).
ENV NODE_ENV=production \
    NODE_USE_ENV_PROXY=1 \
    HTTPS_PROXY=http://mcp_gateway:4750 \
    MS365_MCP_LOG_DIR=/tmp/logs \
    MS365_MCP_AUDIT_LOG=false \
    MS365_MCP_RATE_LIMIT_DISABLED=true \
    MS365_MCP_MAX_TOP=50 \
    MS365_MCP_TOOL_DEFINITION_BUDGET=4096
USER node
WORKDIR /servers/outlook
EXPOSE 8101
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8101/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["node", "node_modules/@softeria/ms-365-mcp-server/dist/index.js"]
CMD ["--http", "0.0.0.0:8101", "--enabled-tools-file", "/servers/outlook/tools.txt", \
     "--no-dynamic-registration", "--no-client-metadata-documents"]
