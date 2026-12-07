const DEFAULT_HUB_WS = "ws://127.0.0.1:18765/ws";
const DEFAULT_GEMINI_URL = "https://gemini.google.com/app";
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

function isValidGeminiUrl(raw) {
  return typeof raw === "string" && /^https:\/\/gemini\.google\.com(\/|$)/.test(raw.trim());
}

function isFreshAppUrl(raw) {
  if (!raw) return true;
  try {
    const u = new URL(raw);
    return u.pathname === "/app" || u.pathname === "/app/" || u.pathname === "/";
  } catch {
    return false;
  }
}

function isLoginRedirectUrl(raw) {
  return typeof raw === "string" && /^https:\/\/(accounts|myaccount)\.google\.com\//.test(raw);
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

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      clearTimeout(timer);
    };

    const finishWithTab = (tab) => {
      if (settled) return;
      if (isLoginRedirectUrl(tab.url)) {
        settled = true;
        cleanup();
        reject(new Error(`Google login required in Chrome for Gemini Web (redirected to ${tab.url}).`));
        return;
      }
      if (tab.status === "complete") {
        settled = true;
        cleanup();
        resolve(tab);
      }
    };

    const onUpdated = (updatedId, changeInfo, tab) => {
      if (updatedId !== tabId) return;
      if (changeInfo.url && isLoginRedirectUrl(changeInfo.url)) {
        finishWithTab({ ...tab, url: changeInfo.url });
        return;
      }
      if (changeInfo.status === "complete" || (tab && tab.status === "complete")) {
        finishWithTab(tab);
      }
    };

    const onRemoved = (removedId) => {
      if (removedId !== tabId || settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Gemini tab ${tabId} was closed while loading.`));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Timed out waiting for Gemini tab ${tabId} to finish loading (${timeoutMs} ms).`));
    }, timeoutMs);

    // Register listeners BEFORE querying current tab state to avoid missing instant completion
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId).then(finishWithTab).catch((err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });
  });
}

async function createAndPrepareGeminiTab(targetUrl, readyTimeoutMs) {
  const normalWindows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  let createdTab;

  if (normalWindows.length === 0) {
    const win = await chrome.windows.create({ url: targetUrl, focused: false });
    createdTab = (win.tabs && win.tabs[0]) || null;
  } else {
    createdTab = await chrome.tabs.create({ url: targetUrl, active: true });
  }

  if (!createdTab || !createdTab.id) {
    throw new Error(`Failed to create Chrome tab for ${targetUrl}`);
  }

  const loadedTab = await waitForTabComplete(createdTab.id, readyTimeoutMs);
  await ensureContentScript(loadedTab.id);
  await sendMessageWithTimeout(
    loadedTab.id,
    { action: "wait_ready", timeoutMs: readyTimeoutMs, requireControls: true },
    readyTimeoutMs + 2000
  );

  const latestTab = await chrome.tabs.get(loadedTab.id).catch(() => loadedTab);
  return {
    tab: latestTab,
    tabCreated: true,
    isFreshChat: isFreshAppUrl(latestTab.url),
  };
}

async function resolveOrCreateTargetTab({
  tabId = null,
  tabUrl = "",
  autoOpen = true,
  defaultUrl = DEFAULT_GEMINI_URL,
  readyTimeoutMs = 25_000,
} = {}) {
  const tabs = await chrome.tabs.query({ url: "https://gemini.google.com/*" });

  if (tabId !== null && tabId !== undefined && tabId !== "") {
    const exact = tabs.find((t) => t.id === Number(tabId));
    if (exact) {
      return { tab: exact, tabCreated: false, isFreshChat: isFreshAppUrl(exact.url) };
    }
    throw new Error(`Gemini tab with tabId=${tabId} not found.`);
  }

  const trimmedUrl = String(tabUrl || "").trim();
  if (trimmedUrl) {
    const exactUrl = tabs.find((t) => t.url === trimmedUrl);
    if (exactUrl) {
      return { tab: exactUrl, tabCreated: false, isFreshChat: isFreshAppUrl(exactUrl.url) };
    }
    const partialUrl = tabs.find((t) => (t.url || "").includes(trimmedUrl));
    if (partialUrl) {
      return { tab: partialUrl, tabCreated: false, isFreshChat: isFreshAppUrl(partialUrl.url) };
    }
    if (autoOpen) {
      if (isValidGeminiUrl(trimmedUrl)) {
        return createAndPrepareGeminiTab(trimmedUrl, readyTimeoutMs);
      }
      throw new Error(
        `No open Gemini tab matched "${trimmedUrl}". Provide a full https://gemini.google.com/... URL to auto-open.`
      );
    }
    throw new Error(`No Gemini tab matching tabUrl="${trimmedUrl}" found.`);
  }

  if (tabs.length > 0) {
    const active = tabs.find((t) => t.active);
    const chosen = active || tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
    return { tab: chosen, tabCreated: false, isFreshChat: isFreshAppUrl(chosen.url) };
  }

  if (autoOpen) {
    const urlToOpen = isValidGeminiUrl(defaultUrl) ? defaultUrl : DEFAULT_GEMINI_URL;
    return createAndPrepareGeminiTab(urlToOpen, readyTimeoutMs);
  }

  throw new Error("No open https://gemini.google.com tab found in Chrome.");
}

