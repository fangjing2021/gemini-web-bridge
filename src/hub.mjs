import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import {
  ALLOWED_EXTENSION_ID,
  DEFAULT_TIMEOUT_MS,
  HOST,
  HUB_LOG_FILE,
  HUB_TOKEN_FILE,
  LOGS_DIR,
  PID_FILE,
  PORT,
  WS_MAX_PAYLOAD_BYTES,
  WS_PING_INTERVAL_MS,
} from "./config.mjs";
import { commitFileCache, readAttachFiles, readInlineFiles, resetFileCache } from "./files.mjs";
import { appendTranscript } from "./transcript.mjs";

await fsp.mkdir(LOGS_DIR, { recursive: true });

const HUB_TOKEN = crypto.randomBytes(32).toString("hex");
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

function log(level, msg) {
  const line = `[${new Date().toISOString()}] [${level}] ${msg}\n`;
  fs.appendFile(HUB_LOG_FILE, line, () => {});
}

let activeWs = null;
let hubReady = false;
// requestId -> { resolve, reject, timer }
const pendingRequests = new Map();
// queueKey -> Promise tail
const tabQueues = new Map();

function enqueueForTab(queueKey, taskFn) {
  const prev = tabQueues.get(queueKey) || Promise.resolve();
  const next = prev.then(taskFn, taskFn);
  const tail = next.catch(() => {}).finally(() => {
    if (tabQueues.get(queueKey) === tail) {
      tabQueues.delete(queueKey);
    }
  });
  tabQueues.set(queueKey, tail);
  return next;
}

function getQueueKey(tabId, tabUrl) {
  if (tabId !== undefined && tabId !== null && tabId !== "") return `id:${tabId}`;
  if (tabUrl) return `url:${tabUrl}`;
  return "default";
}

function rejectAllPending(reason) {
  for (const [id, entry] of pendingRequests.entries()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
    pendingRequests.delete(id);
  }
}

