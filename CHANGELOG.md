# Changelog

All notable changes to `gemini-web-bridge` are documented in this file.

## [1.0.9] - 2026-12-16

### Added
- **Origin Story & Tiered Dual-AI Positioning (`README.md`, `README.zh-CN.md`, `plugin.json`)**: Added a dedicated **Why We Built This / 设计初衷** section detailing how students and indie developers on quota-limited IDE tiers can pair fast IDE execution models (`Flash`) with their logged-in Gemini Web session (`Pro` / `Thinking` / `Neon`) for architecture planning, tricky debugging, and `[APPROVED]` code reviews without extra API keys or billing.
- **Metadata Refinement**: Updated `plugin.json` and `package.json` descriptions and added `dual-ai`, `student`, `flash`, and `antigravity` discovery keywords.

## [1.0.8] - 2026-12-08

### Added
- **Bilingual GitHub Documentation**: Restructured `README.md` into full English documentation paired with `README.zh-CN.md` (Simplified Chinese) and top language switchers.
- **Antigravity Plugin Packaging (`agy plugin install`)**: Added `plugin.json` (`chrome-gemini`), `mcp_config.json`, `assets/logo.svg`, and `rules/gemini-web-bridge.md` (`model_decision`), passing `agy plugin validate --strict` cleanly.
- **Writable `DATA_DIR` & Runtime Dependency Bootstrap**:
  - Added `resolveDataDir()` (`GEMINI_BRIDGE_DATA_DIR` / `PLUGIN_DATA` fallback to repo root) in `src/config.mjs` so logs and transcripts persist safely outside read-only `${PLUGIN_ROOT}`.
  - Added zero-dependency `scripts/plugin-mcp.mjs` with sibling `npm` discovery, lockfile-aware `${PLUGIN_DATA}/runtime/` dependency bootstrap, `stderr`-only child output, atomic `src/` cleanup, post-install `.bridge-version` marker, and double-checked `fs.mkdir` install locking.
  - Added `dataDir` reporting on `/health` (`src/hub.mjs`) and mismatch conflict diagnostics in `src/mcp-server.mjs`.
  - Expanded `test/run-tests.mjs` and `npm run check` coverage for the new plugin manifests and bootstrap logic.

## [1.0.7] - 2026-12-07

### Added
- Expanded `README.md` with a comprehensive end-to-end user guide: Table of Contents, step-by-step Node.js/Chrome/MCP setup (Antigravity, Claude Desktop, Cursor), verification walkthrough, multi-project `.gemini-web-tab` & dual-AI workflow examples, and troubleshooting FAQ.

## [1.0.6] - 2026-12-07

### Added
- Added `engines` (`node >= 20.0.0`), `author`, `repository`, `homepage`, and `bugs` metadata to `package.json`.
- Updated `README.md` with `extension/selectors.json` `modelKeywords` customization guidance, Windows/Linux cross-platform notes, and open-source disclaimer.

## [1.0.5] - 2026-12-07

### Added
- Public repository release preparation: `README.md`, `CHANGELOG.md`, MIT `LICENSE`, `mcp_config.example.json`, and GitHub Actions CI workflow (`.github/workflows/ci.yml`).
- Added `npm run check` script in `package.json` for JS/MJS syntax and JSON validation.

## [1.0.4] - 2026-12-07

