# Ubuntu and Node base shared by both the build and runtime stages.
FROM ubuntu:24.04 AS node-base
ARG NODE_VERSION=24.14.1
ARG TARGETARCH
LABEL description="Ubuntu 24.04 + Node.js v${NODE_VERSION} + PM2"
WORKDIR /Server
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl xz-utils ca-certificates libstdc++6 libatomic1 passwd \
    && update-ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Select the official archive for the image architecture and verify its SHA256.
RUN set -eu; \
    case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
      amd64) node_arch=x64 ;; \
      arm64) node_arch=arm64 ;; \
      *) echo "Unsupported image architecture" >&2; exit 1 ;; \
    esac; \
    archive="node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"; \
    cd /tmp; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/${archive}"; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"; \
    grep " ${archive}\$" SHASUMS256.txt | sha256sum --check -; \
    tar -xJf "${archive}" -C /usr/local --strip-components=1 --no-same-owner; \
    rm "${archive}" SHASUMS256.txt; \
    node --version; npm --version

FROM node-base AS builder
WORKDIR /build
COPY package.json package-lock.json .npmrc ./
COPY logServer/package.json ./logServer/package.json
COPY hall/package.json ./hall/package.json
COPY match/package.json ./match/package.json
COPY client-web/package.json ./client-web/package.json
COPY game-server/package.json ./game-server/package.json
COPY slots/package.json ./slots/package.json
RUN npm ci
COPY . .
# Emit the existing production bundle; source files stay out of the final image.
ARG GOGAME_SERVER_FORMAT=jsc
RUN case "$GOGAME_SERVER_FORMAT" in \
      js) npm run build:prodJs -- --no-static ;; \
      jsc) npm run build:prod -- --no-static ;; \
      *) echo "Unsupported GOGAME_SERVER_FORMAT: $GOGAME_SERVER_FORMAT" >&2; exit 1 ;; \
    esac
RUN node --import tsx scripts/build-docker-tools.ts "$GOGAME_SERVER_FORMAT"

FROM node-base AS runtime
WORKDIR /Server
RUN useradd --uid 10001 --user-group --create-home --shell /bin/bash gogame
ENV PATH="/Server/node_modules/.bin:${PATH}"
COPY --from=builder --chown=gogame:gogame /build/dist/production/ ./
RUN npm ci --omit=dev && mkdir -p /Server/logs && chown -R gogame:gogame /Server
COPY --from=builder /build/dist/docker-tools/ /usr/local/lib/gogame/
COPY --chmod=755 docker/gogame-tool /usr/local/bin/gogame-tool
ENV NODE_ENV=production GOGAME_ENV=prod IS_DEV=0 GOGAME_DOCKER=1
USER gogame
# Compose selects exactly one application per Node container with --only.
# The mounted bundle's launcher and shared/cjs-manifest.json select JS or JSC.
ENTRYPOINT ["pm2-runtime"]
CMD ["start", "ecosystem.config.cjs", "--only", "gogame-hall"]
