# Viber Review

Agentic page editor for [Viber Kit](https://gitlab.techtailors.net/dev-agency/viber-kit) — visual canvas, AI chat panel, component tree, and export to static HTML.

Consumes `@viber-kit/components` via importmap. No build step for the editor shell; ESM modules throughout.

## Related repositories

| Repository | Role |
|---|---|
| [viber-kit](https://gitlab.techtailors.net/dev-agency/viber-kit) | Web component library (`vk-*`) |
| **viber-review** (this repo) | Page editor, GitLab integration, Cursor bridge |

## Project structure

```
viber-review/
├── plan.md              Development roadmap
├── packages/review/     Page editor app (canvas, panels, export)
├── git-integration/     GitLab API module (files, MRs, pipelines)
├── cursor-bridge/       Remote agent session bridge (Cursor IDE)
└── docs/                Documentation
```

## Status

Early planning — see [plan.md](plan.md) for phases and milestones.

## License

MIT
