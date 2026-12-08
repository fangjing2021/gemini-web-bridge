import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  AUTO_OPEN_TAB,
  BRIDGE_VERSION,
  CHROME_CONNECT_WAIT_MS,
  DATA_DIR,
  DEFAULT_TAB_URL,
  DEFAULT_TIMEOUT_MS,
  HUB_BASE_URL,
  HUB_STARTUP_WAIT_MS,
  HUB_TOKEN_FILE,
  LOGS_DIR,
  MCP_LOG_FILE,
  PORT,
  TAB_READY_TIMEOUT_MS,
  UI_DEFAULTS,
} from "./config.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HUB_PATH = path.join(__dirname, "hub.mjs");

fs.mkdirSync(LOGS_DIR, { recursive: true });

let startingPromise = null;

function logError(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFile(MCP_LOG_FILE, line, () => {});
  console.error(msg);
}

async function readHubToken() {
  try {
    return (await fsp.readFile(HUB_TOKEN_FILE, "utf8")).trim();
  } catch {
    return "";
  }
}

async function fetchJson(urlPath, options = {}, timeoutMs = 15_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const token = await readHubToken();
    const res = await fetch(`${HUB_BASE_URL}${urlPath}`, {
      ...options,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { "x-hub-token": token } : {}),
        ...(options.headers || {}),
      },
    });
    const rawText = await res.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error(`Hub HTTP ${res.status}: ${rawText.slice(0, 200) || "(empty response)"}`);
    }
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Hub HTTP ${res.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function spawnNewHub() {
  const child = spawn(process.execPath, [HUB_PATH], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  const deadline = Date.now() + HUB_STARTUP_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      return await fetchJson("/health", { method: "GET" }, 1_500);
    } catch {
      // keep polling
    }
  }
  throw new Error(`Failed to start local Hub at ${HUB_BASE_URL} within ${HUB_STARTUP_WAIT_MS} ms`);
}

function compareVersions(a, b) {
  const pa = String(a || "0.0.0").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) {
      return (pa[i] || 0) - (pb[i] || 0);
    }
  }
  return 0;
}

async function ensureHubRunning() {
  let health = null;
  try {
    health = await fetchJson("/health", { method: "GET" }, 2_000);
  } catch {
    // Hub not running yet -> start below
  }

  if (health) {
    if (!health.version || compareVersions(health.version, BRIDGE_VERSION) >= 0) {
      if (health.dataDir && path.resolve(health.dataDir) !== path.resolve(DATA_DIR)) {
        throw new Error(
          `Port ${PORT} is already in use by another gemini-web-bridge Hub (pid=${health.pid ?? "unknown"}, dataDir="${health.dataDir}", expected dataDir="${DATA_DIR}"). Stop the other Hub instance or set a different GEMINI_BRIDGE_PORT.`
        );
      }
      if (health.version && compareVersions(health.version, BRIDGE_VERSION) > 0) {
        logError(`Hub is running newer version ${health.version} (MCP is ${BRIDGE_VERSION}); keeping newer Hub.`);
      }
      return health;
    }
    // Upgrade stale Hub process only if running Hub is older than this MCP server
    logError(`Detected stale Hub version ${health.version}, upgrading to ${BRIDGE_VERSION}`);
    try {
      await fetchJson("/shutdown", { method: "POST", body: "{}" }, 2_000);
      await new Promise((r) => setTimeout(r, 350));
    } catch {
      if (health.pid) {
        try {
          process.kill(health.pid, "SIGTERM");
          await new Promise((r) => setTimeout(r, 350));
        } catch {}
      }
    }
  }

  if (!startingPromise) {
    startingPromise = spawnNewHub().finally(() => {
      startingPromise = null;
    });
  }
  return startingPromise;
}

async function resolveProjectTabUrl(projectDir) {
  if (!projectDir) return "";
  try {
    const tabFile = path.join(path.resolve(projectDir), ".gemini-web-tab");
    const content = await fsp.readFile(tabFile, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      if (/^https:\/\/gemini\.google\.com(\/|$)/.test(trimmed)) {
        return trimmed;
      }
    }
  } catch {
    // ignore missing .gemini-web-tab
  }
  return "";
}

const server = new McpServer({
  name: "gemini-web",
  version: BRIDGE_VERSION,
});

server.tool(
  "gemini_web_status",
  "Check whether the local Hub and Chrome extension are online, and list available Gemini Web tabs.",
  {},
  async () => {
    try {
      const health = await ensureHubRunning();
      let tabs = [];
      let tabsError = null;
      if (health.extensionConnected) {
        try {
          const res = await fetchJson("/tabs", { method: "GET" }, 10_000);
          tabs = res.tabs || [];
        } catch (err) {
          tabsError = err.message;
        }
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ health, defaults: UI_DEFAULTS, tabs, tabsError }, null, 2),
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `[GEMINI_WEB_ERROR] ${err.message}` }],
      };
    }
  }
);

server.tool(
  "gemini_web_list_tabs",
  "List all open https://gemini.google.com tabs in Chrome with tabId, title, url, active, and windowId.",
  {},
  async () => {
    try {
      await ensureHubRunning();
      const res = await fetchJson("/tabs", { method: "GET" }, 10_000);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(res.tabs || [], null, 2),
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `[GEMINI_WEB_ERROR] ${err.message}` }],
      };
    }
  }
);

