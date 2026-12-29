# syntax=docker/dockerfile:1

FROM node:22-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS bootstrap
COPY prisma ./prisma
COPY prisma.config.ts tsconfig.json tsconfig.build.json nest-cli.json ./
COPY scripts ./scripts

ARG DATABASE_URL="postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder"
ENV DATABASE_URL=${DATABASE_URL}

RUN npx prisma generate

FROM deps AS builder
COPY prisma ./prisma
COPY prisma.config.ts tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src

# Prisma 7 reads DATABASE_URL from prisma.config.ts during generate without connecting.
ARG DATABASE_URL="postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder"
ENV DATABASE_URL=${DATABASE_URL}

RUN npx prisma generate \
  && npm run build \
  && cp -a node_modules/.prisma /tmp/.prisma \
  && npm prune --omit=dev \
  && rm -rf node_modules/.prisma \
  && mv /tmp/.prisma node_modules/.prisma

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001
ENV EXPORT_STORAGE_DIR=/app/data/exports
ENV EVIDENCE_STORAGE_DIR=/app/data/evidence

RUN apk add --no-cache font-noto-cjk \
  && mkdir -p /app/data/exports /app/data/evidence \
  && chown -R node:node /app/data

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/prisma ./prisma

USER node
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/v1/health?mode=live').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/main"]
