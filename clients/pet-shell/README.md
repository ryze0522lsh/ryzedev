# Dev Coach Optional Desktop Pet Shell (`clients/pet-shell/`)

An isolated, zero-dependency presentation client for the Dev Coach Shared Hub (`127.0.0.1:4174`).

## Architecture & Isolation

- **Pure HTTP REST + SSE Consumer**: Connects only to the local Hub (`http://127.0.0.1:4174` by default) via:
  - `GET /api/hub/summary`
  - `GET /api/pet/state`
  - `GET /api/hub/events` (SSE stream)
  - `POST /api/hub/projects/:projectId/focus`
  - `POST /api/hub/projects/:projectId/steward/action`
- **Zero Impact on Core (`kit/`, `qa-kit/`, `scripts/`)**:
  - Contains no `node_modules/` and adds no dependencies to the root `package.json`.
  - When the Pet Shell is not running, Dev Coach degrades seamlessly to the Browser Pet Mini-Widget (`http://127.0.0.1:4174/pet-widget`), Shared Board (`http://127.0.0.1:4174/`), and `.dev-coach/steward-inbox.json`.
  - When the Hub is offline, `bridge.mjs` and `index.html` degrade gracefully to `{ connected: false, petState: "sleeping" }`.

## Files

- `bridge.mjs`: Pure Node.js `>=18` (`node:*` built-ins only) `PetShellBridge` class and CLI.
- `index.html`: Zero-dependency compact frosted-glass overlay UI (5 pet mood SVGs, collapsible mini orb toggle, open-board button, project switcher, capacity HUD, <=3 steward action buttons, SSE live updates, GTK `dcShell` drag/resize/open-board bridge, and optional `window.__TAURI__` invoke hook falling back to `fetch`).
- `launcher.mjs`: Cross-platform zero-compile desktop pet launcher (`start|stop|restart|status|open`, auto-starts Hub daemon, selects Linux GTK3+WebKit2, Windows Edge/Chrome `--app` + Win32 topmost helper, or browser fallback).
- `linux-gtk-pet.py`: Zero-dependency native Linux GTK3 + WebKit2 frameless transparent always-on-top window host for `GET /pet-shell`.
- `src-tauri/tauri.conf.json`: Tauri v2 desktop wrapper manifest (`transparent`, `alwaysOnTop`, `decorations: false`, `skipTaskbar: false`, `frontendDist: "../"`, `identifier: "dev.coach.petshell"`).

## Offline Local Verification

1. Start the Hub in one terminal (optionally isolated with `DEV_COACH_HUB_DIR`):
   ```bash
   node kit/tools/hub.mjs --port 4174 --project /path/to/your/project
   ```
2. Query or stream state with `bridge.mjs`:
   ```bash
   node clients/pet-shell/bridge.mjs --hub-url http://127.0.0.1:4174 --json
   node clients/pet-shell/bridge.mjs --hub-url http://127.0.0.1:4174 --watch
   ```
3. Switch focus or dispatch a steward choice from CLI:
   ```bash
   node clients/pet-shell/bridge.mjs focus --hub-url http://127.0.0.1:4174 --project <projectId> --json
   node clients/pet-shell/bridge.mjs action --hub-url http://127.0.0.1:4174 --project <projectId> --guidance-id <gid> --choice A --json
   ```

## Optional Desktop Packaging (External Tauri v2)

If you want to package `clients/pet-shell/index.html` as a native desktop window outside this repository's core toolchain:

1. Install Rust & Tauri CLI v2 globally (or in an external build directory outside this repo).
2. Point Tauri at `clients/pet-shell/src-tauri/tauri.conf.json` (or copy `clients/pet-shell/` into your Tauri workspace).
3. Run `tauri dev` or `tauri build` while `kit/tools/hub.mjs` serves `127.0.0.1:4174`.
