# Stage 1: Build Mobile/Tablet Web App (PWA)
FROM node:22-slim AS web-builder
WORKDIR /repo

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build

# Stage 2: Bundle TypeScript backend server into a single zero-dependency ESM file
FROM node:22-slim AS server-builder
WORKDIR /app

COPY backend/package.json backend/package-lock.json ./
RUN npm ci

COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build:node

# Stage 3: Minimal production runtime (Node.js 22+ built-in SQLite + built-in PWA!)
FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV DB_PATH=/data/dienstplan.sqlite
ENV PUBLIC_DIR=/app/public

RUN mkdir -p /data /app/public && chown -R node:node /data /app
COPY --from=server-builder --chown=node:node /app/dist/server.mjs ./server.mjs
COPY --from=web-builder --chown=node:node /repo/dist ./public

USER node
EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.mjs"]