async function prepareTabForInteraction(
  tab,
  { readyTimeoutMs = 25_000, requireControls = false, allowReload = true } = {}
) {
  const attempt = async (forceReload, attemptTimeoutMs) => {
    let currentTab = await chrome.tabs.get(tab.id).catch(() => tab);
    if (forceReload || currentTab.discarded || currentTab.status !== "complete") {
      if (forceReload || currentTab.discarded) {
        await chrome.tabs.reload(tab.id);
      }
      currentTab = await waitForTabComplete(tab.id, attemptTimeoutMs);
    }
    await ensureContentScript(currentTab.id);
    const readyRes = await sendMessageWithTimeout(
      currentTab.id,
      { action: "wait_ready", timeoutMs: attemptTimeoutMs, requireControls },
      attemptTimeoutMs + 3000
    );
    if (!readyRes || readyRes.ok === false) {
      throw new Error((readyRes && readyRes.error) || "Tab wait_ready failed");
    }
    return await chrome.tabs.get(currentTab.id).catch(() => currentTab);
  };

  try {
    return await attempt(false, Math.min(readyTimeoutMs, 15_000));
  } catch (firstErr) {
    const msg = String(firstErr && firstErr.message ? firstErr.message : firstErr);
    if (!allowReload || msg.includes("login required") || msg.includes("was closed")) {
      throw firstErr;
    }
    return await attempt(true, readyTimeoutMs);
  }
}

async function handleHubCommand(msg) {
  if (msg.action === "list_tabs") {
    const tabs = await listGeminiTabs();
    return { tabs };
  }

  if (msg.action === "ensure_tab") {
    const readyTimeoutMs = msg.readyTimeoutMs || 25_000;
    const resolved = await resolveOrCreateTargetTab({
      tabId: msg.tabId,
      tabUrl: msg.tabUrl,
      autoOpen: msg.autoOpen !== false,
      defaultUrl: msg.defaultUrl || DEFAULT_GEMINI_URL,
      readyTimeoutMs,
    });
    let finalTab = resolved.tab;
    if (!resolved.tabCreated) {
      finalTab = await prepareTabForInteraction(resolved.tab, {
        readyTimeoutMs,
        requireControls: false,
      });
    }
    return {
      tabId: finalTab.id,
      tabUrl: finalTab.url || "",
      tabTitle: finalTab.title || "",
      tabCreated: resolved.tabCreated,
      isFreshChat: isFreshAppUrl(finalTab.url),
    };
  }

  if (msg.action === "inspect_ui") {
    const readyTimeoutMs = msg.readyTimeoutMs || 25_000;
    const resolved = await resolveOrCreateTargetTab({
      tabId: msg.tabId,
      tabUrl: msg.tabUrl,
      autoOpen: Boolean(msg.autoOpen),
      defaultUrl: msg.defaultUrl || DEFAULT_GEMINI_URL,
      readyTimeoutMs,
    });
    const preparedTab = resolved.tabCreated
      ? resolved.tab
      : await prepareTabForInteraction(resolved.tab, {
          readyTimeoutMs,
          requireControls: false,
          allowReload: false,
        });
    const res = await sendMessageWithTimeout(
      preparedTab.id,
      { action: "inspect_ui", expandMenus: Boolean(msg.expandMenus) },
      12_000
    );
    return {
      ...res,
      tabId: preparedTab.id,
      tabUrl: preparedTab.url || "",
      tabTitle: preparedTab.title || "",
    };
  }

  if (msg.action === "read_last") {
    const readyTimeoutMs = msg.readyTimeoutMs || 25_000;
    const resolved = await resolveOrCreateTargetTab({
      tabId: msg.tabId,
      tabUrl: msg.tabUrl,
      autoOpen: Boolean(msg.autoOpen),
      defaultUrl: msg.defaultUrl || DEFAULT_GEMINI_URL,
      readyTimeoutMs,
    });
    const preparedTab = resolved.tabCreated
      ? resolved.tab
      : await prepareTabForInteraction(resolved.tab, {
          readyTimeoutMs,
          requireControls: false,
          allowReload: false,
        });
    const res = await sendMessageWithTimeout(preparedTab.id, { action: "read_last" }, 12_000);
    if (!res || res.ok === false) {
      throw new Error((res && res.error) || "Content script returned an error");
    }
    const latestTab = await chrome.tabs.get(preparedTab.id).catch(() => preparedTab);
    return {
      ...res,
      tabId: latestTab.id,
      tabUrl: latestTab.url || "",
      tabTitle: latestTab.title || "",
    };
  }

  if (msg.action === "send") {
    const readyTimeoutMs = msg.readyTimeoutMs || 25_000;
    const resolved = await resolveOrCreateTargetTab({
      tabId: msg.tabId,
      tabUrl: msg.tabUrl,
      autoOpen: msg.autoOpen !== false,
      defaultUrl: msg.defaultUrl || DEFAULT_GEMINI_URL,
      readyTimeoutMs,
    });
    const tab = resolved.tab;
    return enqueueTab(tab.id, async () => {
      const preparedTab = resolved.tabCreated
        ? tab
        : await prepareTabForInteraction(tab, {
            readyTimeoutMs,
            requireControls: false,
          });
      const sendTimeout = (msg.timeoutMs || 360_000) + 25_000;
      const res = await sendMessageWithTimeout(preparedTab.id, msg, sendTimeout);
      if (!res || res.ok === false) {
        throw new Error((res && res.error) || "Content script returned an error");
      }
      // Refresh tab URL/title because new /app chats redirect to /app/<conversationId>
      const latestTab = await chrome.tabs.get(preparedTab.id).catch(() => preparedTab);
      return {
        ...res,
        tabId: latestTab.id,
        tabUrl: latestTab.url || "",
        tabTitle: latestTab.title || "",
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
    handleHubCommand({ action: "read_last", tabId: msg.tabId, autoOpen: false })
      .then((res) => sendResponse({ ok: true, preview: (res.replyMarkdown || "").slice(0, 300) }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  return false;
});

connectWebSocket();