server.tool(
  "gemini_web_send",
  "Send a prompt (with optional inline file slices and attachments) to Gemini Web in Chrome. Auto-launches Chrome/tab if closed and verifies mode/model/thinking level before sending.",
  {
    message: z.string().describe("Prompt text to send to Gemini Web."),
    inline_files: z
      .array(z.string())
      .optional()
      .describe("Optional local file paths or slices ('/abs/path/a.m' or '/abs/path/a.m:100-200'). Unchanged files are deduplicated per tab."),
    attach_files: z
      .array(z.string())
      .optional()
      .describe("Optional local file paths to upload as native Gemini Web attachments (max 15MB each)."),
    tab_url: z.string().optional().describe("Optional substring or full https://gemini.google.com/... URL of the target Gemini tab."),
    tab_id: z.number().int().optional().describe("Optional exact Chrome tabId."),
    project_dir: z.string().optional().describe("Optional project directory to read '.gemini-web-tab' URL from when tab_url/tab_id are omitted."),
    new_chat: z.boolean().optional().describe("If true, starts a fresh chat before sending."),
    chat_mode: z.enum(["task", "chat", "keep"]).optional().describe("Gemini Web mode: 'task' (任务), 'chat' (对话), or 'keep' (no change). Defaults to GEMINI_DEFAULT_CHAT_MODE ('task')."),
    model: z.enum(["neon", "hydrogen", "carbon", "auto", "keep"]).optional().describe("Gemini Web model: 'neon', 'hydrogen', 'carbon', 'auto', or 'keep'. Defaults to GEMINI_DEFAULT_MODEL ('neon')."),
    thinking_level: z.enum(["high", "medium", "low", "keep"]).optional().describe("Thinking level: 'high' (高), 'medium' (中), 'low' (低), or 'keep'. Defaults to GEMINI_DEFAULT_THINKING_LEVEL ('high')."),
    strict_config: z.boolean().optional().describe("If true (default), abort with error when mode/model/thinking level cannot be verified."),
    auto_open: z.boolean().optional().describe("If true (default), auto-launch Chrome / open Gemini tab when closed."),
    session_name: z.string().optional().describe("Optional session name for the Markdown transcript filename."),
    timeout_sec: z.number().positive().optional().describe("Optional response wait timeout in seconds (default 360)."),
  },
  async ({
    message,
    inline_files,
    attach_files,
    tab_url,
    tab_id,
    project_dir,
    new_chat,
    chat_mode,
    model,
    thinking_level,
    strict_config,
    auto_open,
    session_name,
    timeout_sec,
  }) => {
    try {
      await ensureHubRunning();
      const timeoutMs = timeout_sec ? Math.round(timeout_sec * 1000) : DEFAULT_TIMEOUT_MS;
      const effectiveTabUrl = tab_url || (tab_id ? "" : await resolveProjectTabUrl(project_dir));
      const httpTimeoutMs = timeoutMs + CHROME_CONNECT_WAIT_MS + TAB_READY_TIMEOUT_MS * 2 + 35_000;

      const res = await fetchJson(
        "/send",
        {
          method: "POST",
          body: JSON.stringify({
            message,
            inlineFiles: inline_files || [],
            attachFiles: attach_files || [],
            tabUrl: effectiveTabUrl,
            tabId: tab_id ?? null,
            newChat: Boolean(new_chat),
            chatMode: chat_mode || UI_DEFAULTS.chatMode,
            model: model || UI_DEFAULTS.model,
            thinkingLevel: thinking_level || UI_DEFAULTS.thinkingLevel,
            strictConfig: strict_config !== undefined ? strict_config : UI_DEFAULTS.strictUiConfig,
            autoOpen: auto_open !== undefined ? auto_open : AUTO_OPEN_TAB,
            defaultUrl: DEFAULT_TAB_URL,
            sessionName: session_name || "",
            timeoutMs,
          }),
        },
        httpTimeoutMs
      );

      const warningsPart =
        Array.isArray(res.uiWarnings) && res.uiWarnings.length > 0
          ? ` | Warnings: ${res.uiWarnings.join(",")}`
          : "";
      const header = `[Tab: ${res.tabTitle || "untitled"} | ${res.tabUrl} | Mode: ${res.chatMode || "-"} | Model: ${res.modelLabel || res.model || "-"} | TabCreated: ${Boolean(res.tabCreated)}${warningsPart} | Transcript: ${res.transcriptPath}]`;
      return {
        content: [
          {
            type: "text",
            text: `${header}\n\n${res.replyMarkdown}`,
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `[GEMINI_WEB_ERROR] ${err.message}` }],
      };
    }
  }
);

server.tool(
  "gemini_web_read_last",
  "Read the latest complete Markdown response from a Gemini Web tab in Chrome without sending a new prompt.",
  {
    tab_url: z.string().optional().describe("Optional substring or full URL of the target Gemini tab."),
    tab_id: z.number().int().optional().describe("Optional exact Chrome tabId."),
    project_dir: z.string().optional().describe("Optional project directory to read '.gemini-web-tab' URL from."),
    auto_open: z.boolean().optional().describe("Optional flag to open tab_url if closed (defaults to true only when full URL is supplied)."),
  },
  async ({ tab_url, tab_id, project_dir, auto_open }) => {
    try {
      await ensureHubRunning();
      const effectiveTabUrl = tab_url || (tab_id ? "" : await resolveProjectTabUrl(project_dir));
      const res = await fetchJson(
        "/read-last",
        {
          method: "POST",
          body: JSON.stringify({
            tabUrl: effectiveTabUrl,
            tabId: tab_id ?? null,
            autoOpen: auto_open,
          }),
        },
        25_000 + TAB_READY_TIMEOUT_MS * 2
      );
      const header = `[Tab: ${res.tabTitle || "untitled"} | ${res.tabUrl}]`;
      return {
        content: [
          {
            type: "text",
            text: `${header}\n\n${res.replyMarkdown}`,
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `[GEMINI_WEB_ERROR] ${err.message}` }],
      };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  logError(`MCP server fatal error: ${err.stack || err.message}`);
  process.exit(1);
});
