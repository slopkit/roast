FROM rust:1-alpine AS rust-build

RUN apk add --no-cache build-base
WORKDIR /src
COPY rust/Cargo.toml rust/rust-toolchain.toml ./rust/
COPY rust/direct-api ./rust/direct-api
RUN cargo build --release --manifest-path rust/Cargo.toml -p roast-direct-api

FROM node:26-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
COPY packages/providers/package.json packages/providers/
COPY packages/api/package.json packages/api/

RUN npm install --workspace=@slopkit/roast-api --workspace=@slopkit/roast-providers

COPY packages/providers packages/providers
COPY packages/api packages/api
COPY packages/admin packages/admin
COPY packages/toolbar packages/toolbar
COPY packages/landing packages/landing
COPY packages/sample packages/sample
COPY scripts scripts

RUN npm run build:server

COPY --from=rust-build /src/rust/target/release/roast-direct-api /usr/local/bin/roast-direct-api
RUN chmod +x /usr/local/bin/roast-direct-api scripts/start.sh

ENV PORT=8787
ENV DATABASE_PATH=/data/slopkit-roast.db
ENV DIRECT_API_URL=http://127.0.0.1:8788
ENV DIRECT_API_BIND=127.0.0.1:8788

EXPOSE 8787

VOLUME ["/data"]

CMD ["/app/scripts/start.sh"]
