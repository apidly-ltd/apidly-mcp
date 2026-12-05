# syntax=docker/dockerfile:1
# Apidly MCP server (stdio). Build from the root of github.com/apidly-ltd/apidly-mcp, which carries vendor/sdk:
#   docker build -t apidly-mcp .
#   docker run --rm -i -e APIDLY_API_KEY apidly-mcp                  # read-only tools
#   docker run --rm -i -e APIDLY_API_KEY apidly-mcp --allow-writes   # also the tools that change things
# No runtime dependencies, so there is no install step. Base images are pinned by digest; bump them together.

# node:26-trixie-slim
FROM node:26-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS build
WORKDIR /app
COPY package.json README.md LICENSE* NOTICE* ./
COPY bin ./bin
COPY src ./src
COPY vendor ./vendor
# Tests stay out of the image, and the server must start and print its version before the image is kept.
RUN find src vendor -name '*.test.js' -delete \
 && node bin/apidly-mcp.js --version

# gcr.io/distroless/nodejs26-debian13:nonroot (no shell, no package manager, uid 65532)
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:077050cf9333a4f9e51239fa2d51edb4cb1d31047eb23bfc428a2b33218ddb98
LABEL org.opencontainers.image.title="apidly-mcp" \
      org.opencontainers.image.description="Model Context Protocol server for Apidly (stdio). Read-only unless started with --allow-writes." \
      org.opencontainers.image.source="https://github.com/apidly-ltd/apidly-mcp" \
      org.opencontainers.image.url="https://apidly.com/docs/mcp" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.vendor="APIDLY LTD" \
      io.modelcontextprotocol.server.name="io.github.apidly-ltd/apidly-mcp"
ENV NODE_ENV=production
WORKDIR /app
# Files stay owned by root: the server's user can read them but not change them.
COPY --from=build /app /app
USER 65532:65532
# The API key comes from the environment at run time (APIDLY_API_KEY); nothing secret is in the image.
ENTRYPOINT ["/nodejs/bin/node", "/app/bin/apidly-mcp.js"]
