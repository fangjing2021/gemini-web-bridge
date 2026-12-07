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

  function normalizeText(el) {
    if (!el) return "";
    return String(el.innerText || el.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function queryFirst(candidates, { visibleOnly = false, root = document } = {}) {
    for (const sel of candidates || []) {
      const list = root.querySelectorAll(sel);
      for (const el of list) {
        if (!visibleOnly || isVisible(el)) return el;
      }
    }
    return null;
  }

  function queryAllFirst(candidates, root = document) {
    for (const sel of candidates || []) {
      const list = Array.from(root.querySelectorAll(sel));
      if (list.length > 0) return list;
    }
    return [];
  }

  function collectAllVisible(candidates, root = document) {
    const seen = new Set();
    const out = [];
    for (const sel of candidates || []) {
      for (const el of root.querySelectorAll(sel)) {
        if (!seen.has(el) && isVisible(el)) {
          seen.add(el);
          out.push(el);
        }
      }
    }
    return out;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function dispatchClick(el) {
    if (!el) return;
    try {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    } catch {}
    for (const type of ["pointerdown", "mousedown", "mouseup"]) {
      el.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: window,
          buttons: 1,
        })
      );
    }
    el.click();
  }

  function dispatchHover(el) {
    if (!el) return;
    for (const type of ["pointerenter", "mouseenter", "pointerover", "mouseover"]) {
      el.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: window,
        })
      );
    }
  }

  function pressEscape() {
    const target = document.activeElement || document.body;
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true })
    );
    target.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true })
    );
  }

  function isLoginWallVisible(selectors) {
    if (/^https:\/\/(accounts|myaccount)\.google\.com\//.test(location.href)) return true;
    const loginEl = queryFirst(selectors.loginWall, { visibleOnly: true });
    const inputEl = queryFirst(selectors.inputBox, { visibleOnly: true });
    return Boolean(loginEl && !inputEl);
  }

  function isElementDisabled(el) {
    if (!el) return true;
    if (el.disabled) return true;
    if (el.getAttribute("aria-disabled") === "true") return true;
    const cls = String(el.className || "");
    if (/\b(disabled|mat-mdc-button-disabled|mdc-list-item--disabled)\b/i.test(cls)) return true;
    return false;
  }

  function isTransparentBg(bg) {
    if (!bg) return true;
    const s = bg.replace(/\s+/g, "").toLowerCase();
    return s === "transparent" || s === "rgba(0,0,0,0)" || s === "rgba(0,0,0,0.0)";
  }

  function findModeButtons(selectors, inputEl) {
    const inputRect = inputEl ? inputEl.getBoundingClientRect() : null;
    const allLabels = [
      ...(selectors.modeLabels?.chat || ["对话", "Chat"]),
      ...(selectors.modeLabels?.task || ["任务", "Task", "Tasks"]),
    ];
    const candidates = Array.from(document.querySelectorAll("button, [role='tab'], [role='button']"));
    const matched = [];

    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const text = normalizeText(el);
      if (!text || text.length > 20) continue;
      const isExactMode = allLabels.some((lbl) => text.toLowerCase() === lbl.toLowerCase());
      if (!isExactMode) continue;
      if (inputRect) {
        const r = el.getBoundingClientRect();
        if (r.top < inputRect.top - 30 || r.top > inputRect.bottom + 220) continue;
      }
      matched.push({ el, text });
    }

    const findFor = (labels) =>
      matched.find((m) => labels.some((lbl) => m.text.toLowerCase() === lbl.toLowerCase()))?.el || null;

    return {
      chatBtn: findFor(selectors.modeLabels?.chat || ["对话", "Chat"]),
      taskBtn: findFor(selectors.modeLabels?.task || ["任务", "Task", "Tasks"]),
      all: matched,
    };
  }

  function isModeButtonActive(targetBtn, siblingBtn) {
    if (!targetBtn) return false;
    for (const attr of ["aria-pressed", "aria-selected", "aria-checked", "data-selected"]) {
      const val = targetBtn.getAttribute(attr);
      if (val === "true") return true;
      if (val === "false" && siblingBtn && siblingBtn.getAttribute(attr) === "true") return false;
    }

    const cls = String(targetBtn.className || "");
    if (/\b(selected|active|checked|is-selected|mdc-tab--active)\b/i.test(cls)) {
      return true;
    }

    if (siblingBtn) {
      const sibCls = String(siblingBtn.className || "");
      if (/\b(selected|active|checked|is-selected|mdc-tab--active)\b/i.test(sibCls)) {
        return false;
      }
      const targetStyle = window.getComputedStyle(targetBtn);
      const sibStyle = window.getComputedStyle(siblingBtn);
      const targetTrans = isTransparentBg(targetStyle.backgroundColor);
      const sibTrans = isTransparentBg(sibStyle.backgroundColor);
      if (!targetTrans && sibTrans) return true;
      if (targetTrans && !sibTrans) return false;
      const targetWeight = Number.parseInt(targetStyle.fontWeight, 10) || 400;
      const sibWeight = Number.parseInt(sibStyle.fontWeight, 10) || 400;
      if (targetWeight > sibWeight) return true;
      if (targetWeight < sibWeight) return false;
    }

    return false;
  }

  function getKnownModelTokens(selectors) {
    const out = [];
    for (const arr of Object.values(selectors.modelKeywords || {})) {
      out.push(...arr);
    }
    return [...out, "Pro", "Flash", "Thinking", "Reasoning"];
  }

  function findModelPickerButton(selectors, inputEl) {
    const composer = inputEl ? inputEl.closest((selectors.composerRoot || ["form"]).join(",")) : null;
    const scope = composer || document;
    const inputRect = inputEl ? inputEl.getBoundingClientRect() : null;
    const knownTokens = getKnownModelTokens(selectors);

    const scoreBtn = (btn) => {
      if (!isVisible(btn)) return -1;
      const text = normalizeText(btn);
      if (!text || text.length > 50) return -1;
      let score = 0;
      if (knownTokens.some((tok) => text.toLowerCase().includes(tok.toLowerCase()))) score += 10;
      const hasPopup = btn.getAttribute("aria-haspopup");
      if (hasPopup === "menu" || hasPopup === "listbox") score += 6;
      const testId = btn.getAttribute("data-test-id") || "";
      if (/model|bard-mode/i.test(testId)) score += 8;
      if (inputRect) {
        const r = btn.getBoundingClientRect();
        if (Math.abs(r.top - inputRect.top) < 120 && r.left >= inputRect.left) score += 4;
      }
      return score;
    };

    const candidates = new Set([
      ...collectAllVisible(selectors.modelPickerTriggers, scope),
      ...Array.from(scope.querySelectorAll("button")).filter((b) => isVisible(b)),
    ]);

    let bestBtn = null;
    let bestScore = 0;
    for (const btn of candidates) {
      const s = scoreBtn(btn);
      if (s > bestScore) {
        bestScore = s;
        bestBtn = btn;
      }
    }

    if (!bestBtn && scope !== document) {
      for (const btn of collectAllVisible(selectors.modelPickerTriggers, document)) {
        const s = scoreBtn(btn);
        if (s > bestScore) {
          bestScore = s;
          bestBtn = btn;
        }
      }
    }
    return bestBtn;
  }

  function textMatchesKeywords(text, keywords) {
    const norm = String(text || "").toLowerCase();
    return (keywords || []).some((kw) => norm.includes(String(kw).toLowerCase()));
  }

  function matchesThinkingLabel(text, levelKey, selectors) {
    const labels = selectors.thinkingLabels?.[levelKey] || [levelKey];
    const norm = String(text || "").trim().toLowerCase();
    const lines = String(text || "")
      .split(/\r?\n/)
      .map((l) => l.trim().toLowerCase())
      .filter(Boolean);
    return labels.some((lbl) => {
      const target = lbl.toLowerCase();
      if (norm === target) return true;
      if (lines.includes(target)) return true;
      // E.g. button text "Neon 高" or "4 Neon High"
      if (/[a-z]/i.test(target)) {
        return new RegExp(`\\b${target}\\b`, "i").test(norm);
      }
      return norm.includes(target);
    });
  }

  function getVisibleOverlays(selectors) {
    return collectAllVisible(selectors.menuOverlays, document);
  }

  async function waitForNewOverlay(selectors, existingSet, timeoutMs = 2500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const current = getVisibleOverlays(selectors);
      const fresh = current.filter((el) => !existingSet.has(el));
      if (fresh.length > 0) return fresh[fresh.length - 1];
      if (existingSet.size === 0 && current.length > 0) return current[current.length - 1];
      await sleep(80);
    }
    return null;
  }

  function getMenuItemsInPanel(panel, selectors) {
    if (!panel) return [];
    const seen = new Set();
    const items = [];
    for (const sel of selectors.menuItems || ["[role='menuitem']", "[role='option']", "button"]) {
      for (const el of panel.querySelectorAll(sel)) {
        if (!seen.has(el) && isVisible(el)) {
          seen.add(el);
          items.push(el);
        }
      }
    }
    return items;
  }

  async function closeAllOverlays(selectors) {
    if (getVisibleOverlays(selectors).length === 0) return;
    pressEscape();
    await sleep(250);
    if (getVisibleOverlays(selectors).length > 0) {
      pressEscape();
      await sleep(200);
    }
  }

  async function ensureUiConfiguration(selectors, { chatMode, model, thinkingLevel, strictConfig }) {
    const mode = String(chatMode || "keep").toLowerCase();
    const targetModel = String(model || "keep").toLowerCase();
    const targetThinking = String(thinkingLevel || "keep").toLowerCase();
    const strict = strictConfig !== false;

    const observedMenuItems = [];
    const warnings = [];
    let actualMode = "unknown";
    let thinkingUnavailable = false;

    // Stage 1: Switch chat/task mode BEFORE touching model/input
    let inputEl = queryFirst(selectors.inputBox, { visibleOnly: true });
    const hasHistory = queryAllFirst(selectors.responseContainers).length > 0;
    if (mode !== "keep") {
      const { chatBtn, taskBtn } = findModeButtons(selectors, inputEl);
      const targetBtn = mode === "task" ? taskBtn : chatBtn;
      const siblingBtn = mode === "task" ? chatBtn : taskBtn;

      if (!targetBtn) {
        if (hasHistory && !chatBtn && !taskBtn) {
          actualMode = "locked_existing";
          warnings.push("mode_locked_in_existing_chat");
        } else if (strict) {
          throw new Error(`Strict UI config failed: mode button '${mode}' not found below input box.`);
        }
      } else {
        if (!isModeButtonActive(targetBtn, siblingBtn)) {
          dispatchClick(targetBtn);
          const deadline = Date.now() + 2500;
          while (Date.now() < deadline) {
            await sleep(120);
            const refreshed = findModeButtons(selectors, queryFirst(selectors.inputBox, { visibleOnly: true }));
            const curTarget = mode === "task" ? refreshed.taskBtn : refreshed.chatBtn;
            const curSib = mode === "task" ? refreshed.chatBtn : refreshed.taskBtn;
            if (isModeButtonActive(curTarget, curSib)) break;
          }
          await sleep(250);
        }
        const checkBtns = findModeButtons(selectors, queryFirst(selectors.inputBox, { visibleOnly: true }));
        const finalTarget = mode === "task" ? checkBtns.taskBtn : checkBtns.chatBtn;
        const finalSib = mode === "task" ? checkBtns.chatBtn : checkBtns.taskBtn;
        actualMode = isModeButtonActive(finalTarget, finalSib) ? mode : mode === "task" ? "chat" : "task";

        if (strict && actualMode !== mode) {
          throw new Error(
            `Strict UI config failed: expected chat_mode='${mode}', actual='${actualMode}'.`
          );
        }
      }
    }

    inputEl = queryFirst(selectors.inputBox, { visibleOnly: true });
    let modelBtn = findModelPickerButton(selectors, inputEl);
    let currentBtnText = normalizeText(modelBtn);

    const modelKeywords = selectors.modelKeywords?.[targetModel] || [targetModel];
    const autoKeywords = selectors.modelKeywords?.auto || ["自动", "Auto"];
    const isCurrentAuto = targetModel === "keep" && textMatchesKeywords(currentBtnText, autoKeywords);
    const needModelSwitch = targetModel !== "keep" && !textMatchesKeywords(currentBtnText, modelKeywords);
    const needThinkingSwitch =
      targetThinking !== "keep" &&
      targetModel !== "auto" &&
      !isCurrentAuto &&
      !matchesThinkingLabel(currentBtnText, targetThinking, selectors);

    // Fast path: already in target state -> zero menu clicks
    if (!needModelSwitch && !needThinkingSwitch) {
      return {
        chatMode: actualMode === "unknown" ? mode : actualMode,
        modelLabel: currentBtnText,
        warnings,
      };
    }

    if (!modelBtn) {
      if (strict) {
        throw new Error(
          `Strict UI config failed: model picker button not found (expected model='${targetModel}', thinking='${targetThinking}').`
        );
      }
      return { chatMode: actualMode, modelLabel: currentBtnText, warnings };
    }

    // Stage 3: Select model in primary overlay panel1
    if (needModelSwitch) {
      const existingOverlays = new Set(getVisibleOverlays(selectors));
      dispatchClick(modelBtn);
      const panel1 = await waitForNewOverlay(selectors, existingOverlays, 2500);
      if (!panel1) {
        await closeAllOverlays(selectors);
        if (strict) {
          throw new Error(`Strict UI config failed: model menu did not open (button='${currentBtnText}').`);
        }
        return { chatMode: actualMode, modelLabel: currentBtnText, warnings };
      }

      const items1 = getMenuItemsInPanel(panel1, selectors);
      observedMenuItems.push(...items1.map((i) => normalizeText(i)));
      const targetItem = items1.find((i) => textMatchesKeywords(normalizeText(i), modelKeywords));
      if (!targetItem) {
        await closeAllOverlays(selectors);
        if (strict) {
          throw new Error(
            `Strict UI config failed: model '${targetModel}' not found in menu. Observed items: ${JSON.stringify(observedMenuItems)}`
          );
        }
      } else if (isElementDisabled(targetItem)) {
        await closeAllOverlays(selectors);
        throw new Error(`Target model '${targetModel}' is disabled/locked in Gemini Web menu ('${normalizeText(targetItem)}').`);
      } else {
        dispatchClick(targetItem);
        await sleep(350);
      }

      modelBtn = findModelPickerButton(selectors, queryFirst(selectors.inputBox, { visibleOnly: true }));
      currentBtnText = normalizeText(modelBtn);
    }

    // Stage 4: Select thinking level in secondary submenu panel2
    const stillAutoNow = targetModel === "keep" && textMatchesKeywords(currentBtnText, autoKeywords);
    const stillNeedThinking =
      targetThinking !== "keep" &&
      targetModel !== "auto" &&
      !stillAutoNow &&
      !matchesThinkingLabel(currentBtnText, targetThinking, selectors);

    if (stillNeedThinking) {
      let openOverlays = getVisibleOverlays(selectors);
      let panel1 = openOverlays[0] || null;
      if (!panel1) {
        const existing = new Set(openOverlays);
        dispatchClick(modelBtn);
        panel1 = await waitForNewOverlay(selectors, existing, 2500);
      }

      if (panel1) {
        const items1 = getMenuItemsInPanel(panel1, selectors);
        const subLabels = selectors.thinkingTriggerLabels || ["思考等级", "Thinking level"];
        const subTrigger = items1.find((i) => textMatchesKeywords(normalizeText(i), subLabels));

        if (!subTrigger) {
          await closeAllOverlays(selectors);
          thinkingUnavailable = true;
          warnings.push("thinking_level_unavailable_for_model");
        } else {
          const beforeSub = new Set(getVisibleOverlays(selectors));
          dispatchHover(subTrigger);
          let panel2 = await waitForNewOverlay(selectors, beforeSub, 450);
          if (!panel2) {
            dispatchClick(subTrigger);
            panel2 = await waitForNewOverlay(selectors, beforeSub, 2000);
          }

          if (!panel2) {
            // Some UI builds replace panel1 content in-place instead of opening a second overlay
            panel2 = panel1;
          }

          const items2 = getMenuItemsInPanel(panel2, selectors);
          const levelItemsText = items2.map((i) => normalizeText(i));
          observedMenuItems.push(...levelItemsText);

          const levelItem = items2.find((i) => {
            const firstLine = String(i.innerText || i.textContent || "")
              .split(/\r?\n/)[0]
              .trim()
              .toLowerCase();
            const labels = (selectors.thinkingLabels?.[targetThinking] || [targetThinking]).map((l) =>
              l.toLowerCase()
            );
            return labels.includes(firstLine) || labels.includes(normalizeText(i).toLowerCase());
          });

          if (!levelItem) {
            await closeAllOverlays(selectors);
            if (strict) {
              throw new Error(
                `Strict UI config failed: thinking level '${targetThinking}' not found. Observed submenu items: ${JSON.stringify(levelItemsText)}`
              );
            }
          } else if (isElementDisabled(levelItem)) {
            await closeAllOverlays(selectors);
            throw new Error(`Thinking level '${targetThinking}' is disabled ('${normalizeText(levelItem)}').`);
          } else {
            dispatchClick(levelItem);
            await sleep(400);
          }
        }
      }
    }

    await closeAllOverlays(selectors);

    // Stage 5: Post-verify final button state
    const verifyDeadline = Date.now() + 2000;
    while (Date.now() < verifyDeadline) {
      modelBtn = findModelPickerButton(selectors, queryFirst(selectors.inputBox, { visibleOnly: true }));
      currentBtnText = normalizeText(modelBtn);
      const modelOk = targetModel === "keep" || textMatchesKeywords(currentBtnText, modelKeywords);
      const thinkingOk =
        thinkingUnavailable ||
        targetThinking === "keep" ||
        targetModel === "auto" ||
        stillAutoNow ||
        matchesThinkingLabel(currentBtnText, targetThinking, selectors);
      if (modelOk && thinkingOk) break;
      await sleep(150);
    }

    const finalModelOk = targetModel === "keep" || textMatchesKeywords(currentBtnText, modelKeywords);
    const finalThinkingOk =
      thinkingUnavailable ||
      targetThinking === "keep" ||
      targetModel === "auto" ||
      stillAutoNow ||
      matchesThinkingLabel(currentBtnText, targetThinking, selectors);

    if (strict && (!finalModelOk || !finalThinkingOk)) {
      throw new Error(
        JSON.stringify({
          error: "Strict UI config post-verification failed",
          expected: { chatMode: mode, model: targetModel, thinkingLevel: targetThinking },
          actualMode,
          actualModelButtonText: currentBtnText,
          observedMenuItems,
        })
      );
    }

    return {
      chatMode: actualMode === "unknown" ? mode : actualMode,
      modelLabel: currentBtnText,
      warnings,
    };
  }

  function getResponseContentNode(container, selectors) {
    if (!container) return null;
    const thoughtSel = (selectors.thoughtContainers || []).join(",");
    const markdownCandidates = Array.from(container.querySelectorAll(".markdown"));
    if (markdownCandidates.length > 0) {
      const nonThought = thoughtSel
        ? markdownCandidates.filter((el) => !el.closest(thoughtSel))
        : markdownCandidates;
      if (nonThought.length > 0) {
        return nonThought[nonThought.length - 1];
      }
      return markdownCandidates[markdownCandidates.length - 1];
    }

    for (const sel of selectors.responseContent || []) {
      const list = Array.from(container.querySelectorAll(sel));
      if (list.length > 0) {
        return list[list.length - 1];
      }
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

  function placeCaretAtEnd(el) {
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
  }

  async function setInputText(inputEl, text, selectors) {
    const str = String(text || "");
    inputEl.focus();

    // Clear existing text first so repeated/retried calls never append onto stale text
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(inputEl);
    sel.removeAllRanges();
    sel.addRange(range);
    try {
      document.execCommand("delete", false);
    } catch {}
    if ((inputEl.innerText || "").trim().length > 0) {
      inputEl.replaceChildren();
    }

    if (!str) return;

    // Stage 1: Native-like ClipboardEvent("paste") so Quill's own Clipboard module syncs Angular
    let pastedWorked = false;
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", str);
      const pasteEvt = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      inputEl.dispatchEvent(pasteEvt);
      await sleep(60);
      pastedWorked = (inputEl.innerText || "").trim().length > 0;
    } catch {
      pastedWorked = false;
    }

    // Stage 2: execCommand (<= 4000 chars) or DocumentFragment bulk replacement
    if (!pastedWorked) {
      let execWorked = false;
      if (str.length <= 4000) {
        inputEl.focus();
        try {
          execWorked = document.execCommand("insertText", false, str);
        } catch {
          execWorked = false;
        }
        if (execWorked) {
          await sleep(40);
          execWorked = (inputEl.innerText || "").trim().length > 0;
        }
      }

      if (!execWorked) {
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
    }

    // Stage 3: Force-wake Quill/Angular dirty-checking if ql-blank lingers or Send stays disabled
    await sleep(120);
    const sendBtn = queryFirst(selectors.sendButton, { visibleOnly: true });
    if (
      (inputEl.innerText || "").trim().length > 0 &&
      (inputEl.classList.contains("ql-blank") || !sendBtn || isElementDisabled(sendBtn))
    ) {
      inputEl.classList.remove("ql-blank");
      inputEl.focus();
      placeCaretAtEnd(inputEl);
      try {
        document.execCommand("insertText", false, " ");
        document.execCommand("delete", false);
      } catch {}
      inputEl.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          inputType: "insertText",
          data: " ",
        })
      );
      inputEl.dispatchEvent(new Event("change", { bubbles: true }));
      inputEl.dispatchEvent(new KeyboardEvent("keyup", { key: " ", bubbles: true }));
    }
  }

  async function clickSendButton(selectors) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const btn = queryFirst(selectors.sendButton, { visibleOnly: true });
      if (btn && !isElementDisabled(btn)) {
        btn.click();
        return;
      }
      await sleep(150);
    }

    const composer = queryFirst(selectors.composerRoot, { visibleOnly: true }) || document.body;
    const inputEl = queryFirst(selectors.inputBox, { visibleOnly: true });
    const rawSendBtn = queryFirst(selectors.sendButton, { visibleOnly: false });
    const stopVisible = Boolean(queryFirst(selectors.stopButton, { visibleOnly: true }));
    const dialogs = Array.from(document.querySelectorAll("[role='dialog'], mat-dialog-container"))
      .filter(isVisible)
      .map((d) => normalizeText(d).slice(0, 120))
      .filter(Boolean);
    const composerButtons = Array.from(composer.querySelectorAll("button"))
      .filter(isVisible)
      .map((b) => ({
        label: b.getAttribute("aria-label") || normalizeText(b),
        disabled: isElementDisabled(b),
        cls: String(b.className || "").slice(0, 40),
      }))
      .slice(0, 8);

    throw new Error(
      `Send button not found or remained disabled (` +
        `inputLen=${(inputEl?.innerText || "").trim().length}, ` +
        `hasQlBlank=${Boolean(inputEl?.classList.contains("ql-blank"))}, ` +
        `rawBtnFound=${Boolean(rawSendBtn)}, ` +
        `rawBtnVisible=${Boolean(rawSendBtn && isVisible(rawSendBtn))}, ` +
        `rawBtnDisabled=${Boolean(rawSendBtn && isElementDisabled(rawSendBtn))}, ` +
        `stopVisible=${stopVisible}, ` +
        `loginWall=${isLoginWallVisible(selectors)}, ` +
        `dialogs=${JSON.stringify(dialogs)}, ` +
        `composerButtons=${JSON.stringify(composerButtons)})`
    );
  }

  function hasActionBar(container, selectors) {
    if (!container) return false;
    for (const sel of selectors.actionBar || []) {
      const el = container.querySelector(sel) || (container.parentElement && container.parentElement.querySelector(sel));
      if (el && isVisible(el)) return true;
    }
    return false;
  }

  function inspectBusyState(selectors, latestContainer) {
    const composer = queryFirst(selectors.composerRoot, { visibleOnly: true }) || document;
    const stopBtn =
      queryFirst(selectors.stopButton, { visibleOnly: true, root: composer }) ||
      queryFirst(selectors.stopButton, { visibleOnly: true });
    if (stopBtn) {
      return { strongBusy: true, weakBusy: false, matchedSelector: "stopButton" };
    }
    if (latestContainer) {
      for (const sel of selectors.busyIndicators || []) {
        const el = queryFirst([sel], { visibleOnly: true, root: latestContainer });
        if (el) {
          return {
            strongBusy: false,
            weakBusy: true,
            matchedSelector: `${sel} (${el.tagName}.${String(el.className || "").slice(0, 30)})`,
          };
        }
      }
    }
    return { strongBusy: false, weakBusy: false, matchedSelector: "" };
  }

  function waitForResponseComplete(selectors, prevCount, prevLastText, timeoutMs, { isTaskMode = false } = {}) {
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

        const busy = inspectBusyState(selectors, latest.container);
        if (busy.strongBusy) {
          lastChangeAt = Date.now();
          scheduleRecheck(1000);
          return;
        }

        const stableMs = Date.now() - lastChangeAt;
        const actionVisible = hasActionBar(latest.container, selectors);
        let requiredStableMs;
        if (busy.weakBusy && !actionVisible) {
          requiredStableMs = isTaskMode ? 12000 : 6000;
        } else if (isTaskMode) {
          requiredStableMs = actionVisible ? 2000 : 10000;
        } else {
          requiredStableMs = actionVisible ? 1500 : 2000;
        }

        if (stableMs >= requiredStableMs && latest.text.length > 0) {
          settled = true;
          cleanup();
          const md = globalThis.GeminiMarkdown
            ? globalThis.GeminiMarkdown.domToMarkdown(latest.contentNode)
            : latest.text;
          resolve(md || latest.text);
        } else {
          scheduleRecheck(Math.max(250, requiredStableMs - stableMs + 50));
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
        const latest = getLatestResponse(selectors);
        const busy = inspectBusyState(selectors, latest.container);
        const actionVisible = hasActionBar(latest.container, selectors);
        const visibleButtons = latest.container
          ? Array.from(latest.container.querySelectorAll("button"))
              .filter(isVisible)
              .map((b) => normalizeText(b) || b.getAttribute("aria-label") || "")
              .filter(Boolean)
              .slice(0, 8)
          : [];
        reject(
          new Error(
            `Timed out waiting for Gemini Web response (${timeoutMs} ms; sawNew=${sawNewResponse}, lastLen=${lastObservedText.length}, strongBusy=${busy.strongBusy}, weakBusy=${busy.weakBusy}, matchedBusySelector=${JSON.stringify(busy.matchedSelector)}, actionVisible=${actionVisible}, lastContainer=${latest.container ? latest.container.tagName : "none"}, visibleButtons=${JSON.stringify(visibleButtons)}, preview=${JSON.stringify(latest.text.slice(0, 120))})`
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

  async function handleWaitReady(msg) {
    const selectors = await getSelectors();
    const timeoutMs = msg.timeoutMs || 25000;
    const deadline = Date.now() + timeoutMs;
    let inputSeenAt = 0;

    while (Date.now() < deadline) {
      if (isLoginWallVisible(selectors)) {
        throw new Error("Google login required in Chrome for Gemini Web.");
      }
      const inputEl = queryFirst(selectors.inputBox, { visibleOnly: true });
      if (inputEl && !isElementDisabled(inputEl)) {
        if (!inputSeenAt) inputSeenAt = Date.now();

        if (msg.requireControls) {
          const hasHistory = queryAllFirst(selectors.responseContainers).length > 0;
          const { chatBtn, taskBtn } = findModeButtons(selectors, inputEl);
          const modelBtn = findModelPickerButton(selectors, inputEl);
          const controlsReady = hasHistory ? Boolean(modelBtn) : Boolean((chatBtn || taskBtn) && modelBtn);
          if (controlsReady) {
            await sleep(200);
            return { ok: true, ready: true, hasControls: true, hasHistory };
          }
          if (Date.now() - inputSeenAt < 3000) {
            await sleep(200);
            continue;
          }
        }
        await sleep(200);
        return { ok: true, ready: true, hasControls: false };
      }
      await sleep(250);
    }
    throw new Error(`Timed out waiting for Gemini input box to become ready (${timeoutMs} ms).`);
  }

  async function handleInspectUi(msg) {
    const selectors = await getSelectors();
    const inputEl = queryFirst(selectors.inputBox, { visibleOnly: true });
    const inputRect = inputEl ? inputEl.getBoundingClientRect() : null;
    const { chatBtn, taskBtn, all } = findModeButtons(selectors, inputEl);
    const modelBtn = findModelPickerButton(selectors, inputEl);

    const report = {
      ok: true,
      url: location.href,
      hasInputBox: Boolean(inputEl),
      inputRect: inputRect
        ? { top: Math.round(inputRect.top), bottom: Math.round(inputRect.bottom), left: Math.round(inputRect.left) }
        : null,
      modeButtons: {
        chat: chatBtn
          ? {
              text: normalizeText(chatBtn),
              tag: chatBtn.tagName,
              role: chatBtn.getAttribute("role"),
              ariaPressed: chatBtn.getAttribute("aria-pressed"),
              ariaSelected: chatBtn.getAttribute("aria-selected"),
              bg: window.getComputedStyle(chatBtn).backgroundColor,
              active: isModeButtonActive(chatBtn, taskBtn),
            }
          : null,
        task: taskBtn
          ? {
              text: normalizeText(taskBtn),
              tag: taskBtn.tagName,
              role: taskBtn.getAttribute("role"),
              ariaPressed: taskBtn.getAttribute("aria-pressed"),
              ariaSelected: taskBtn.getAttribute("aria-selected"),
              bg: window.getComputedStyle(taskBtn).backgroundColor,
              active: isModeButtonActive(taskBtn, chatBtn),
            }
          : null,
        matchedCount: all.length,
      },
      modelButton: modelBtn
        ? {
            text: normalizeText(modelBtn),
            tag: modelBtn.tagName,
            ariaHaspopup: modelBtn.getAttribute("aria-haspopup"),
            testId: modelBtn.getAttribute("data-test-id"),
            outerHTML: modelBtn.outerHTML.slice(0, 300),
          }
        : null,
      primaryMenuItems: [],
      thinkingMenuItems: [],
    };

    if (msg.expandMenus && modelBtn) {
      const existing = new Set(getVisibleOverlays(selectors));
      dispatchClick(modelBtn);
      const panel1 = await waitForNewOverlay(selectors, existing, 2500);
      if (panel1) {
        const items1 = getMenuItemsInPanel(panel1, selectors);
        report.primaryMenuItems = items1.map((i) => normalizeText(i));
        const subTrigger = items1.find((i) =>
          textMatchesKeywords(normalizeText(i), selectors.thinkingTriggerLabels || ["思考等级", "Thinking level"])
        );
        if (subTrigger) {
          const beforeSub = new Set(getVisibleOverlays(selectors));
          dispatchHover(subTrigger);
          let panel2 = await waitForNewOverlay(selectors, beforeSub, 450);
          if (!panel2) {
            dispatchClick(subTrigger);
            panel2 = await waitForNewOverlay(selectors, beforeSub, 2000);
          }
          if (panel2) {
            report.thinkingMenuItems = getMenuItemsInPanel(panel2, selectors).map((i) => normalizeText(i));
          }
        }
      }
      await closeAllOverlays(selectors);
    }

    return report;
  }

  async function handleSend(msg) {
    const selectors = await getSelectors();

    if (isLoginWallVisible(selectors)) {
      throw new Error("Google login required in Chrome for Gemini Web.");
    }

    if (msg.newChat) {
      const newBtn = queryFirst(selectors.newChatButton, { visibleOnly: true });
      if (newBtn) {
        newBtn.click();
        await waitForNewChatReady(selectors);
      }
    }

    const inputCheck = queryFirst(selectors.inputBox, { visibleOnly: true });
    if (!inputCheck) {
      throw new Error("Gemini input box not found. Make sure you are on a chat page and logged in.");
    }

    // Configure mode + model + thinking level BEFORE uploading attachments or typing text
    const uiConfig = await ensureUiConfiguration(selectors, {
      chatMode: msg.chatMode,
      model: msg.model,
      thinkingLevel: msg.thinkingLevel,
      strictConfig: msg.strictConfig,
    });

    // Re-query inputEl in case mode switching rebuilt the editor DOM node
    const inputEl = queryFirst(selectors.inputBox, { visibleOnly: true });
    if (!inputEl) {
      throw new Error("Gemini input box disappeared after mode/model switch.");
    }

    const before = getLatestResponse(selectors);
    await uploadAttachments(msg.attachments || [], selectors);
    await setInputText(inputEl, msg.message || "", selectors);
    await sleep(450);
    await clickSendButton(selectors);

    const isTaskMode = String(uiConfig.chatMode || msg.chatMode || "").toLowerCase() === "task";
    const replyMarkdown = await waitForResponseComplete(
      selectors,
      before.count,
      before.text,
      msg.timeoutMs || 360000,
      { isTaskMode }
    );

    return {
      ok: true,
      replyMarkdown,
      chatMode: uiConfig.chatMode,
      modelLabel: uiConfig.modelLabel,
      uiWarnings: uiConfig.warnings || [],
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

    if (msg.action === "wait_ready") {
      handleWaitReady(msg)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true;
    }

    if (msg.action === "inspect_ui") {
      handleInspectUi(msg)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
      return true;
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
