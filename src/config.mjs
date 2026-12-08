import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function parseBool(val, fallback = false) {
  if (val === undefined || val === null || val === "") return fallback;
  const s = String(val).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return fallback;
}

export function parseIntClamp(val, fallback, min, max) {
  if (val === undefined || val === null || val === "") return fallback;
  const parsed = Number.parseInt(String(val), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export const BRIDGE_VERSION = "1.0.8";

export const ROOT_DIR = path.resolve(__dirname, "..");

export function resolveDataDir(env = process.env, fallbackRoot = ROOT_DIR) {
  return path.resolve(env.GEMINI_BRIDGE_DATA_DIR || env.PLUGIN_DATA || fallbackRoot);
}

export const DATA_DIR = resolveDataDir();
export const TRANSCRIPTS_DIR = path.join(DATA_DIR, "transcripts");
export const LOGS_DIR = path.join(DATA_DIR, "logs");
export const PID_FILE = path.join(LOGS_DIR, "hub.pid");
export const HUB_TOKEN_FILE = path.join(LOGS_DIR, "hub.token");
export const HUB_LOG_FILE = path.join(LOGS_DIR, "hub.log");
export const MCP_LOG_FILE = path.join(LOGS_DIR, "mcp.log");

export const HOST = "127.0.0.1";
export const PORT = parseIntClamp(process.env.GEMINI_BRIDGE_PORT, 18765, 1024, 65535);
export const HUB_BASE_URL = `http://${HOST}:${PORT}`;
export const ALLOWED_EXTENSION_ID = (process.env.GEMINI_ALLOWED_EXTENSION_ID || "").trim();

export const AUTO_LAUNCH_CHROME = parseBool(process.env.GEMINI_AUTO_LAUNCH_CHROME, true);
export const CHROME_APP = (process.env.GEMINI_CHROME_APP || "Google Chrome").trim() || "Google Chrome";
export const CHROME_LAUNCH_BG = parseBool(process.env.GEMINI_CHROME_LAUNCH_BG, true);
export const CHROME_CONNECT_WAIT_MS = parseIntClamp(process.env.GEMINI_CHROME_CONNECT_WAIT_MS, 20_000, 3_000, 60_000);
export const CHROME_LAUNCH_COOLDOWN_MS = 15_000;

export const AUTO_OPEN_TAB = parseBool(process.env.GEMINI_AUTO_OPEN_TAB, true);
export const DEFAULT_TAB_URL = (process.env.GEMINI_DEFAULT_TAB_URL || "https://gemini.google.com/app").trim();
export const TAB_READY_TIMEOUT_MS = parseIntClamp(process.env.GEMINI_TAB_READY_TIMEOUT_MS, 25_000, 5_000, 90_000);

export const UI_DEFAULTS = {
  chatMode: (process.env.GEMINI_DEFAULT_CHAT_MODE || "task").trim().toLowerCase(),
  model: (process.env.GEMINI_DEFAULT_MODEL || "neon").trim().toLowerCase(),
  thinkingLevel: (process.env.GEMINI_DEFAULT_THINKING_LEVEL || "high").trim().toLowerCase(),
  strictUiConfig: parseBool(process.env.GEMINI_STRICT_UI_CONFIG, true),
};

export const DEFAULT_TIMEOUT_MS = parseIntClamp(process.env.GEMINI_DEFAULT_TIMEOUT_MS, 360_000, 10_000, 900_000);
export const MAX_INLINE_BYTES = 2 * 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const WS_MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
export const WS_PING_INTERVAL_MS = 25_000;
export const HUB_STARTUP_WAIT_MS = 5_000;
