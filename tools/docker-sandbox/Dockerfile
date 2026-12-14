# Build with an explicit, already available base and a reviewed Codex binary.
# The context contains only the pinned Codex distribution and these SDK files.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
USER root
COPY --chmod=0555 codex codex-code-mode-host codex-exec-server /usr/local/bin/
COPY --chmod=0444 sandbox-worker.mjs codex-stream.mjs agent-command.mjs instance-xdg.mjs /opt/chiso/
RUN mkdir -p /work /state /run/secrets && chmod 0755 /opt/chiso /usr/local/bin /usr/local/bin/codex* && chmod 0444 /opt/chiso/*.mjs && chown 1001:1001 /work /state /run/secrets
ENV HOME=/state CODEX_HOME=/state/codex
WORKDIR /work
USER 1001:1001
LABEL ms.chiso.sandbox.protocol="1" ms.chiso.sandbox.harness="codex"
ENTRYPOINT ["node", "/opt/chiso/sandbox-worker.mjs"]