### Fixed
- **Sleeping / Discarded Tab Recovery (`extension/background.js`)**: Added `prepareTabForInteraction` to detect `tab.discarded` / incomplete state and perform up to one safe pre-send `chrome.tabs.reload` recovery (strictly disabled during `read_last`/`inspect_ui` to avoid interrupting active generation, and disabled after clicking Send).
- **Quill / Angular Input Activation (`extension/content.js`)**: Upgraded `setInputText` to a 3-stage pipeline (`ClipboardEvent("paste")` -> `execCommand` / `DocumentFragment` -> `.ql-blank` micro-edit wake-up) to prevent `Send button not found or remained disabled`, and enriched failure diagnostics with `inputLen`, `hasQlBlank`, `dialogs`, and `composerButtons`.
- **Scoped Busy Detection (`extension/content.js`)**: Replaced full-`<main>` busy scanning with `inspectBusyState` scoped to `latest.container`, separating strong busy (`stopButton`) from weak busy (`busyIndicators`) to eliminate 360s false-busy hangs.
- **Wait Ready Timing & Existing-Chat Compatibility (`extension/content.js`)**: Fixed `handleWaitReady` `inputSeenAt` 3-second wait window; gracefully handle locked `chat_mode` in existing conversations and optional thinking-level submenus with `uiWarnings` reporting.
- **Hub Version Upgrade Guard (`src/mcp-server.mjs`)**: Added semver comparison so an older MCP client process never shuts down a newer Hub instance.

## [1.0.3] - 2026-11-30

### Added
- **Cold-Start Auto-Recovery (`src/hub.mjs`, `extension/background.js`)**: Event-driven WebSocket waiter, single-flight macOS `open -g -a "Google Chrome"` auto-launch (when Chrome is closed or has 0 windows), and automatic `chrome.tabs.create` / `chrome.windows.create` when target Gemini tabs are closed.
- **Mode, Model & Thinking Level Enforcement (`extension/content.js`, `extension/selectors.json`)**: Added configurable defaults and per-call overrides for `chat_mode` (`task` / `chat` / `keep`), `model` (`neon` / `hydrogen` / `carbon` / `auto` / `keep`), and `thinking_level` (`high` / `medium` / `low` / `keep`) with strict verification.
- **Project Routing Helper (`src/mcp-server.mjs`)**: Added `project_dir` support to automatically resolve `.gemini-web-tab` URLs, plus `/inspect-ui` diagnostics and `/health` version reporting.

## [1.0.2] - 2026-11-29

### Fixed
- Eliminated Quill renderer freeze on large multi-line prompts by switching `>500` char / multi-line injection to `DocumentFragment` batch replacement (`extension/content.js`).
- Added explicit `setTimeout` recheck scheduling in `waitForResponseComplete` so Chrome background-tab `setInterval` throttling cannot hang completion detection.
- Added `accept` attribute compatibility checks and attachment preview verification before falling back to drag-and-drop (`extension/selectors.json`, `extension/content.js`).
- Fixed unhandled Promise rejection crash in `enqueueForTab`, added `hubReady` gating for `/health`, and supported streaming `readline` slicing for `>2MB` files (`src/hub.mjs`, `src/files.mjs`).

## [1.0.1] - 2026-11-29

### Security & Stability
- Added `Host` allowlist (`127.0.0.1` / `localhost`), `Origin` rejection (anti-CSRF / DNS rebinding), `0600`-permissioned `logs/hub.token` (`x-hub-token`) auth, and optional `GEMINI_ALLOWED_EXTENSION_ID` locking on `/ws` (`src/hub.mjs`).
- Added `fs.realpath` symlink resolution, expanded sensitive credential path blocking (`.ssh`, `.aws`, `.kube`, `.gnupg`, `.npmrc`, `.netrc`, `*.p12`/`*.pfx`), 2MB inline size limit, and deferred file-hash cache commit after successful delivery (`src/files.mjs`).
- Added MV3 `0.5` min `chrome.alarms` keepalive + `chrome.runtime.getPlatformInfo()` in-flight keepalive and per-`tab.id` serialization (`extension/background.js`).

## [1.0.0] - 2026-11-28

### Added
- Initial release of `gemini-web-bridge`: two-tier Node.js Hub + MCP stdio server + Chrome Manifest V3 extension.
- Implemented `gemini_web_status`, `gemini_web_list_tabs`, `gemini_web_send`, and `gemini_web_read_last` tools.
- Implemented line-sliced `inline_files` with per-tab SHA-256 deduplication, `DataTransfer` `attach_files` upload, clipboard-free DOM-to-Markdown conversion (`extension/markdown.js`), and local Markdown audit transcripts.
