import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  DEFAULT_TIMEOUT_MS,
  HUB_BASE_URL,
  HUB_STARTUP_WAIT_MS,
  HUB_TOKEN_FILE,
  LOGS_DIR,
  MCP_LOG_FILE,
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

async function ensureHubRunning() {
  try {
    return await fetchJson("/health", { method: "GET" }, 2_000);
  } catch {
    if (!startingPromise) {
      startingPromise = (async () => {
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
      })().finally(() => {
        startingPromise = null;
      });
    }
    return startingPromise;
  }
}

const server = new McpServer({
  name: "gemini-web",
  version: "1.0.2",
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
            text: JSON.stringify({ health, tabs, tabsError }, null, 2),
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
  "Send a prompt (with optional inline file slices and file attachments) to a Gemini Web tab in Chrome and wait for the complete Markdown reply.",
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
    tab_url: z.string().optional().describe("Optional substring or exact URL of the target Gemini tab."),
    tab_id: z.number().int().optional().describe("Optional exact Chrome tabId."),
    new_chat: z.boolean().optional().describe("Reserved flag; if true, prefers a fresh chat if supported."),
    session_name: z.string().optional().describe("Optional session name for the Markdown transcript filename."),
    timeout_sec: z.number().positive().optional().describe("Optional timeout in seconds (default 240)."),
  },
  async ({
    message,
    inline_files,
    attach_files,
    tab_url,
    tab_id,
    new_chat,
    session_name,
    timeout_sec,
  }) => {
    try {
      await ensureHubRunning();
      const timeoutMs = timeout_sec ? Math.round(timeout_sec * 1000) : DEFAULT_TIMEOUT_MS;
      const res = await fetchJson(
        "/send",
        {
          method: "POST",
          body: JSON.stringify({
            message,
            inlineFiles: inline_files || [],
            attachFiles: attach_files || [],
            tabUrl: tab_url || "",
            tabId: tab_id ?? null,
            newChat: Boolean(new_chat),
            sessionName: session_name || "",
            timeoutMs,
          }),
        },
        timeoutMs + 20_000
      );

      const header = `[Tab: ${res.tabTitle || "untitled"} | ${res.tabUrl} | Transcript: ${res.transcriptPath}]`;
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
    tab_url: z.string().optional().describe("Optional substring or exact URL of the target Gemini tab."),
    tab_id: z.number().int().optional().describe("Optional exact Chrome tabId."),
  },
  async ({ tab_url, tab_id }) => {
    try {
      await ensureHubRunning();
      const res = await fetchJson(
        "/read-last",
        {
          method: "POST",
          body: JSON.stringify({
            tabUrl: tab_url || "",
            tabId: tab_id ?? null,
          }),
        },
        20_000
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
