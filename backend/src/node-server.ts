import http from 'node:http';
import { ensureSchema } from './db';
import worker, { type MinimalExecutionContext, type WorkerEnv } from './index';
import { createNodeSqliteD1Adapter } from './node-sqlite-d1';

const PORT = Number(process.env.PORT || '8787');
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH || './data/dienstplan.sqlite';
const APP_ENV = process.env.APP_ENV || 'self-hosted-docker';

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
      const host = req.headers.host || `localhost:${PORT}`;
      const url = `http://${host}${req.url || '/'}`;

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) headers.set(k, v.join(', '));
        else if (v !== undefined) headers.set(k, v);
      }

      const body = await readIncomingBody(req);
      const webReq = new Request(url, {
        method: req.method || 'GET',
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
      res.end(JSON.stringify({ error: msg === 'PAYLOAD_TOO_LARGE' ? 'Anfrage zu groß.' : 'Interner Serverfehler.' }));
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(
      JSON.stringify({
        message: 'dienstplan self-hosted server listening',
        url: `http://${HOST}:${PORT}`,
        dbPath: DB_PATH,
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
