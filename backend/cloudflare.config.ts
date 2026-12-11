import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'dienstplan-api',
    entrypoint: './src/index.ts',
    compatibilityDate: '2026-12-10',
    compatibilityFlags: ['nodejs_compat'],
    observability: {
      enabled: true,
      logs: { enabled: true, headSamplingRate: 1 },
      traces: { enabled: true, headSamplingRate: 0.1 },
    },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    env: {
      APP_ENV: bindings.text('production'),
      DB: bindings.d1({
        ...(process.env.CLOUDFLARE_D1_ID ? { id: process.env.CLOUDFLARE_D1_ID } : {}),
        name: 'dienstplan-cloud-db',
        jurisdiction: 'eu',
      }),
    },
  },
});