function sendExtensionCommand(payload, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    if (!activeWs || activeWs.readyState !== WebSocket.OPEN) {
      reject(new Error("Chrome extension is not connected to Hub. Ensure Chrome is open and the extension is enabled."));
      return;
    }

    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error(`Timed out waiting for Chrome extension response (${timeoutMs} ms)`));
    }, timeoutMs);

    pendingRequests.set(id, { resolve, reject, timer });
    try {
      activeWs.send(JSON.stringify({ ...payload, id }));
    } catch (err) {
      clearTimeout(timer);
      pendingRequests.delete(id);
      reject(err);
    }
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > WS_MAX_PAYLOAD_BYTES) {
        reject(new Error("HTTP request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON request body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function isAuthorizedHostAndOrigin(req) {
  const hostHeader = String(req.headers.host || "").toLowerCase();
  if (!ALLOWED_HOSTS.has(hostHeader)) {
    return { ok: false, status: 403, error: "Forbidden Host header" };
  }
  if (req.headers.origin !== undefined) {
    return { ok: false, status: 403, error: "Browser Origin header is not allowed on HTTP IPC" };
  }
  return { ok: true };
}

function hasValidToken(req) {
  const provided = String(req.headers["x-hub-token"] || "");
  if (!provided || provided.length !== HUB_TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(HUB_TOKEN));
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  const hostCheck = isAuthorizedHostAndOrigin(req);
  if (!hostCheck.ok) {
    sendJson(res, hostCheck.status, { ok: false, error: hostCheck.error });
    return;
  }

  try {
    if (req.method === "GET" && reqUrl.pathname === "/health") {
      if (!hubReady) {
        sendJson(res, 503, { ok: false, starting: true });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        extensionConnected: Boolean(activeWs && activeWs.readyState === WebSocket.OPEN),
        uptimeSec: Math.floor(process.uptime()),
      });
      return;
    }

    if (!hasValidToken(req)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized: missing or invalid x-hub-token" });
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/tabs") {
      const result = await sendExtensionCommand({ action: "list_tabs" }, 10_000);
      sendJson(res, 200, { ok: true, tabs: result.tabs || [] });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/send") {
      const body = await readJsonBody(req);
      const {
        message = "",
        inlineFiles = [],
        attachFiles = [],
        tabId = null,
        tabUrl = "",
        newChat = false,
        timeoutMs = DEFAULT_TIMEOUT_MS,
        sessionName = "",
      } = body;

      if (!String(message).trim() && inlineFiles.length === 0 && attachFiles.length === 0) {
        sendJson(res, 400, { ok: false, error: "message, inlineFiles, and attachFiles cannot all be empty" });
        return;
      }

      const queueKey = getQueueKey(tabId, tabUrl);
      const effectiveTimeout = Math.max(10_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);

      const response = await enqueueForTab(queueKey, async () => {
        if (newChat) {
          resetFileCache(queueKey);
        }

        const { blocks, summaries: inlineSummaries, pendingCommits } = await readInlineFiles(inlineFiles, queueKey);
        const { attachments, summaries: attachSummaries } = await readAttachFiles(attachFiles);

        const fullMessage = blocks.length > 0
          ? `${blocks.join("\n\n")}\n\n${message}`
          : String(message);

        const extRes = await sendExtensionCommand(
          {
            action: "send",
            message: fullMessage,
            attachments,
            tabId,
            tabUrl,
            newChat: Boolean(newChat),
            timeoutMs: effectiveTimeout,
          },
          effectiveTimeout + 15_000
        );

        // Commit file hash cache only after extension confirms successful send & reply
        commitFileCache(queueKey, pendingCommits);

        const resolvedSession = sessionName || extRes.tabTitle || (extRes.tabId ? `tab-${extRes.tabId}` : "default");
        const transcriptPath = await appendTranscript({
          sessionName: resolvedSession,
          tabTitle: extRes.tabTitle || "",
          tabUrl: extRes.tabUrl || "",
          message: String(message),
          inlineSummaries,
          attachSummaries,
          replyMarkdown: extRes.replyMarkdown || "",
        });

        return {
          ok: true,
          replyMarkdown: extRes.replyMarkdown || "",
          tabId: extRes.tabId ?? null,
          tabUrl: extRes.tabUrl || "",
          tabTitle: extRes.tabTitle || "",
          transcriptPath,
        };
      });

      sendJson(res, 200, response);
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/read-last") {
      const body = await readJsonBody(req);
      const { tabId = null, tabUrl = "", timeoutMs = 15_000 } = body;
      const queueKey = getQueueKey(tabId, tabUrl);

      const extRes = await enqueueForTab(queueKey, () =>
        sendExtensionCommand(
          {
            action: "read_last",
            tabId,
            tabUrl,
          },
          Math.max(5_000, Number(timeoutMs) || 15_000)
        )
      );

      sendJson(res, 200, {
        ok: true,
        replyMarkdown: extRes.replyMarkdown || "",
        tabId: extRes.tabId ?? null,
        tabUrl: extRes.tabUrl || "",
        tabTitle: extRes.tabTitle || "",
      });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/reset-cache") {
      const body = await readJsonBody(req);
      const cleared = resetFileCache(body.tabKey);
      sendJson(res, 200, { ok: true, cleared });
      return;
    }

    sendJson(res, 404, { ok: false, error: `Not found: ${req.method} ${reqUrl.pathname}` });
  } catch (err) {
    log("ERROR", `${req.method} ${reqUrl.pathname}: ${err.stack || err.message}`);
    sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: WS_MAX_PAYLOAD_BYTES,
});

server.on("upgrade", (req, socket, head) => {
  const reqUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  if (reqUrl.pathname !== "/ws") {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }

  const origin = String(req.headers.origin || "");
  const allowedPrefix = ALLOWED_EXTENSION_ID
    ? `chrome-extension://${ALLOWED_EXTENSION_ID}`
    : "chrome-extension://";
  const originValid = ALLOWED_EXTENSION_ID
    ? origin === allowedPrefix
    : origin.startsWith(allowedPrefix);

  if (!originValid) {
    log("WARN", `Rejected WebSocket upgrade with invalid origin: ${origin || "(empty)"}`);
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (ws, req) => {
  log("INFO", `Chrome extension connected from origin ${req.headers.origin}`);
  if (activeWs && activeWs !== ws) {
    try {
      activeWs.close(1000, "Replaced by newer connection");
    } catch {}
  }
  activeWs = ws;

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }

    if (msg.type === "ping") {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
      }
      return;
    }

    if (msg.id && pendingRequests.has(msg.id)) {
      const entry = pendingRequests.get(msg.id);
      pendingRequests.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok === false) {
        entry.reject(new Error(msg.error || "Unknown extension error"));
      } else {
        entry.resolve(msg);
      }
    }
  });

  ws.on("close", (code, reason) => {
    log("INFO", `Chrome extension disconnected (code=${code}, reason=${reason.toString()})`);
    if (activeWs === ws) {
      activeWs = null;
      rejectAllPending("Chrome extension disconnected");
    }
  });

  ws.on("error", (err) => {
    log("ERROR", `WebSocket error: ${err.message}`);
  });
});

const pingInterval = setInterval(() => {
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    try {
      activeWs.ping();
    } catch {}
  }
}, WS_PING_INTERVAL_MS);

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    log("INFO", `Port ${PORT} already in use; assuming another Hub instance is running.`);
    process.exit(0);
  }
  log("ERROR", `HTTP server error: ${err.stack || err.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, async () => {
  await fsp.writeFile(PID_FILE, String(process.pid), "utf8");
  await fsp.writeFile(HUB_TOKEN_FILE, HUB_TOKEN, { encoding: "utf8", mode: 0o600 });
  hubReady = true;
  log("INFO", `Hub listening on http://${HOST}:${PORT} (pid=${process.pid})`);
});

async function shutdown() {
  clearInterval(pingInterval);
  rejectAllPending("Hub shutting down");
  if (activeWs) {
    try {
      activeWs.close(1001, "Hub shutting down");
    } catch {}
    activeWs = null;
  }
  try {
    wss.close();
  } catch {}
  try {
    await fsp.unlink(PID_FILE);
  } catch {}
  try {
    await fsp.unlink(HUB_TOKEN_FILE);
  } catch {}
  if (typeof server.closeAllConnections === "function") {
    server.closeAllConnections();
  }
  const forceExit = setTimeout(() => process.exit(0), 2000);
  forceExit.unref();
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
