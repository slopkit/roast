# The landing page (roast.slopkit.dev/) is an Astro site built with bun.
FROM oven/bun:1.4-alpine AS landing

WORKDIR /app/landing

COPY landing/package.json landing/bunfig.toml landing/bun.lock ./
RUN bun install --frozen-lockfile

COPY landing ./
RUN bun run build

FROM node:26-alpine

# roast-direct-api verifies TLS against the system CA bundle
# (rustls-platform-verifier) and cannot build its HTTP client without one.
RUN apk add --no-cache ca-certificates

WORKDIR /app

COPY package.json package-lock.json* ./
COPY packages/providers/package.json packages/providers/
COPY packages/api/package.json packages/api/
COPY packages/toolbar/package.json packages/toolbar/

RUN npm install --omit=dev --workspace=@slopkit/roast-api --workspace=@slopkit/roast-providers --workspace=@slopkit/roast-toolbar

COPY packages/providers packages/providers
COPY packages/api packages/api
COPY packages/admin packages/admin
COPY packages/toolbar packages/toolbar
COPY --from=landing /app/landing/dist landing/dist
COPY packages/sample packages/sample
COPY scripts scripts

# The Rust direct-agent service is cross-compiled to a static musl binary by
# the `build:direct-api` CI job (scripts/build-direct-api-musl.sh) and copied
# in here, so the image never compiles Rust and never rebuilds its deps.
COPY dist/roast-direct-api /usr/local/bin/roast-direct-api
RUN chmod +x /usr/local/bin/roast-direct-api scripts/start.sh

ENV PORT=8787
ENV DATABASE_PATH=/data/slopkit-roast.db
ENV DIRECT_API_URL=http://127.0.0.1:8788
ENV DIRECT_API_BIND=127.0.0.1:8788

EXPOSE 8787

VOLUME ["/data"]

CMD ["/app/scripts/start.sh"]
