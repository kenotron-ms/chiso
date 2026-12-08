FROM node:24-bookworm AS node_runtime
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates git make libpam0g libstdc++6 procps && useradd --create-home --uid 1001 agentverify
COPY --from=node_runtime /usr/local/ /usr/local/
USER agentverify
