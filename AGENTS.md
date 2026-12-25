# Roast: agent rules

Roast is a self-hosted visual review service at roast.slopkit.dev. README and `docs/` cover running it, the admin, the embed and deploying.

## Architecture

- The backend is a self-hosted Hono API on Node. Keep it off Cloudflare Workers.
- Pin Node to the newest major (26 today) in `.nvmrc`, `engines` and the Dockerfile, and move all three together.
- Sites integrate through a generic per-site HTML script embed, not a review portal that frames the site in an iframe: the script gets direct DOM access and avoids framing and CSP problems. An Astro integration (`@slopkit/roast-astro`) waits until the embed is settled.
- Keep VCS access behind the `ReviewProvider` interface in `packages/providers`; API routes and the toolbar stay free of GitLab-specific code.
- Keep admin project onboarding to three steps: GitLab URL (default gitlab.com), OAuth connect or token, project picker.

## UI

- Build the admin and review UIs from SlopKit UI (Clown) `vk-*` web components, loaded from the hosted kit (`packages/api/src/kit-base.ts`), with no React or Vue build step; match the kit's visual design.
- The review shell is `vk-dock` (tab slot, pin, push, overlay, resize) with `vk-popover` for comments and `vk-command-palette` (⌘K).
- Panel chrome lives in shadow DOM with the kit CSS loaded only inside it; pins and the overlay stay in light DOM.
- Keep SlopKit UI in the background of product copy (landing, docs): Roast is the product.

## Landing

`landing/` is an Astro site on `@slopkit/brand`, like every SlopKit product site, and its copy follows `packages/brand/VOICE.md` in slopkit/site. It stays outside the npm workspace on purpose: it has its own bun lockfile. The API serves `landing/dist`.
