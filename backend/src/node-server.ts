import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSchema } from './db';
import worker, { type MinimalExecutionContext, type WorkerEnv } from './index';
import { createNodeSqliteD1Adapter } from './node-sqlite-d1';

const PORT = Number(process.env.PORT || '8787');
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH || './data/dienstplan.sqlite';
const APP_ENV = process.env.APP_ENV || 'self-hosted-docker';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = process.env.PUBLIC_DIR
  ? path.resolve(process.env.PUBLIC_DIR)
  : path.resolve(__dirname, 'public');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function tryServeStaticPwa(urlPath: string, res: http.ServerResponse): boolean {
  if (!fs.existsSync(PUBLIC_DIR)) return false;

  const cleanPath = decodeURIComponent(urlPath.split('?')[0] || '/');
  const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  let target = path.resolve(PUBLIC_DIR, rel);

  // Prevent directory traversal outside PUBLIC_DIR
  if (!target.startsWith(PUBLIC_DIR)) return false;

  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // SPA fallback to index.html for navigation routes
    const fallback = path.join(PUBLIC_DIR, 'index.html');
    if (!fs.existsSync(fallback)) return false;
    target = fallback;
  }

  const ext = path.extname(target).toLowerCase();
  const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
  const isImmutableAsset = target.includes(`${path.sep}assets${path.sep}`);
  const cacheHeader = isImmutableAsset
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';

  res.statusCode = 200;
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', cacheHeader);
  res.end(fs.readFileSync(target));
  return true;
}

const { db, close } = createNodeSqliteD1Adapter(DB_PATH);
const env: WorkerEnv = { DB: db, APP_ENV };

const ctx: MinimalExecutionContext = {
  waitUntil(promise: Promise<unknown>) {
    promise.catch((err) => {
      console.error(JSON.stringify({ message: 'background task failed', error: String(err) }));
    });
  },
};

async function readIncomingBody(req: http.IncomingMessage): Promise<Uint8Array | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1_048_576) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return undefined;
  return new Uint8Array(Buffer.concat(chunks));
}

async function start(): Promise<void> {
  await ensureSchema(db);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = req.url || '/';
      const method = req.method || 'GET';

      // Serve built Mobile/Tablet Web App (PWA) for non-API GET requests
      if ((method === 'GET' || method === 'HEAD') && !reqUrl.startsWith('/api/')) {
        if (tryServeStaticPwa(reqUrl, res)) {
          return;
        }
      }

      const host = req.headers.host || `localhost:${PORT}`;
      const url = `http://${host}${reqUrl}`;

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) headers.set(k, v.join(', '));
        else if (v !== undefined) headers.set(k, v);
      }

      const body = await readIncomingBody(req);
      const webReq = new Request(url, {
        method,
        headers,
        body: body ? Buffer.from(body) : undefined,
      });

      const webRes = await worker.fetch(webReq, env, ctx);
      res.statusCode = webRes.status;
      webRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      const resBuf = Buffer.from(await webRes.arrayBuffer());
      res.end(resBuf);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ message: 'http server error', error: msg }));
      res.statusCode = msg === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: msg === 'PAYLOAD_TOO_LARGE' ? 'Anfrage zu groß.' : 'Interner Serverfehler.',
        })
      );
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(
      JSON.stringify({
        message: 'dienstplan self-hosted server listening',
        url: `http://${HOST}:${PORT}`,
        dbPath: DB_PATH,
        pwaEnabled: fs.existsSync(path.join(PUBLIC_DIR, 'index.html')),
        env: APP_ENV,
      })
    );
  });

  const shutdown = () => {
    console.log(JSON.stringify({ message: 'shutting down dienstplan server' }));
    server.close(() => {
      close();
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

void start();
