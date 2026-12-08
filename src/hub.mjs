import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import { promisify } from "node:util";
import { WebSocketServer, WebSocket } from "ws";
import {
  ALLOWED_EXTENSION_ID,
  AUTO_LAUNCH_CHROME,
  AUTO_OPEN_TAB,
  BRIDGE_VERSION,
  CHROME_APP,
  CHROME_CONNECT_WAIT_MS,
  CHROME_LAUNCH_BG,
  CHROME_LAUNCH_COOLDOWN_MS,
  DATA_DIR,
  DEFAULT_TAB_URL,
  DEFAULT_TIMEOUT_MS,
  HOST,
  HUB_LOG_FILE,
  HUB_TOKEN_FILE,
  LOGS_DIR,
  PID_FILE,
  PORT,
  TAB_READY_TIMEOUT_MS,
  UI_DEFAULTS,
  WS_MAX_PAYLOAD_BYTES,
  WS_PING_INTERVAL_MS,
} from "./config.mjs";
import { commitFileCache, readAttachFiles, readInlineFiles, resetFileCache } from "./files.mjs";
import { appendTranscript } from "./transcript.mjs";

const execFileAsync = promisify(execFile);

await fsp.mkdir(LOGS_DIR, { recursive: true });

const HUB_TOKEN = crypto.randomBytes(32).toString("hex");
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

function log(level, msg) {
  const line = `[${new Date().toISOString()}] [${level}] ${msg}\n`;
  fs.appendFile(HUB_LOG_FILE, line, () => {});
}

let activeWs = null;
let hubReady = false;
let chromeLaunchPromise = null;
let lastChromeLaunchAt = 0;

// Set of callbacks waiting for activeWs connection
const wsConnectWaiters = new Set();
// requestId -> { resolve, reject, timer }
const pendingRequests = new Map();
// queueKey -> Promise tail
const tabQueues = new Map();

function isValidGeminiUrl(raw) {
  return typeof raw === "string" && /^https:\/\/gemini\.google\.com(\/|$)/.test(raw.trim());
}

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

function rejectAllPending(reason) {
  for (const [id, entry] of pendingRequests.entries()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
    pendingRequests.delete(id);
  }
}

function waitForExtensionConnection(timeoutMs) {
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      resolve: () => {
        clearTimeout(timer);
        wsConnectWaiters.delete(waiter);
        resolve();
      },
      reject: (err) => {
        clearTimeout(timer);
        wsConnectWaiters.delete(waiter);
        reject(err);
      },
    };
    const timer = setTimeout(() => {
      wsConnectWaiters.delete(waiter);
      reject(new Error(`Timed out waiting for Chrome extension to connect (${timeoutMs} ms)`));
    }, timeoutMs);
    wsConnectWaiters.add(waiter);
  });
}

