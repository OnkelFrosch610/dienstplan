import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDistDir = path.resolve(__dirname, '../dist');
const hasBuiltWebApp = fs.existsSync(path.join(webDistDir, 'index.html'));

export default defineConfig({
  publicDir: hasBuiltWebApp ? webDistDir : false,
  plugins: [cloudflare()],
});
