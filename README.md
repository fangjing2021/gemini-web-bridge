# gemini-web-bridge

**English** | [简体中文](./README.zh-CN.md)

**Pair fast IDE models (`Flash`) with your logged-in Gemini Web (`Pro` / `Thinking` / `Neon`) as a dual-AI architect & reviewer — zero API keys, zero extra billing, built for students and indie devs.**

Let any AI coding agent in any workspace (Antigravity, Claude Desktop, Cursor) exchange multi-turn messages directly with your logged-in [Gemini Web](https://gemini.google.com) session in Google Chrome: **completely project-agnostic**, with per-project Chrome tab isolation, line-sliced source sharing with SHA-256 deduplication, native file attachments, lossless DOM-to-Markdown extraction, and local Markdown audit transcripts.

---

## Table of Contents

- [Why We Built This](#why-we-built-this)
- [Key Features](#key-features)
- [System Architecture](#system-architecture)
- [Installation Guide](#installation-guide)
  - [Option 1: Quick Install as an Antigravity Plugin](#option-1-quick-install-as-an-antigravity-plugin)
  - [Option 2: Standard Manual Setup (All MCP Clients)](#option-2-standard-manual-setup-all-mcp-clients)
- [First-Time Verification](#first-time-verification)
- [Usage Guide & Common Scenarios](#usage-guide--common-scenarios)
- [MCP Tools Reference](#mcp-tools-reference)
- [Environment Variables & Model Adaptation](#environment-variables--model-adaptation)
- [Troubleshooting FAQ](#troubleshooting-faq)
- [Directory Structure](#directory-structure)
- [License & Disclaimer](#license--disclaimer)

---

## Why We Built This

Many students and indie developers using Antigravity (or other AI coding IDEs) on free, educational, or quota-limited tiers do **not** have reliable access to flagship reasoning models inside the editor — leaving fast, generous models like **`Flash`** to handle everything on their own. `Flash` excels at fast code search, file edits, and running builds/tests, yet struggles when left alone on complex architecture design, subtle multi-file bugs, or strict pre-commit reviews.

`gemini-web-bridge` solves this with a **Tiered Dual-AI Workflow** — reusing the [Gemini Web](https://gemini.google.com) session you already have open in Chrome (`Pro` / `Thinking` / `Neon`) at **zero API key or extra API cost**:

| Role | Model Tier | Best Responsibilities |
| --- | --- | --- |
| **Execution ("Hands")** | **Antigravity (`Flash` / local IDE agent)** | Read-only repo exploration, file editing, compiling, running unit tests, and applying review fixes quickly. |
| **Architect & Reviewer ("Brain")** | **Gemini Web (`Pro` / `Thinking` / `Neon`)** | Architecture planning, root-cause diagnosis on tricky bugs/logs, and `[APPROVED]` pre-commit code/diff reviews. |

To keep web prompts crisp and economical, `inline_files` sends exact `:start-end` line slices with per-tab SHA-256 deduplication (`[FILE UNCHANGED]` on unchanged repeats) while `attach_files` uploads logs/screenshots natively. In fact, **`gemini-web-bridge` itself has been designed, debugged, and code-reviewed (`[APPROVED]`) using this exact workflow since `v1.0.2`**.

---

## Key Features

- **Two-Tier Local Architecture (Concurrent Multi-Window Safe)**:
  - `src/mcp-server.mjs` runs as a lightweight MCP stdio entrypoint per IDE window and automatically launches or reuses a single shared background daemon `src/hub.mjs` (`127.0.0.1:18765`), preventing port conflicts across multiple windows while keeping Chrome WebSocket connections alive across IDE restarts.
- **Antigravity Plugin Ready (`agy plugin install`)**:
  - Ships with `plugin.json`, `mcp_config.json`, `rules/gemini-web-bridge.md`, `assets/logo.svg`, and `scripts/plugin-mcp.mjs`, which automatically bootstraps runtime dependencies into writable `${PLUGIN_DATA}/runtime` and stores logs/transcripts safely outside the read-only `${PLUGIN_ROOT}` plugin folder.
- **Cold-Start Recovery & Sleeping Tab Handling**:
  - Automatically launches Chrome on macOS (`open -g -a "Google Chrome"`) or opens a target Gemini Web tab when closed, and waits until the composer is ready.
  - Detects Chrome Memory Saver discarded tabs (`tab.discarded`) and performs up to one safe pre-send reload before falling back.
- **Mode, Model & Thinking Level Verification**:
  - Supports global defaults and per-call overrides for **chat mode (`task` / `chat` / `keep`)**, **model (`neon` / `hydrogen` / `carbon` / `auto` / `keep`)**, and **thinking level (`high` / `medium` / `low` / `keep`)**, with graceful handling for existing conversations where mode switching is locked.
- **Token-Efficient Code Slices & File Attachments**:
  - `inline_files`: Accepts `/abs/path/file` or `/abs/path/file:start-end` line slices (including streaming line slicing for files `>2 MB`), with per-tab SHA-256 deduplication committed only after successful delivery (unchanged slices become `[FILE UNCHANGED]`).
  - `attach_files`: Uploads logs, screenshots, PDFs, or source files natively via browser `DataTransfer` (up to `15 MB` per file).
- **Clipboard-Free Markdown Capture & Audit Trail**:
  - Converts the latest Gemini Web reply DOM (excluding collapsed thinking blocks) cleanly into Markdown while preserving code fence languages, tables, and lists.
  - Appends every round trip to local `transcripts/<session>.md` audit files.
- **Local Security Boundaries**:
  - Binds strictly to `127.0.0.1`, enforces a `Host` allowlist, rejects browser `Origin` headers on HTTP IPC (anti-CSRF / DNS rebinding), and authenticates via a `0600`-permissioned `logs/hub.token` (`x-hub-token`).
  - Validates `chrome-extension://` Origin on `/ws` (with optional single-extension pinning via `GEMINI_ALLOWED_EXTENSION_ID`).
  - Resolves symlinks with `fs.realpath` before blocking sensitive files (`.env`, `*.pem`, `*.key`, `*.p12`/`*.pfx`, `id_rsa*`, `.ssh/`, `.aws/`, `.kube/`, `.gnupg/`, `.npmrc`, `.netrc`).

---

## System Architecture

```mermaid
flowchart LR
    subgraph IDE["Antigravity / MCP Clients (Multi-Window)"]
        A1["Workspace A"] <-->|"MCP stdio"| M1["mcp-server.mjs"]
        A2["Workspace B"] <-->|"MCP stdio"| M2["mcp-server.mjs"]
    end

    subgraph Hub["Shared Local Hub (127.0.0.1:18765)"]
        H["hub.mjs<br/>• Host / Origin / Token Auth<br/>• Per-tabId Serial Queue<br/>• File Slicing & SHA-256 Cache<br/>• Markdown Audit Transcripts"]
    end

    subgraph Chrome["Google Chrome (Reuses Logged-In Session)"]
        BG["Chrome MV3 Extension<br/>background.js<br/>• Persistent WS + Alarm Keepalive<br/>• Auto Tab Open / Discard Recovery"] <-->|"Chrome Messaging"| CS["content.js + markdown.js<br/>• Mode / Model / Thinking Check<br/>• 3-Stage Input & DataTransfer<br/>• Scoped Busy & DOM -> Markdown"]
        CS <--> W["Gemini Web<br/>(Isolated Tab per Project)"]
    end

    M1 <-->|"HTTP JSON"| H
    M2 <-->|"HTTP JSON"| H
    H <-->|"ws://127.0.0.1:18765/ws<br/>Origin Check"| BG
```

---

## Installation Guide

### Prerequisites

- **Node.js `>= 20.0.0`** (`node -v` to check)
- **Google Chrome** signed in to [https://gemini.google.com](https://gemini.google.com)

> Desktop IDEs often do **not** inherit `nvm` or Homebrew shell `PATH` variables. Record your full `node` path via `which node` (macOS/Linux) or `where.exe node` (Windows) for manual configurations.

---

### Option 1: Quick Install as an Antigravity Plugin

If you use **Antigravity (`agy` CLI)**, you can install the MCP server and bundled guidance rule directly from GitHub:

1. **Install the plugin**:

   ```bash
   agy plugin install https://github.com/fangjing2021/gemini-web-bridge
   ```

   On first MCP startup, `scripts/plugin-mcp.mjs` automatically copies runtime files into Antigravity's writable `${PLUGIN_DATA}/runtime` folder and installs production dependencies (`npm ci --omit=dev`). Logs and transcripts persist in `${PLUGIN_DATA}`.

2. **Load the Chrome extension manually** *(required — Antigravity plugins cannot auto-install Chrome extensions)*:
   - Open `chrome://extensions/` in Chrome.
   - Enable **Developer mode** (top-right toggle).
   - Click **Load unpacked** (top-left) and select the installed plugin's `extension/` directory:
     - **macOS / Linux**: `~/.gemini/config/plugins/chrome-gemini/extension/` *(press `Cmd+Shift+.` in macOS Finder dialog to reveal `.gemini`)*
     - **Windows**: `%USERPROFILE%\.gemini\config\plugins\chrome-gemini\extension\`
   - Pin **Gemini Web Bridge** to the Chrome toolbar so you can check the connection indicator anytime.

   > **Important notes for Plugin users**:
   > - Whenever you run `agy plugin update chrome-gemini`, open `chrome://extensions/` and click **Reload (`↻`)** on **Gemini Web Bridge**.
   > - Do **not** enable both the Antigravity plugin (`chrome-gemini`) and a separate manual standalone entry in `mcp_config.json` on the same port (`18765`) simultaneously, because they use different `DATA_DIR` tokens. If `mcp-server.mjs` reports a `dataDir` conflict on port `18765`, disable one of them or change `GEMINI_BRIDGE_PORT`.
   > - Ensure `node` and `npm` are reachable from Antigravity's environment (the plugin bootstrapper automatically resolves `npm` next to the `node` binary).

Proceed to [First-Time Verification](#first-time-verification).

---

### Option 2: Standard Manual Setup (All MCP Clients)

Recommended for **Claude Desktop**, **Cursor**, standalone **Antigravity** (`mcp_config.json`), or local development.

#### Step 1: Clone & Install Dependencies

```bash
mkdir -p ~/tools
cd ~/tools
git clone https://github.com/fangjing2021/gemini-web-bridge.git
cd gemini-web-bridge
npm install
```

Verify syntax checks and unit tests:

```bash
npm run check && npm test
```

> Expected output includes `CHECK_OK` and `ALL_UNIT_TESTS_PASSED`.

#### Step 2: Install the Chrome Extension (Manifest V3)

1. Open `chrome://extensions/` in Google Chrome.
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select `~/tools/gemini-web-bridge/extension/` (your cloned repository's `extension/` directory).
4. Pin **Gemini Web Bridge** to the Chrome toolbar for quick status checks.
5. *(Optional security hardening)* Copy the Extension ID from `chrome://extensions/` and pass it as `GEMINI_ALLOWED_EXTENSION_ID` in your MCP `env` so only your own extension can connect to `/ws`.

#### Step 3: Configure Your MCP Client

Merge `"gemini-web"` into your client's `mcpServers` config (see [mcp_config.example.json](./mcp_config.example.json)). Always use the **absolute paths** to your `node` executable and `src/mcp-server.mjs`:

- **Antigravity** (`~/.gemini/config/mcp_config.json`):

```json
{
  "mcpServers": {
    "gemini-web": {
      "command": "/ABSOLUTE/PATH/TO/node",
      "args": [
        "/ABSOLUTE/PATH/TO/gemini-web-bridge/src/mcp-server.mjs"
      ],
      "env": {
        "GEMINI_BRIDGE_PORT": "18765",
        "GEMINI_DEFAULT_CHAT_MODE": "keep",
        "GEMINI_DEFAULT_MODEL": "keep",
        "GEMINI_DEFAULT_THINKING_LEVEL": "keep"
      },
      "timeoutSeconds": 450
    }
  }
}
```

> **Quick-add via `agy` CLI** (once `node` is in your shell `PATH`):
> ```bash
> agy mcp add gemini-web -e GEMINI_DEFAULT_CHAT_MODE=keep -e GEMINI_DEFAULT_MODEL=keep -e GEMINI_DEFAULT_THINKING_LEVEL=keep -- /ABSOLUTE/PATH/TO/node /ABSOLUTE/PATH/TO/gemini-web-bridge/src/mcp-server.mjs
> ```
> Setting mode/model/thinking to `"keep"` uses whichever selection you currently have active in Chrome and works out of the box across all Google account regions. To enforce specific modes/models (`task` / `neon` / `high`), see [Environment Variables & Model Adaptation](#environment-variables--model-adaptation).

- **Claude Desktop / Cursor / Other Clients**: Add the same `command`, `args`, and `env` block under `mcpServers` (omit `timeoutSeconds` if your client does not recognize that field).

Reload/Refresh MCP servers in your IDE (`mcp-server.mjs` will automatically spawn `hub.mjs` in the background).

---

## First-Time Verification

1. Open [https://gemini.google.com/app](https://gemini.google.com/app) in Google Chrome.
2. Click the **Gemini Web Bridge** extension icon in Chrome's toolbar:
   - Confirm the status shows **Connected to Hub** (green indicator; if disconnected, verify your MCP client loaded the server or click **Reconnect**).
   - Confirm your Gemini tab appears in the tab list; you can click **Test Read Active Tab** to verify DOM access.
3. Ask your AI agent in Antigravity / Cursor / Claude Desktop:
   > "Call `gemini_web_status` to check connectivity, then call `gemini_web_send` to say hello to Gemini Web."
4. Once you receive a reply from Gemini Web and see a generated Markdown log under `transcripts/` (or `${PLUGIN_DATA}/transcripts/`), setup is complete.

---

## Usage Guide & Common Scenarios

### Scenario 1: Sending Code Slices or Large Logs

Instruct your AI agent to call `gemini_web_send` with files attached appropriately:

- **Source snippets & line slices (`inline_files`)**: Pass paths like `["/abs/path/src/hub.mjs:100-180"]`. Re-sending an unchanged slice to the same tab automatically shrinks to `[FILE UNCHANGED]`, saving prompt tokens.
- **Full logs, crash dumps, screenshots, or PDFs (`attach_files`)**: Pass paths like `["/abs/path/crash.ips"]`. The extension uploads each file natively via Chrome `DataTransfer` (up to `15 MB` per file).

### Scenario 2: Multi-Project Tab Isolation (`.gemini-web-tab`)

Keep separate workspaces in separate Gemini Web threads:

1. Open a dedicated Gemini conversation (or Gem) for Project A in Chrome and copy its URL from the address bar (e.g., `https://gemini.google.com/app/abc123def456`).
2. Create `.gemini-web-tab` in Project A's root directory containing that single URL:
   ```text
   https://gemini.google.com/app/abc123def456
   ```
   *(Tip: add `.gemini-web-tab` to `.git/info/exclude` so it remains local to your machine.)*
3. Whenever `gemini_web_send` or `gemini_web_read_last` is called with `project_dir` (or explicit `tab_url`), the bridge routes to that dedicated conversation—and automatically reopens the URL in a new tab if you closed it earlier.

### Scenario 3: Strict Dual-AI Review Workflow ("Local Execute + Gemini Web Architect")

This repository ships an opt-in rule template at [`templates/web_architect_workflow.md`](./templates/web_architect_workflow.md):

- Copy it to your target workspace's `.agents/rules/web_architect_workflow.md` (and exclude via `.git/info/exclude`).
- Behavior when enabled:
  1. Before architectural changes or complex fixes, the local agent must perform read-only analysis, draft a plan, and obtain `[APPROVED]` from Gemini Web before editing code.
  2. Before committing or after a failed local fix attempt, error logs and relevant line slices are sent to Gemini Web for root-cause analysis.
  3. Automated round trips cap at 3 iterations before escalating unresolved disagreements to you.

### Scenario 4: Importing Conclusions from an Existing Web Chat

After discussing a plan directly with Gemini in Chrome, tell your local agent:

> "Call `gemini_web_read_last` to read the latest response from the active Gemini Web tab and implement that plan."

---

## MCP Tools Reference

| Tool | Key Parameters | Description |
| --- | --- | --- |
| `gemini_web_status` | *(none)* | Checks local Hub and Chrome extension connectivity, current UI defaults, and open Gemini tabs. |
| `gemini_web_list_tabs` | *(none)* | Lists all open `https://gemini.google.com/*` Chrome tabs (`tabId`, `title`, `url`, `active`, `windowId`). |
| `gemini_web_send` | `message` *(required)*, `inline_files`, `attach_files`, `tab_id`, `tab_url`, `project_dir`, `new_chat`, `chat_mode`, `model`, `thinking_level`, `strict_config`, `auto_open`, `session_name`, `timeout_sec` | Sends prompts and files to the target Gemini Web tab, manages cold-start/wake-up/UI verification, waits for generation, returns Markdown, and appends an audit transcript. |
| `gemini_web_read_last` | `tab_id`, `tab_url`, `project_dir`, `auto_open` | Reads the latest completed Markdown response from the target Gemini tab without sending a new prompt. |

---

## Environment Variables & Model Adaptation

| Variable | Default | Description |
| --- | --- | --- |
| `GEMINI_BRIDGE_PORT` | `18765` | Local Hub HTTP & WebSocket port (`127.0.0.1` only) |
| `GEMINI_BRIDGE_DATA_DIR` | `PLUGIN_DATA` or repo root | Writable directory for `logs/` and `transcripts/` (plus `runtime/` in plugin mode) |
| `GEMINI_ALLOWED_EXTENSION_ID` | `""` | Optional: pin `/ws` to a single Chrome Extension ID |
| `GEMINI_AUTO_LAUNCH_CHROME` | `"1"` | Auto-launch Chrome on macOS (`open -a`) if disconnected |
| `GEMINI_CHROME_APP` | `"Google Chrome"` | macOS browser app name passed to `open -a` |
| `GEMINI_CHROME_LAUNCH_BG` | `"1"` | `"1"` launches Chrome in background (`open -g -a`) |
| `GEMINI_CHROME_CONNECT_WAIT_MS` | `"20000"` | Wait timeout (ms) for extension WebSocket after launching Chrome |
| `GEMINI_AUTO_OPEN_TAB` | `"1"` | Automatically open a Gemini Web tab when none is open |
| `GEMINI_DEFAULT_TAB_URL` | `"https://gemini.google.com/app"` | Default URL when opening a new Gemini tab without `tab_url` |
| `GEMINI_TAB_READY_TIMEOUT_MS` | `"25000"` | Wait timeout (ms) for composer input readiness on new/reloaded tabs |
| `GEMINI_DEFAULT_CHAT_MODE` | `"task"` | Default chat mode: `task` \| `chat` \| `keep` |
| `GEMINI_DEFAULT_MODEL` | `"neon"` | Default model: `neon` \| `hydrogen` \| `carbon` \| `auto` \| `keep` |
| `GEMINI_DEFAULT_THINKING_LEVEL` | `"high"` | Default thinking level: `high` \| `medium` \| `low` \| `keep` |
| `GEMINI_STRICT_UI_CONFIG` | `"1"` | `"1"` aborts send if mode/model verification fails |
| `GEMINI_DEFAULT_TIMEOUT_MS` | `"360000"` | Default generation wait timeout (ms) |

> **Regional Model Labels & Cross-Platform Notes**:
> - Model names vary by account/region in Gemini Web (for example `2.5 Pro` / `2.5 Flash` vs `4 Neon`). Customize `modelKeywords` inside [`extension/selectors.json`](./extension/selectors.json), or set `GEMINI_DEFAULT_MODEL`, `GEMINI_DEFAULT_CHAT_MODE`, and `GEMINI_DEFAULT_THINKING_LEVEL` to `"keep"`.
> - **Windows / Linux**: Automatic Chrome process launch (`GEMINI_AUTO_LAUNCH_CHROME`) currently targets macOS `open -a`. Keep Chrome open manually (recommended: `GEMINI_AUTO_LAUNCH_CHROME="0"`); tab creation, sleeping-tab reload recovery, and bidirectional messaging work cross-platform.

---

## Troubleshooting FAQ

1. **`Chrome extension is not connected to Hub`**
   - Confirm Chrome is running and **Gemini Web Bridge** is enabled in `chrome://extensions/`.
   - Click the toolbar icon and press **Reconnect**.
   - If you pulled/updated `extension/` files or ran `agy plugin update`, click **Reload (`↻`)** in `chrome://extensions/`.
2. **`Port 18765 is already in use by another gemini-web-bridge Hub (... dataDir=...)`**
   - Two installations with separate data directories (for example, both the Antigravity plugin and a manual `mcp_config.json` entry) are pointing at port `18765`. Disable one configuration or assign a distinct `GEMINI_BRIDGE_PORT`.
3. **`Strict UI config failed` (target model or mode button not found)**
   - Set `GEMINI_DEFAULT_MODEL`, `GEMINI_DEFAULT_CHAT_MODE`, and `GEMINI_DEFAULT_THINKING_LEVEL` to `"keep"`, or update `modelKeywords` in [`extension/selectors.json`](./extension/selectors.json) to match the labels shown in your Chrome UI.
   - Note: Gemini Web typically hides the `chat` / `task` mode selector inside existing multi-turn conversations (visible only on fresh `/app` chats). The bridge detects locked chats automatically, or pass `new_chat: true` to start fresh.
4. **`Google login required in Chrome for Gemini Web`**
   - Your Google session expired in Chrome. Open `https://gemini.google.com`, sign in again, and retry.
5. **Where are runtime logs and conversation transcripts stored?**
   - Standalone clone: `logs/hub.log`, `logs/mcp.log`, and `transcripts/<session>.md` under your repo directory.
   - Antigravity Plugin: inside Antigravity's `${PLUGIN_DATA}` directory (`logs/` and `transcripts/`), or your custom `GEMINI_BRIDGE_DATA_DIR`.
6. **How do updates take effect?**
   - Standalone: `git pull && npm install && npm run check && npm test`, click **Reload (`↻`)** in Chrome if `extension/` changed, and click **Refresh** in your MCP client (`mcp-server.mjs` automatically upgrades an older running `hub.mjs`).
   - Plugin: `agy plugin update chrome-gemini`, click **Reload (`↻`)** in Chrome `chrome://extensions/`, and refresh MCP if needed (`scripts/plugin-mcp.mjs` re-syncs `${PLUGIN_DATA}/runtime/` cleanly on version change).

---

## Directory Structure

```text
gemini-web-bridge/
├── .github/workflows/ci.yml           # GitHub Actions CI
├── assets/
│   └── logo.svg                       # 128x128 plugin icon
├── extension/                         # Chrome Manifest V3 extension
│   ├── manifest.json
│   ├── selectors.json                 # DOM selectors & UI keyword mappings
│   ├── background.js                  # Service Worker keepalive, tab routing & reload recovery
│   ├── content.js                     # Mode/model switcher, 3-stage input, completion detector
│   ├── markdown.js                    # DOM -> Markdown converter
│   └── popup.html / popup.js          # Extension status popup
├── rules/
│   └── gemini-web-bridge.md           # Model-decision Antigravity plugin rule
├── scripts/
│   └── plugin-mcp.mjs                 # Zero-dep plugin dependency & DATA_DIR bootstrapper
├── src/
│   ├── config.mjs                     # Env vars, DATA_DIR resolution & constants
│   ├── files.mjs                      # Line slicing, SHA-256 cache, sensitive-file blocklist
│   ├── transcript.mjs                 # Local Markdown audit logger
│   ├── hub.mjs                        # Shared local HTTP + WebSocket Hub daemon
│   └── mcp-server.mjs                 # MCP stdio entrypoint
├── templates/
│   └── web_architect_workflow.md      # Optional strict Dual-AI review rule template
├── test/
│   └── run-tests.mjs                  # Unit tests
├── mcp_config.json                    # Antigravity plugin MCP server definition
├── mcp_config.example.json            # Manual standalone MCP config example
├── plugin.json                        # Antigravity plugin manifest
├── README.md                          # English documentation
├── README.zh-CN.md                    # Simplified Chinese documentation
├── CHANGELOG.md                       # Release notes
├── LICENSE                            # MIT License
└── package.json
```

---

## License & Disclaimer

- License: [MIT](./LICENSE)
- Disclaimer: This project is an independent open-source local automation bridge and is not an official Google product or affiliated with Google. If Gemini Web updates its frontend DOM structure, selectors can be adjusted in [`extension/selectors.json`](./extension/selectors.json).
