import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, "..");
export const TRANSCRIPTS_DIR = path.join(ROOT_DIR, "transcripts");
export const LOGS_DIR = path.join(ROOT_DIR, "logs");
export const PID_FILE = path.join(LOGS_DIR, "hub.pid");
export const HUB_TOKEN_FILE = path.join(LOGS_DIR, "hub.token");
export const HUB_LOG_FILE = path.join(LOGS_DIR, "hub.log");
export const MCP_LOG_FILE = path.join(LOGS_DIR, "mcp.log");

export const HOST = "127.0.0.1";
export const PORT = Number.parseInt(process.env.GEMINI_BRIDGE_PORT || "18765", 10);
export const HUB_BASE_URL = `http://${HOST}:${PORT}`;
export const ALLOWED_EXTENSION_ID = (process.env.GEMINI_ALLOWED_EXTENSION_ID || "").trim();

export const DEFAULT_TIMEOUT_MS = 240_000;
export const MAX_INLINE_BYTES = 2 * 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const WS_MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
export const WS_PING_INTERVAL_MS = 25_000;
export const HUB_STARTUP_WAIT_MS = 5_000;
