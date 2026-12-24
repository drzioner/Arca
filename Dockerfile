# Two stages. The builder installs every dependency and runs `next build` with
# `output: "standalone"` (next.config.ts), which traces the files the server really
# needs into .next/standalone. The runner copies only that: no full node_modules, no
# src/, no .next/cache. Layer order matters for updates: node_modules first (changes only
# when pnpm-lock.yaml does), the app code last (changes every release), so an update
# pulls the small code layers and reuses the big dependency layer.
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS builder

WORKDIR /app

# pnpm-workspace.yaml says which packages may run their install script (none needs one).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# The same pnpm as "packageManager" in package.json.
RUN npm install -g pnpm@12.23.0 && pnpm install --frozen-lockfile

COPY . .

# build/changes.json lists the commits since the last release (publish.yml writes it);
# a build without it (docker build on a PC) gets an empty list instead of failing.
RUN mkdir -p build && { [ -f build/changes.json ] || echo '{"since":null,"commits":[]}' > build/changes.json; }

RUN pnpm run build

# Empty folders for the runner, which has no shell to make them with.
RUN mkdir -p /empty/data /empty/cache


# Google's distroless Node 26 on Debian 13, the same as the builder: Node, its libraries and
# the certificates, without a shell, coreutils or a package manager. So this stage has no RUN,
# and ENTRYPOINT is a list. The digest is the index of the `latest` tag of 2026-12-23
# (Node 26.15.1). To look inside a container, see "Troubleshooting" in DOCKER.md.
FROM gcr.io/distroless/nodejs26-debian13@sha256:351a33934f885827006929ac6195ad0b6dacd860f039285affa9ff7f23daa578 AS runner

WORKDIR /app

# The base leaves its Node out of PATH; with it, `docker exec <container> node …` and a health
# check that calls `node` work as they do on the official Node images.
ENV PATH=/nodejs/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

ENV NODE_ENV=production
# The standalone server listens on these; Docker maps the port.
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

# Cookies are only marked Secure when explicitly opted in; set to "true" if you
# terminate TLS in front of this container (reverse proxy). Left false by
# default so plain-HTTP deployments (e.g. Unraid LAN access) keep sessions.
ENV COOKIE_SECURE=false

# The database lives on a mounted volume, never in the image. Everything else that
# must survive an update (uploads, backups) lives next to it.
ENV DB_PATH=/data/finance.db

# Which build this is (publish.yml passes them): a release image is built from the
# vX.Y.Z tag; the dev image says "Beta" in the app so it is never mistaken for one.
ARG ARCA_BUILD_REF=""
ARG ARCA_BUILD_SHA=""
ARG ARCA_BUILD_DATE=""
ENV ARCA_BUILD_REF=$ARCA_BUILD_REF
ENV ARCA_BUILD_SHA=$ARCA_BUILD_SHA
ENV ARCA_BUILD_DATE=$ARCA_BUILD_DATE

# 1. The traced production dependencies: the big layer, stable between releases. pnpm's
#    layout is links into node_modules/.pnpm; COPY keeps links inside the folder it copies.
COPY --from=builder /app/.next/standalone/node_modules ./node_modules
# 2. The server and the build output: small, changes every release. Copied piece by
#    piece on purpose: the tracer also drops stray project folders (src/, tests/, …)
#    into .next/standalone, and none of those belong in the image.
COPY --from=builder /app/.next/standalone/package.json ./package.json
COPY --from=builder /app/.next/standalone/server.js ./server.js
COPY --from=builder /app/.next/standalone/.next ./.next
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
# Settings › About reads the release notes from this file at runtime.
COPY --from=builder /app/CHANGELOG.md ./CHANGELOG.md
# …and, on prerelease builds, the commits since the last release from this one.
COPY --from=builder /app/build/changes.json ./build/changes.json

# Alert capture's OCR reads its language models from ocr/traineddata at runtime
# (next.config.ts includes them in the trace for /api/transactions/parse-alert); the
# tesseract.js worker script and wasm core ride along with the traced node_modules.
COPY --from=builder /app/.next/standalone/ocr ./ocr

COPY docker-entrypoint.mjs ./docker-entrypoint.mjs

# The app runs as uid and gid 1000, a user without a name in this image. It writes to two places only, so the rest can
# be a read-only file system (docker run --read-only, with a tmpfs on /tmp and on
# /app/.next/cache). /data gets its owner before VOLUME, so a new named volume copies it;
# a bind mount keeps the owner it has on the host.
COPY --from=builder --chown=1000:1000 /empty/cache ./.next/cache
COPY --from=builder --chown=1000:1000 /empty/data /data

# Persist the SQLite database here. This is an ANONYMOUS volume by default:
# you MUST bind-mount a host path to /data (e.g. -v /mnt/user/appdata/arca:/data)
# in your docker run / Unraid template, or data will be lost when the
# container is recreated.
VOLUME ["/data"]

USER 1000:1000

EXPOSE 3000

ENTRYPOINT ["/nodejs/bin/node", "/app/docker-entrypoint.mjs"]
