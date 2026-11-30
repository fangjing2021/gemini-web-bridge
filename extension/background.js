const DEFAULT_HUB_WS = "ws://127.0.0.1:18765/ws";
const BACKOFF_MS = [1000, 2000, 5000, 10000];

let ws = null;
let reconnectAttempt = 0;
let reconnectTimer = null;
let lastError = "";
let inFlightCount = 0;
let keepaliveInterval = null;

// tabId -> Promise tail (ensures per-tab serialization even when callers mix tabId/tabUrl/default)
const tabQueues = new Map();

function enqueueTab(tabId, taskFn) {
  const key = String(tabId);
  const prev = tabQueues.get(key) || Promise.resolve();
  const next = prev.then(taskFn, taskFn);
  const tail = next.catch(() => {}).finally(() => {
    if (tabQueues.get(key) === tail) {
      tabQueues.delete(key);
    }
  });
  tabQueues.set(key, tail);
  return next;
}

function startActiveKeepalive() {
  inFlightCount += 1;
  if (!keepaliveInterval) {
    keepaliveInterval = setInterval(() => {
      chrome.runtime.getPlatformInfo(() => {});
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        } catch {}
      }
    }, 20_000);
  }
}

function stopActiveKeepalive() {
  inFlightCount = Math.max(0, inFlightCount - 1);
  if (inFlightCount === 0 && keepaliveInterval) {
    clearInterval(keepaliveInterval);
    keepaliveInterval = null;
  }
}

async function getWsUrl() {
  try {
    const data = await chrome.storage.local.get(["hubWsUrl"]);
    return data.hubWsUrl || DEFAULT_HUB_WS;
  } catch {
    return DEFAULT_HUB_WS;
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = BACKOFF_MS[Math.min(reconnectAttempt, BACKOFF_MS.length - 1)];
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, delay);
}

async function connectWebSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const wsUrl = await getWsUrl();
  let socket;
  try {
    socket = new WebSocket(wsUrl);
  } catch (err) {
    lastError = err.message || String(err);
    scheduleReconnect();
    return;
  }
  ws = socket;

  socket.onopen = () => {
    if (ws !== socket) return;
    reconnectAttempt = 0;
    lastError = "";
  };

  socket.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === "pong") return;
    if (!msg.id || !msg.action) return;

    startActiveKeepalive();
    try {
      const result = await handleHubCommand(msg);
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ id: msg.id, ok: true, ...result }));
      }
    } catch (err) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({
            id: msg.id,
            ok: false,
            error: err.message || String(err),
          })
        );
      }
    } finally {
      stopActiveKeepalive();
    }
  };

  socket.onclose = () => {
    if (ws === socket) {
      ws = null;
      scheduleReconnect();
    }
  };

  socket.onerror = () => {
    lastError = "WebSocket connection error";
  };
}

async function listGeminiTabs() {
  const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
  return tabs.map((t) => ({
    tabId: t.id,
    title: t.title || "",
    url: t.url || "",
    active: Boolean(t.active),
    windowId: t.windowId,
    lastAccessed: t.lastAccessed || 0,
  }));
}

async function resolveTargetTab(tabId, tabUrl) {
  const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });
  if (tabs.length === 0) {
    throw new Error("No open https://gemini.google.com tab found in Chrome.");
  }

  if (tabId !== null && tabId !== undefined && tabId !== "") {
    const exact = tabs.find((t) => t.id === Number(tabId));
    if (exact) return exact;
    throw new Error(`Gemini tab with tabId=${tabId} not found.`);
  }

  if (tabUrl) {
    const exactUrl = tabs.find((t) => t.url === tabUrl);
    if (exactUrl) return exactUrl;
    const partialUrl = tabs.find((t) => (t.url || "").includes(tabUrl));
    if (partialUrl) return partialUrl;
    throw new Error(`No Gemini tab matching tabUrl="${tabUrl}" found.`);
  }

  const active = tabs.find((t) => t.active);
  if (active) return active;

  tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  return tabs[0];
}

async function sendMessageWithTimeout(tabId, message, timeoutMs) {
  return Promise.race([
    chrome.tabs.sendMessage(tabId, message),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Tab ${tabId} message timed out after ${timeoutMs} ms`)), timeoutMs)
    ),
  ]);
}

async function ensureContentScript(tabId) {
  try {
    const pong = await sendMessageWithTimeout(tabId, { action: "ping" }, 3000);
    if (pong && pong.ok) return;
  } catch {
    // Not injected yet or unresponsive
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["markdown.js", "content.js"],
  });
}

async function handleHubCommand(msg) {
  if (msg.action === "list_tabs") {
    const tabs = await listGeminiTabs();
    return { tabs };
  }

  if (msg.action === "read_last") {
    const tab = await resolveTargetTab(msg.tabId, msg.tabUrl);
    await ensureContentScript(tab.id);
    const res = await sendMessageWithTimeout(tab.id, msg, 12000);
    if (!res || res.ok === false) {
      throw new Error((res && res.error) || "Content script returned an error");
    }
    return {
      ...res,
      tabId: tab.id,
      tabUrl: tab.url || "",
      tabTitle: tab.title || "",
    };
  }

  if (msg.action === "send") {
    const tab = await resolveTargetTab(msg.tabId, msg.tabUrl);
    return enqueueTab(tab.id, async () => {
      await ensureContentScript(tab.id);
      const res = await chrome.tabs.sendMessage(tab.id, msg);
      if (!res || res.ok === false) {
        throw new Error((res && res.error) || "Content script returned an error");
      }
      return {
        ...res,
        tabId: tab.id,
        tabUrl: tab.url || "",
        tabTitle: tab.title || "",
      };
    });
  }

  throw new Error(`Unknown action: ${msg.action}`);
}

function ensureKeepaliveAlarm() {
  chrome.alarms.get("keepalive", (existing) => {
    if (!existing) {
      chrome.alarms.create("keepalive", { periodInMinutes: 0.5 });
    }
  });
}

chrome.runtime.onInstalled.addListener(ensureKeepaliveAlarm);
chrome.runtime.onStartup.addListener(ensureKeepaliveAlarm);
ensureKeepaliveAlarm();

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== "keepalive") return;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    connectWebSocket();
    return;
  }
  try {
    ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
  } catch {
    connectWebSocket();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.popupAction) return false;

  if (msg.popupAction === "status") {
    listGeminiTabs()
      .then((tabs) => {
        sendResponse({
          connected: Boolean(ws && ws.readyState === WebSocket.OPEN),
          lastError,
          tabs,
        });
      })
      .catch((err) => sendResponse({ connected: false, lastError: err.message, tabs: [] }));
    return true;
  }

  if (msg.popupAction === "reconnect") {
    if (ws) {
      try {
        ws.close();
      } catch {}
      ws = null;
    }
    reconnectAttempt = 0;
    connectWebSocket().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.popupAction === "test_read") {
    handleHubCommand({ action: "read_last", tabId: msg.tabId })
      .then((res) => sendResponse({ ok: true, preview: (res.replyMarkdown || "").slice(0, 300) }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  return false;
});

connectWebSocket();
