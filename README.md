# Agentic Code Companion Tool (VS Code)

A lightweight extension that mirrors ACC’s state/versioning tools:

## Commands
- **ACC: Show Flow** — Webview of goals, next steps, TODOs, version/mode
- **ACC: Export State** — Writes `state/project_state.{md,json}` and ensures `docs/`
- **ACC: Import State** — Load `.json` or `.md` into `state/`
- **ACC: Bump Version** — Suggests patch/minor/major or custom; updates `docs/CHANGELOG.md`
- **ACC: Generate Changelog** — Appends a summary entry
- **ACC: Bundle State** — Creates `agentic_state_bundle_vX.Y.Z.zip` + `manifest.json`
- **ACC: Set Mode** — balanced, terse, verbose, review, scalability, security

## Develop
1. `npm install`
2. `npm run compile`
3. `F5` to launch Extension Development Host
