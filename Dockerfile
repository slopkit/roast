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

ENV PORT=8787
ENV DATABASE_PATH=/data/slopkit-roast.db

EXPOSE 8787

VOLUME ["/data"]

CMD ["npm", "run", "start", "-w", "@slopkit/roast-api"]
