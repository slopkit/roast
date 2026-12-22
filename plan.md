# Slopkit Roast — Development Plan

> Agentic page editor for Viber Kit static HTML pages.
> (Historical plan: Viber Kit is now SlopKit UI, public name Clown, https://ui.slopkit.dev.)
> Visual canvas, AI agent panel, component tree, GitLab integration, Cursor bridge.
> Vanilla ESM, no build step, importmap-based (consumes `@viber-kit/components`).

---

## Project Structure

```
slopkit-roast/
├── plan.md                       # This file
├── README.md
│
├── packages/
│   └── review/                   # Page editor application
│       ├── index.html            # Editor shell
│       ├── review-app.js         # Main app bootstrap
│       ├── canvas/               # Visual page builder (drag-drop, selection)
│       ├── panels/               # Property panel, component tree, chat
│       └── export/               # Save as single HTML file
│
├── git-integration/              # GitLab integration
│   └── ...                       # Auth, CRUD files, MRs, pipelines
│
├── cursor-bridge/                # Remote agent session bridge (Cursor)
│   └── ...                       # WebSocket protocol, file context
│
├── .cursor/skills/slopkit-roast/  # Skillsets for AI agents operating the editor
│   └── SKILL.md
│
└── docs/
    ├── index.md
    └── overview.md
```

---

## Architecture Overview

### Dependency on Viber Kit

The editor does **not** duplicate components. It loads Viber Kit via importmap:

```html
<script type="importmap">
{
  "imports": {
    "@viber-kit/": "https://kit.wito.dev/",
    "@slopkit/roast/": "./packages/review/"
  }
}
</script>
<link rel="stylesheet" href="https://kit.wito.dev/viber-kit.css">
```

`vk-editable` and other library components remain in [viber-kit](https://gitlab.techtailors.net/dev-agency/viber-kit); this repo adds the **page-level** editing experience.

### Editor Shell

```
┌─────────────────────────────────────────────────────────────┐
│  Toolbar (save, export, undo, preview)                      │
├──────────────┬──────────────────────────────┬───────────────┤
│  Component   │  Canvas (iframe or in-DOM     │  Agent chat   │
│  tree        │  preview of page under edit)  │  panel        │
├──────────────┴──────────────────────────────┴───────────────┤
│  Property panel (selected element attributes / slots)       │
└─────────────────────────────────────────────────────────────┘
```

---

## Status

> **Not started** — plan migrated from viber-kit (June 2026)

**Current focus**: Phase 1 — Editor canvas

---

## Phases & Milestones

### Phase 1 — Editor Core (est. 2–3 sessions)

Moved from viber-kit Phase 3 pending items:

- [ ] **Editor canvas** — visual page builder with drag-drop, selection, property panel
- [ ] **Agent chat panel** — embedded chat to issue commands to an agent
- [ ] **Component tree viewer** — inspect and navigate the page structure
- [ ] **Export** — save as single self-contained HTML file (importmap + inlined or linked assets)
- [ ] Document the editor (`docs/overview.md`)

### Phase 2 — Agent Skills (est. 1 session)

Moved from viber-kit Phase 4:

- [ ] **Editor skill set** — instructions for AI agents to operate the page editor
  - Editor commands, component insertion, property modification, export
  - `.cursor/skills/slopkit-roast/SKILL.md`
- [ ] Document agent skills

### Phase 3 — Git Integration (est. 1 session)

Moved from viber-kit Phase 5:

- [ ] GitLab API integration module (`git-integration/`)
  - Authenticate via personal access token or OAuth
  - Create/update files in repository
  - Create merge requests
  - Trigger pipelines
- [ ] Wire editor **Save to GitLab** flow
- [ ] Document git integration

### Phase 4 — Cursor Bridge (est. 1 session)

Moved from viber-kit Phase 6:

- [ ] Remote agent session protocol (`cursor-bridge/`)
  - WebSocket-based communication with Cursor IDE
  - Send commands, receive responses
  - Share file system context
- [ ] Connect agent chat panel to Cursor bridge
- [ ] Document cursor bridge

### Phase 5 — Polish (est. 1 session)

- [ ] Comprehensive demo / sample pages
- [ ] Keyboard shortcuts reference
- [ ] Undo/redo stack
- [ ] Lighthouse audit for editor shell performance

---

## Technical Decisions (TBD)

| Decision | Options | Notes |
|---|---|---|
| Canvas rendering | iframe vs in-DOM shadow boundary | iframe isolates page CSS; in-DOM easier for selection APIs |
| State model | JSON page tree vs live DOM | Affects undo/redo and export |
| Agent protocol | Cursor bridge vs direct LLM API | Phase 4 targets Cursor; direct API optional later |
| Git auth | PAT vs OAuth app | Match dev-agency GitLab instance |

---

## Questions for Later Implementation

- Editor canvas: build on top of Viber Kit components in-place, or render in an isolated iframe?
- Export: inline critical CSS from `viber-kit.css` or keep CDN link?
- Should the editor support multi-page projects or single HTML file only?

---

## Related

- [SlopKit UI](https://ui.slopkit.dev) (formerly viber-kit; [github.com/slopkit/clown](https://github.com/slopkit/clown)) — component library and docs
- [SlopKit UI plan](https://gitlab.techtailors.net/slopkit/ui/-/blob/main/plan.md) — component roadmap (Phases 0–3c, Agent Skills for markup generation)
