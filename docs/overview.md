# Overview

Slopkit Roast is a browser-based page editor for static HTML built with [SlopKit UI](https://ui.slopkit.dev) components (public name Clown, [github.com/slopkit/clown](https://github.com/slopkit/clown); formerly Viber Kit).

## Goals

1. **Visual editing** — select, move, and configure components on a canvas without hand-editing markup
2. **Agent-assisted** — chat panel for AI agents to insert components, adjust properties, and refactor layout
3. **Export** — produce a portable single-file or multi-file static HTML artifact
4. **GitLab workflow** — save changes, open merge requests, trigger CI from the editor
5. **Cursor integration** — bridge to Cursor IDE for power-user agent sessions

## What stays in SlopKit UI

The component library (`vk-*`), interactive docs, theme editor, and `vk-editable` (inline text editing primitive) remain in **SlopKit UI** (`slopkit/ui`). Slopkit Roast consumes those components; it does not fork them.

## Roadmap

See [plan.md](../plan.md) for phased milestones.
