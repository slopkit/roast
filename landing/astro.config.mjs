import { readFile, writeFile } from 'node:fs/promises';
import { defineConfig } from 'astro/config';
import slopkit from '@slopkit/brand';

// The brand layout preloads two fonts. Roast sets only its name in the header
// in Bricolage Grotesque, so fetching those 77 KB first delays the text below
// it. The font still loads, once the stylesheet asks for it.
const BRAND_FONT_PRELOAD = /<link rel="preload" href="[^"]*\/bricolage-grotesque-[^"]*"[^>]*>/;

/** @type {import('astro').AstroIntegration} */
const loadBrandFontLater = {
  name: 'load-brand-font-later',
  hooks: {
    'astro:build:done': async ({ dir }) => {
      const page = new URL('index.html', dir);
      const html = await readFile(page, 'utf8');
      if (!BRAND_FONT_PRELOAD.test(html)) {
        throw new Error('@slopkit/brand no longer preloads Bricolage Grotesque: remove loadBrandFontLater');
      }
      await writeFile(page, html.replace(BRAND_FONT_PRELOAD, ''));
    },
  },
};

// The Roast app (packages/api) serves dist/ at roast.slopkit.dev/, next to
// /admin/, /sample/ and the toolbar.
export default defineConfig({
  // One small page: inline its CSS so it does not block the first paint.
  build: { inlineStylesheets: 'always' },
  integrations: [
    slopkit({
      product: 'roast',
      nav: [
        { label: 'How it works', href: '/#how' },
        { label: 'Sample', href: '/sample/' },
        { label: 'Admin', href: '/admin/' },
      ],
    }),
    loadBrandFontLater,
  ],
});
