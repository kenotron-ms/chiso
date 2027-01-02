# Build a Linux filesystem, never install or start Chiso on the build host.
FROM golang:1.27.5-bookworm AS builder
WORKDIR /src
COPY go.mod go.sum ./
COPY native/crush/go.mod ./native/crush/go.mod
COPY native/crush/upstream/go.mod ./native/crush/upstream/go.mod
COPY internal/browserautomation/go.mod ./internal/browserautomation/go.mod
RUN go mod download
COPY guidance.go ./
COPY context/output-quality.md ./context/output-quality.md
COPY .amplifier/skills/chiso-coordination/SKILL.md ./.amplifier/skills/chiso-coordination/SKILL.md
COPY cmd ./cmd
COPY internal ./internal
COPY native ./native
RUN apt-get update && apt-get install -y --no-install-recommends python3 && python3 native/crush/source.py
COPY sdk-chat ./sdk-chat
COPY web/embed.go ./web/embed.go
COPY web/dist ./web/dist
COPY web/dist-public ./web/dist-public
ARG CHISO_VERSION
RUN test -n "$CHISO_VERSION" && CGO_ENABLED=0 go build -tags android_local -trimpath -ldflags "-s -w -X main.version=$CHISO_VERSION" -o /chiso ./cmd/chiso

FROM debian:bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash busybox-static ca-certificates curl git python3 python3-venv python3-pip \
    build-essential openssh-client procps iproute2 util-linux \
    e2fsprogs xz-utils && rm -rf /var/lib/apt/lists/*
ARG NODE_VERSION=22.24.0
RUN curl -fsSLo /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.xz" \
    && echo '2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152  /tmp/node.tar.xz' | sha256sum -c - \
    && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 && rm /tmp/node.tar.xz
RUN mkdir -p /usr/share/chiso && dpkg-query -W -f='${binary:Package}\t${Version}\t${source:Package}\t${source:Version}\n' > /usr/share/chiso/debian-packages.tsv
RUN useradd --create-home --shell /bin/bash chiso && mkdir -p /home/chiso/projects && chown chiso:chiso /home/chiso/projects
COPY --from=builder /usr/local/go /usr/local/go
RUN ln -s /usr/local/go/bin/go /usr/local/bin/go && ln -s /usr/local/go/bin/gofmt /usr/local/bin/gofmt

FROM base AS application
COPY sdk-chat /application/sdk-chat
ARG NPM_REGISTRY=https://registry.npmjs.org/
# Prepare Linux dependencies while building, so opening the phone UI never
# holds the chat catalog waiting for a first-run registry download.
RUN cd /application/sdk-chat \
    && npm ci --ignore-scripts --no-audit --no-fund --registry="$NPM_REGISTRY" --cache=/tmp/npm-cache \
    && rm -rf /tmp/npm-cache
COPY --from=builder /chiso /application/bin/chiso
COPY native/crush/upstream-LICENSE.md /application/licenses/Crush-LICENSE.md
COPY android/runtime/guest-init.sh /application/guest-init
COPY android/runtime/vsock-service.py /application/vsock-service.py
COPY android/runtime/unified-supervisor.py /application/unified-supervisor.py
COPY android/runtime/udhcpc-script.sh /application/udhcpc-script
ARG CHISO_VERSION
ARG CHISO_COMMIT
RUN chmod 755 /application/guest-init /application/udhcpc-script && printf '{"version":"%s","commit":"%s"}\n' "$CHISO_VERSION" "$CHISO_COMMIT" > /application/version.json

FROM application AS application-image
RUN mkdir -p /out && truncate -s 2G /out/application.ext4 \
    && mke2fs -q -t ext4 -F -m 0 -O '^metadata_csum_seed' -d /application /out/application.ext4 \
    && gzip -1 /out/application.ext4

FROM base AS boot
RUN apt-get update && apt-get install -y --no-install-recommends cpio && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /boot-root/bin /boot-root/dev /boot-root/proc /boot-root/sys /boot-root/newroot /out \
    && cp /bin/busybox /boot-root/bin/busybox
COPY android/runtime/boot-init.sh /boot-root/init
RUN chmod 755 /boot-root/init && cd /boot-root \
    && find . -print0 | cpio --null -o --format=newc | gzip -1 > /out/boot.imgz

FROM debian:bookworm-slim AS image
RUN apt-get update && apt-get install -y --no-install-recommends e2fsprogs && rm -rf /var/lib/apt/lists/*
COPY --from=base / /guest/
RUN rm -rf /guest/var/cache/apt /guest/tmp/* \
    && mkdir -p /out && truncate -s 4G /out/rootfs.ext4 \
    && mke2fs -q -t ext4 -F -m 0 -O '^metadata_csum_seed' -d /guest /out/rootfs.ext4 \
    && gzip -1 /out/rootfs.ext4

# Matching source packages are exported for signed distributions, not embedded in the APK.
FROM base AS debian-sources
RUN sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && mkdir -p /out/debian-source \
    && cd /out/debian-source \
    && awk -F '\t' '{ print $3 "=" $4 }' /usr/share/chiso/debian-packages.tsv | sort -u > /tmp/source-packages \
    && xargs -r -n 8 apt-get source --download-only --only-source < /tmp/source-packages \
    && cp /usr/share/chiso/debian-packages.tsv /out/ \
    && tar -C /out/debian-source -czf /out/android-debian-sources.tar.gz . \
    && tar -C /usr/local/go -czf /out/android-go-toolchain-source.tar.gz src misc lib go.env VERSION LICENSE README.md SECURITY.md codereview.cfg \
    && rm -rf /out/debian-source

FROM scratch AS source-artifacts
COPY --from=debian-sources /out/ /

FROM scratch AS artifacts
COPY --from=image /out/ /
COPY --from=boot /out/ /
COPY --from=application-image /out/ /
COPY --from=application /application/version.json /version.json
