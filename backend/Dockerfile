# Stage 1: Bundle TypeScript server into a single zero-dependency ESM file
FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build:node

# Stage 2: Minimal production runtime (Node.js 22+ built-in SQLite, zero node_modules!)
FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV DB_PATH=/data/dienstplan.sqlite

RUN mkdir -p /data && chown -R node:node /data /app
COPY --from=builder --chown=node:node /app/dist/server.mjs ./server.mjs

USER node
EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.mjs"]
