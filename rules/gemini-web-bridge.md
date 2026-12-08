---
trigger: model_decision
description: "Guidelines for calling gemini_web_* MCP tools, project tab isolation (.gemini-web-tab), inline_files slicing, attach_files uploads, and avoiding port conflicts."
---

# Chrome Bridge for Gemini Web Usage Guidelines

When interacting with Gemini Web via the `gemini_web_status`, `gemini_web_list_tabs`, `gemini_web_send`, and `gemini_web_read_last` tools:

1. **Isolate conversations per project**:
   - Check `gemini_web_list_tabs` first when no tab is specified.
   - If the active workspace contains a `.gemini-web-tab` file with a `https://gemini.google.com/...` URL, pass `project_dir` (or that `tab_url`) so messages stay routed to that project's dedicated conversation.

2. **Keep prompts concise and cost-effective**:
   - Use `inline_files` with explicit line ranges (`"/abs/path/file.ts:10-120"`) when sharing code snippets; unchanged slices in the same tab are automatically deduplicated.
   - Use `attach_files` for full logs, screenshots, or PDFs (up to 15 MB per file).
   - Never force-read or bypass `.env`, SSH keys, or other blocked credential files.

3. **Keep Chrome extension & Hub in sync**:
   - Ensure the unpacked Chrome MV3 extension (`extension/`) is loaded in `chrome://extensions/` and reloaded (`↻`) after updating the plugin/repository.
   - Do not run both a manual standalone `mcp_config.json` entry and the Antigravity plugin on the same `GEMINI_BRIDGE_PORT` (`18765`) at once, as they maintain separate `DATA_DIR` tokens.

4. **Optional strict Dual-AI review gate**:
   - If the user wants a mandatory `[APPROVED]` gate before edits or commits, direct them to copy `templates/web_architect_workflow.md` into their workspace `.agents/rules/web_architect_workflow.md`.
