# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html); package versions live in each `package.json` (see [releasing](docs/releasing.md)).

## [Unreleased]

### Changed

- The Rust direct-agent service (`rust/direct-api`) moved to reqwest 0.13 with rustls on ring and checks HTTPS certificates against the system trust store instead of bundled Mozilla roots; it needs a CA bundle at start (the container image has one).

### Fixed

- Fixed `/admin/` failing to boot with "The specifier `@slopkit/vk-all.js` was a bare specifier, but was not remapped to anything"; the page now loads the SlopKit UI kit from an absolute URL built from the UI kit base.

### Security

- Production no longer serves a working review token at `/sample/config.json`, so the hosted sample page cannot submit comments.
- Public signup is closed on roast.slopkit.dev. New accounts join through an invitation.
- An admin sees and changes only the projects they own; the seeded sample project belongs to no admin.

[Unreleased]: https://gitlab.techtailors.net/slopkit/roast/-/commits/main
