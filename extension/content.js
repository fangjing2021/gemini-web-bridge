(function () {
  if (globalThis.__GEMINI_WEB_BRIDGE_LOADED__) return;
  globalThis.__GEMINI_WEB_BRIDGE_LOADED__ = true;

  let cachedSelectors = null;

  async function getSelectors() {
    if (cachedSelectors) return cachedSelectors;
    const url = chrome.runtime.getURL("selectors.json");
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to load selectors.json (${res.status})`);
    cachedSelectors = await res.json();
    return cachedSelectors;
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (typeof el.checkVisibility === "function") {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
        return false;
      }
    } else {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function queryFirst(candidates, { visibleOnly = false } = {}) {
    for (const sel of candidates || []) {
      const list = document.querySelectorAll(sel);
      for (const el of list) {
        if (!visibleOnly || isVisible(el)) return el;
      }
    }
    return null;
  }

  function queryAllFirst(candidates) {
    for (const sel of candidates || []) {
      const list = Array.from(document.querySelectorAll(sel));
      if (list.length > 0) return list;
    }
    return [];
  }

  function getResponseContentNode(container, selectors) {
    if (!container) return null;
    for (const sel of selectors.responseContent || []) {
      const found = container.querySelector(sel);
      if (found) return found;
    }
    return container;
  }

  function getLatestResponse(selectors) {
    const containers = queryAllFirst(selectors.responseContainers);
    if (containers.length === 0) return { count: 0, container: null, contentNode: null, text: "" };
    const container = containers[containers.length - 1];
    const contentNode = getResponseContentNode(container, selectors);
    const text = (contentNode ? contentNode.innerText || contentNode.textContent : "") || "";
    return { count: containers.length, container, contentNode, text: text.trim() };
  }

  function base64ToFile(att) {
    const bin = atob(att.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new File([bytes], att.name, { type: att.mimeType || "application/octet-stream" });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function countAttachmentPreviews(selectors) {
    let total = 0;
    for (const sel of selectors.attachmentPreview || []) {
      total += document.querySelectorAll(sel).length;
    }
    return total;
  }

  function inputAcceptsAttachments(fileInput, attachments) {
    if (!fileInput) return false;
    const accept = (fileInput.getAttribute("accept") || "").trim().toLowerCase();
    if (!accept) return true;
    if (accept === "*/*" || accept === "*") return true;
    const hasNonImage = attachments.some((a) => !String(a.mimeType || "").startsWith("image/"));
    if (hasNonImage && accept.includes("image/") && !accept.includes("text/") && !accept.includes("*/*")) {
      return false;
    }
    return true;
  }

  async function uploadAttachments(attachments, selectors) {
    if (!attachments || attachments.length === 0) return;

    const dt = new DataTransfer();
    for (const att of attachments) {
      dt.items.add(base64ToFile(att));
    }

    const beforePreviews = countAttachmentPreviews(selectors);

    const fileInput = queryFirst(selectors.fileInput, { visibleOnly: false });
    let usedFileInput = false;
    if (fileInput && inputAcceptsAttachments(fileInput, attachments)) {
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event("input", { bubbles: true }));
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      usedFileInput = true;
      await sleep(1000);
    }

    // Fallback to drag-and-drop if fileInput was missing/incompatible or produced no preview yet
    if (!usedFileInput || countAttachmentPreviews(selectors) <= beforePreviews) {
      const dropZone = queryFirst(selectors.dropZone, { visibleOnly: true }) || document.body;
      for (const type of ["dragenter", "dragover", "drop"]) {
        const evt = new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
        });
        dropZone.dispatchEvent(evt);
      }
      await sleep(1200);
    }

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (countAttachmentPreviews(selectors) > beforePreviews) {
        await sleep(600);
        return;
      }
      await sleep(200);
    }
  }

  function setInputText(inputEl, text) {
    const str = String(text || "");
    inputEl.focus();

    // For short single-line prompts, execCommand integrates cleanly with selection.
    // For large or multi-line text, execCommand freezes Quill line-by-line; use single DocumentFragment replacement instead.
    if (str.length <= 500 && !str.includes("\n")) {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(inputEl);
      sel.removeAllRanges();
      sel.addRange(range);

      let inserted = false;
      try {
        inserted = document.execCommand("insertText", false, str);
      } catch {
        inserted = false;
      }
      if (inserted) return;
    }

    const frag = document.createDocumentFragment();
    const lines = str.split(/\r?\n/);
    for (const line of lines) {
      const p = document.createElement("p");
      if (line) {
        p.textContent = line;
      } else {
        p.appendChild(document.createElement("br"));
      }
      frag.appendChild(p);
    }
    inputEl.replaceChildren(frag);

    inputEl.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertFromPaste",
        data: null,
      })
    );
    inputEl.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function clickSendButton(selectors) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const btn = queryFirst(selectors.sendButton, { visibleOnly: true });
      if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
        btn.click();
        return;
      }
      await sleep(150);
    }
    throw new Error("Send button not found or remained disabled");
  }

  function hasActionBar(container, selectors) {
    if (!container) return false;
    for (const sel of selectors.actionBar || []) {
      const el = container.querySelector(sel) || (container.parentElement && container.parentElement.querySelector(sel));
      if (el && isVisible(el)) return true;
    }
    return false;
  }

  function waitForResponseComplete(selectors, prevCount, prevLastText, timeoutMs) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let lastObservedText = "";
      let lastChangeAt = Date.now();
      let sawNewResponse = false;
      let throttleTimer = null;
      let recheckTimer = null;

      const cleanup = () => {
        observer.disconnect();
        clearInterval(pollTimer);
        clearTimeout(overallTimer);
        if (throttleTimer) clearTimeout(throttleTimer);
        if (recheckTimer) clearTimeout(recheckTimer);
      };

      const scheduleRecheck = (delayMs) => {
        if (settled) return;
        if (recheckTimer) clearTimeout(recheckTimer);
        recheckTimer = setTimeout(() => {
          recheckTimer = null;
          check();
        }, delayMs);
      };

      const check = () => {
        if (settled) return;
        const latest = getLatestResponse(selectors);

        if (latest.count > prevCount || (prevCount === 0 && latest.count > 0)) {
          if (latest.text.length > 0) {
            sawNewResponse = true;
          }
        } else if (latest.count === prevCount && latest.text && latest.text !== prevLastText) {
          sawNewResponse = true;
        }

        if (!sawNewResponse) return;

        if (latest.text !== lastObservedText) {
          lastObservedText = latest.text;
          lastChangeAt = Date.now();
          scheduleRecheck(1600);
          return;
        }

        const stopBtn = queryFirst(selectors.stopButton, { visibleOnly: true });
        if (stopBtn) {
          lastChangeAt = Date.now();
          scheduleRecheck(800);
          return;
        }

        const stableMs = Date.now() - lastChangeAt;
        const actionVisible = hasActionBar(latest.container, selectors);
        const requiredStableMs = actionVisible ? 1500 : 2000;

        if (stableMs >= requiredStableMs && latest.text.length > 0) {
          settled = true;
          cleanup();
          const md = globalThis.GeminiMarkdown
            ? globalThis.GeminiMarkdown.domToMarkdown(latest.contentNode)
            : latest.text;
          resolve(md || latest.text);
        } else {
          scheduleRecheck(Math.max(200, requiredStableMs - stableMs + 50));
        }
      };

      const scheduleCheck = () => {
        if (settled || throttleTimer) return;
        throttleTimer = setTimeout(() => {
          throttleTimer = null;
          check();
        }, 200);
      };

      const observeRoot = document.querySelector("main") || document.body;
      const observer = new MutationObserver(scheduleCheck);
      observer.observe(observeRoot, {
        childList: true,
        subtree: true,
        characterData: true,
      });

      const pollTimer = setInterval(check, 500);
      const overallTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        const stopVisible = Boolean(queryFirst(selectors.stopButton, { visibleOnly: true }));
        reject(
          new Error(
            `Timed out waiting for Gemini Web response (${timeoutMs} ms; sawNew=${sawNewResponse}, lastLen=${lastObservedText.length}, stopVisible=${stopVisible})`
          )
        );
      }, timeoutMs);
    });
  }

  async function waitForNewChatReady(selectors) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const containers = queryAllFirst(selectors.responseContainers);
      const inputEl = queryFirst(selectors.inputBox, { visibleOnly: true });
      if (containers.length === 0 && inputEl) return;
      await sleep(200);
    }
  }

  async function handleSend(msg) {
    const selectors = await getSelectors();

    if (msg.newChat) {
      const newBtn = queryFirst(selectors.newChatButton, { visibleOnly: true });
      if (newBtn) {
        newBtn.click();
        await waitForNewChatReady(selectors);
      }
    }

    const inputEl = queryFirst(selectors.inputBox, { visibleOnly: true });
    if (!inputEl) {
      throw new Error("Gemini input box not found. Make sure you are on a chat page and logged in.");
    }

    const before = getLatestResponse(selectors);
    await uploadAttachments(msg.attachments || [], selectors);
    setInputText(inputEl, msg.message || "");
    await sleep(600);
    await clickSendButton(selectors);

    const replyMarkdown = await waitForResponseComplete(
      selectors,
      before.count,
      before.text,
      msg.timeoutMs || 240000
    );

    return {
      ok: true,
      replyMarkdown,
    };
  }

  async function handleReadLast() {
    const selectors = await getSelectors();
    const latest = getLatestResponse(selectors);
    if (!latest.contentNode || !latest.text) {
      throw new Error("No Gemini response found on this page.");
    }
    const md = globalThis.GeminiMarkdown
      ? globalThis.GeminiMarkdown.domToMarkdown(latest.contentNode)
      : latest.text;
    return {
      ok: true,
      replyMarkdown: md || latest.text,
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.action) return false;

    if (msg.action === "ping") {
      sendResponse({ ok: true, loaded: true });
      return false;
    }

    if (msg.action === "send") {
      handleSend(msg)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true;
    }

    if (msg.action === "read_last") {
      handleReadLast()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true;
    }

    return false;
  });
})();
