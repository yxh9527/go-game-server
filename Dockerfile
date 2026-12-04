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
COPY hall/package.json ./hall/package.json
COPY match/package.json ./match/package.json
COPY client-web/package.json ./client-web/package.json
COPY game-server/package.json ./game-server/package.json
RUN npm ci
COPY . .
# Emit the existing production bundle; source files stay out of the final image.
RUN npm run build:prod

FROM node-base AS runtime
WORKDIR /Server
# PM2 is a deployment tool, separate from the application's locked dependencies.
# For reproducible releases set an exact PM2_VERSION tested in your environment.
ARG PM2_VERSION=6
RUN useradd --uid 10001 --user-group --create-home --shell /bin/bash gogame \
    && npm install --global pm2@${PM2_VERSION}
COPY --from=builder --chown=gogame:gogame /build/dist/production/ ./
RUN npm ci --omit=dev && chown -R gogame:gogame /Server
COPY --from=builder --chown=gogame:gogame /build/dist/production/docker/healthcheck.cjs /usr/local/lib/gogame-healthcheck.cjs
COPY --from=builder --chown=gogame:gogame /build/dist/production/docker/export-production.cjs /usr/local/lib/gogame-export.cjs
COPY --from=builder --chown=gogame:gogame /build/dist/production/docker/validate-deployment.cjs /usr/local/lib/gogame-validate.cjs
ENV NODE_ENV=production GOGAME_ENV=prod IS_DEV=0 GOGAME_DOCKER=1
USER gogame
# Compose selects exactly one application per Node container with --only.
ENTRYPOINT ["pm2-runtime"]
CMD ["start", "ecosystem.config.cjs", "--only", "gogame-hall"]
