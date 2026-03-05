# Changelog

## Unreleased

### Features

- **Standalone CLI mode** — Run Pixel Agents in a browser without VS Code via `pixel-agents [--port]`. Auto-detects running Claude Code sessions.
- **Multi-user mode** — Share a Pixel Agents office across teams with two new executables:
  - `pixel-agents-server [--port] [--token]` — serves the webview and relays agent events from multiple client machines to all browser viewers
  - `pixel-agents-client --server <url> --user <name> [--token]` — lightweight headless process that scans local Claude Code sessions and publishes events upstream
  - Token-based authentication, auto-reconnect with exponential backoff, staleness detection, and server-side agent registry for late-joining browsers

## v1.0.2

### Bug Fixes

- **macOS path sanitization and file watching reliability** ([#45](https://github.com/pablodelucca/pixel-agents/pull/45)) — Comprehensive path sanitization for workspace paths with underscores, Unicode/CJK chars, dots, spaces, and special characters. Added `fs.watchFile()` as reliable secondary watcher on macOS. Fixes [#32](https://github.com/pablodelucca/pixel-agents/issues/32), [#39](https://github.com/pablodelucca/pixel-agents/issues/39), [#40](https://github.com/pablodelucca/pixel-agents/issues/40).

### Features

- **Workspace folder picker for multi-root workspaces** ([#12](https://github.com/pablodelucca/pixel-agents/pull/12)) — Clicking "+ Agent" in a multi-root workspace now shows a picker to choose which folder to open Claude Code in.

### Maintenance

- **Lower VS Code engine requirement to ^1.107.0** ([#13](https://github.com/pablodelucca/pixel-agents/pull/13)) — Broadens compatibility with older VS Code versions and forks (Cursor, etc.) without code changes.

### Contributors

Thank you to the contributors who made this release possible:

- [@johnnnzhub](https://github.com/johnnnzhub) — macOS path sanitization and file watching fixes
- [@pghoya2956](https://github.com/pghoya2956) — multi-root workspace folder picker, VS Code engine compatibility

## v1.0.1

Initial public release.