async function isChromeRunning() {
  try {
    await execFileAsync("pgrep", ["-x", CHROME_APP], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function getChromeWindowCount() {
  try {
    const escaped = CHROME_APP.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const { stdout } = await execFileAsync(
      "osascript",
      ["-e", `tell application "${escaped}" to count of windows`],
      { timeout: 3000 }
    );
    const n = Number.parseInt(stdout.trim(), 10);
    return Number.isFinite(n) ? n : -1;
  } catch {
    return -1;
  }
}

async function openChromeApp(targetUrl) {
  const args = [];
  if (CHROME_LAUNCH_BG) {
    args.push("-g");
  }
  args.push("-a", CHROME_APP);
  if (targetUrl) {
    args.push(targetUrl);
  }
  log("INFO", `Launching Chrome via open ${args.join(" ")}`);
  await execFileAsync("open", args, { timeout: 10_000 });
  lastChromeLaunchAt = Date.now();
}

async function launchChromeIfNeeded(launchUrl) {
  if (chromeLaunchPromise) {
    return chromeLaunchPromise;
  }

  chromeLaunchPromise = (async () => {
    const running = await isChromeRunning();
    if (!running) {
      if (Date.now() - lastChromeLaunchAt < CHROME_LAUNCH_COOLDOWN_MS) {
        await waitForExtensionConnection(CHROME_CONNECT_WAIT_MS);
        return;
      }
      await openChromeApp(launchUrl);
      await waitForExtensionConnection(CHROME_CONNECT_WAIT_MS);
      return;
    }

    // Chrome process is running: give Service Worker a brief window to reconnect
    try {
      await waitForExtensionConnection(2500);
      return;
    } catch {
      // still not connected
    }

    const winCount = await getChromeWindowCount();
    if (winCount === 0 && Date.now() - lastChromeLaunchAt >= CHROME_LAUNCH_COOLDOWN_MS) {
      await openChromeApp(launchUrl);
      await waitForExtensionConnection(CHROME_CONNECT_WAIT_MS);
      return;
    }

    throw new Error(
      `Chrome (${CHROME_APP}) is already running (${winCount >= 0 ? `${winCount} window(s)` : "unknown windows"}), ` +
      `but the gemini-web-bridge extension is not connected. Open chrome://extensions/ and ensure Gemini Web Bridge is enabled or click Reload.`
    );
  })().finally(() => {
    chromeLaunchPromise = null;
  });

  return chromeLaunchPromise;
}

async function ensureExtensionConnected({ allowAutoLaunch = AUTO_LAUNCH_CHROME, launchUrl = DEFAULT_TAB_URL } = {}) {
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    return;
  }

  if (process.platform === "darwin" && allowAutoLaunch && AUTO_LAUNCH_CHROME) {
    await launchChromeIfNeeded(launchUrl);
    return;
  }

  throw new Error("Chrome extension is not connected to Hub. Ensure Chrome is open and the extension is enabled.");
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
        version: BRIDGE_VERSION,
        pid: process.pid,
        dataDir: DATA_DIR,
        extensionConnected: Boolean(activeWs && activeWs.readyState === WebSocket.OPEN),
        chromeLaunching: Boolean(chromeLaunchPromise),
        uptimeSec: Math.floor(process.uptime()),
      });
      return;
    }

    if (!hasValidToken(req)) {
      sendJson(res, 401, { ok: false, error: "Unauthorized: missing or invalid x-hub-token" });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/shutdown") {
      sendJson(res, 200, { ok: true, shuttingDown: true });
      setTimeout(() => shutdown(), 50);
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/tabs") {
      await ensureExtensionConnected({ allowAutoLaunch: false });
      const result = await sendExtensionCommand({ action: "list_tabs" }, 10_000);
      sendJson(res, 200, { ok: true, tabs: result.tabs || [] });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/inspect-ui") {
      const body = await readJsonBody(req);
      const { tabId = null, tabUrl = "", expandMenus = false, autoOpen = false } = body;
      await ensureExtensionConnected({ allowAutoLaunch: Boolean(autoOpen) });
      const extRes = await sendExtensionCommand(
        {
          action: "inspect_ui",
          tabId,
          tabUrl,
          expandMenus: Boolean(expandMenus),
        },
        15_000
      );
      sendJson(res, 200, { ok: true, ...extRes });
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
        chatMode = UI_DEFAULTS.chatMode,
        model = UI_DEFAULTS.model,
        thinkingLevel = UI_DEFAULTS.thinkingLevel,
        strictConfig = UI_DEFAULTS.strictUiConfig,
        autoOpen = AUTO_OPEN_TAB,
        defaultUrl = DEFAULT_TAB_URL,
      } = body;

      if (!String(message).trim() && inlineFiles.length === 0 && attachFiles.length === 0) {
        sendJson(res, 400, { ok: false, error: "message, inlineFiles, and attachFiles cannot all be empty" });
        return;
      }

      const effectiveAutoOpen = Boolean(autoOpen);
      const launchUrl = isValidGeminiUrl(tabUrl) ? tabUrl.trim() : defaultUrl;
      await ensureExtensionConnected({
        allowAutoLaunch: effectiveAutoOpen && AUTO_LAUNCH_CHROME,
        launchUrl,
      });

      // Step 1: Resolve or create target tab under a lightweight serialization lock
      // so concurrent cold-starts never open duplicate tabs.
      const tabInfo = await enqueueForTab("__resolve__", () =>
        sendExtensionCommand(
          {
            action: "ensure_tab",
            tabId,
            tabUrl,
            autoOpen: effectiveAutoOpen,
            defaultUrl,
            readyTimeoutMs: TAB_READY_TIMEOUT_MS,
          },
          TAB_READY_TIMEOUT_MS * 2 + 15_000
        )
      );

      const resolvedTabId = tabInfo.tabId;
      const effectiveCacheKey = `id:${resolvedTabId}`;
      const effectiveTimeout = Math.max(10_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);

      // Step 2: Serialize send per resolved tab.id
      const response = await enqueueForTab(effectiveCacheKey, async () => {
        if (newChat || tabInfo.isFreshChat) {
          resetFileCache(effectiveCacheKey);
        }

        const { blocks, summaries: inlineSummaries, pendingCommits } = await readInlineFiles(inlineFiles, effectiveCacheKey);
        const { attachments, summaries: attachSummaries } = await readAttachFiles(attachFiles);

        const fullMessage = blocks.length > 0
          ? `${blocks.join("\n\n")}\n\n${message}`
          : String(message);

        const extRes = await sendExtensionCommand(
          {
            action: "send",
            tabId: resolvedTabId,
            message: fullMessage,
            attachments,
            newChat: Boolean(newChat),
            chatMode: String(chatMode || UI_DEFAULTS.chatMode).toLowerCase(),
            model: String(model || UI_DEFAULTS.model).toLowerCase(),
            thinkingLevel: String(thinkingLevel || UI_DEFAULTS.thinkingLevel).toLowerCase(),
            strictConfig: strictConfig !== undefined ? Boolean(strictConfig) : UI_DEFAULTS.strictUiConfig,
            readyTimeoutMs: TAB_READY_TIMEOUT_MS,
            timeoutMs: effectiveTimeout,
          },
          effectiveTimeout + TAB_READY_TIMEOUT_MS * 2 + 25_000
        );

        commitFileCache(effectiveCacheKey, pendingCommits);

        const uiWarnings = Array.isArray(extRes.uiWarnings) ? extRes.uiWarnings : [];
        const resolvedSession = sessionName || extRes.tabTitle || `tab-${resolvedTabId}`;
        const transcriptPath = await appendTranscript({
          sessionName: resolvedSession,
          tabTitle: extRes.tabTitle || "",
          tabUrl: extRes.tabUrl || "",
          chatMode: extRes.chatMode || chatMode,
          modelLabel: extRes.modelLabel || model,
          uiWarnings,
          message: String(message),
          inlineSummaries,
          attachSummaries,
          replyMarkdown: extRes.replyMarkdown || "",
        });

        return {
          ok: true,
          replyMarkdown: extRes.replyMarkdown || "",
          tabId: extRes.tabId ?? resolvedTabId,
          tabUrl: extRes.tabUrl || "",
          tabTitle: extRes.tabTitle || "",
          tabCreated: Boolean(tabInfo.tabCreated),
          chatMode: extRes.chatMode || chatMode,
          model: extRes.model || model,
          modelLabel: extRes.modelLabel || "",
          uiWarnings,
          transcriptPath,
        };
      });

      sendJson(res, 200, response);
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/read-last") {
      const body = await readJsonBody(req);
      const { tabId = null, tabUrl = "", autoOpen, timeoutMs = 15_000 } = body;
      const isSpecificUrl = /^https:\/\/gemini\.google\.com\/.+/.test(String(tabUrl || "").trim());
      const effectiveAutoOpen = autoOpen !== undefined ? Boolean(autoOpen) : isSpecificUrl;

      await ensureExtensionConnected({
        allowAutoLaunch: effectiveAutoOpen && AUTO_LAUNCH_CHROME,
        launchUrl: isSpecificUrl ? tabUrl.trim() : DEFAULT_TAB_URL,
      });

      const extRes = await sendExtensionCommand(
        {
          action: "read_last",
          tabId,
          tabUrl,
          autoOpen: effectiveAutoOpen,
          readyTimeoutMs: TAB_READY_TIMEOUT_MS,
        },
        Math.max(5_000, Number(timeoutMs) || 15_000) + TAB_READY_TIMEOUT_MS * 2 + 10_000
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

  for (const waiter of Array.from(wsConnectWaiters)) {
    waiter.resolve();
  }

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
  log("INFO", `Hub v${BRIDGE_VERSION} listening on http://${HOST}:${PORT} (pid=${process.pid})`);
});

async function shutdown() {
  clearInterval(pingInterval);
  rejectAllPending("Hub shutting down");
  for (const waiter of Array.from(wsConnectWaiters)) {
    waiter.reject(new Error("Hub shutting down"));
  }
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
