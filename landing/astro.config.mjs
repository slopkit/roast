import { defineConfig } from 'astro/config';
import slopkit from '@slopkit/brand';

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
  ],
});
