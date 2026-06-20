FROM node:26-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
COPY packages/providers/package.json packages/providers/
COPY packages/api/package.json packages/api/

RUN npm install --workspace=@viber-review/api --workspace=@viber-review/providers

COPY packages/providers packages/providers
COPY packages/api packages/api
COPY packages/admin packages/admin
COPY packages/toolbar packages/toolbar
COPY packages/landing packages/landing
COPY scripts scripts

RUN npm run build

ENV PORT=8787
ENV DATABASE_PATH=/data/viber-review.db

EXPOSE 8787

VOLUME ["/data"]

CMD ["npm", "run", "start", "-w", "@viber-review/api"]
