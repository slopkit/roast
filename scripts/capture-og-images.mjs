#!/usr/bin/env node
/**
 * Render og.html designs to 1200×630 PNG screenshots.
 * Usage: node scripts/capture-og-images.mjs
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const targets = [
  { dir: '/home/wito/Projects/slopkit-site', file: 'og.html' },
  { dir: '/home/wito/Projects/slopkit-hurl', file: 'og.html' },
  { dir: '/home/wito/Projects/viber-review/packages/landing', file: 'og.html' },
  { dir: '/home/wito/Projects/viber-kit/packages/components', file: 'og.html' },
];

function startServer(rootDir) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
      const safePath = urlPath === '/' ? '/index.html' : urlPath;
      const filePath = join(rootDir, safePath.replace(/^\//, ''));

      if (!filePath.startsWith(rootDir) || !existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const body = readFileSync(filePath);
      const ext = extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
      res.end(body);
    });

    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

const browser = await chromium.launch();
try {
  for (const target of targets) {
    const { server, port } = await startServer(target.dir);
    const page = await browser.newPage({
      viewport: { width: 1200, height: 630 },
      deviceScaleFactor: 1,
    });

    const url = `http://127.0.0.1:${port}/${target.file}`;
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);

    const outPath = join(target.dir, 'og-image.png');
    await page.screenshot({ path: outPath, type: 'png' });
    console.log(`✓ ${outPath}`);

    await page.close();
    server.close();
  }
} finally {
  await browser.close();
}
