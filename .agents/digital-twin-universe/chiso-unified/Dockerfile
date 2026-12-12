FROM node:24-bookworm-slim AS node
FROM golang:1.25.12-bookworm AS go
FROM ghcr.io/astral-sh/uv:0.9.3 AS uv
FROM ubuntu:24.04

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash build-essential ca-certificates curl git libpam0g-dev openssl passwd python3 unzip \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=go /usr/local/go /usr/local/go
COPY --from=uv /uv /usr/local/bin/uv
ENV PATH="/home/twin/.local/bin:/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
ENV PLAYWRIGHT_BROWSERS_PATH="/home/twin/.cache/ms-playwright"
RUN npx --yes playwright@1.64.1 install-deps chromium \
    && /usr/sbin/useradd --uid 1001 --create-home --shell /bin/bash twin
USER twin
ENV HOME="/home/twin"
# Same published application revision used in the local reproduction.
RUN uv tool install --python 3.13 \
    git+https://github.com/microsoft/amplifier-unified@aaea70dc1a608a80a76b001334bf00daa5b4f4ca
