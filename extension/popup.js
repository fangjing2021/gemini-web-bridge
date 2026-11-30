const statusBadge = document.getElementById("statusBadge");
const statusText = document.getElementById("statusText");
const tabsList = document.getElementById("tabsList");
const reconnectBtn = document.getElementById("reconnectBtn");
const testReadBtn = document.getElementById("testReadBtn");
const outputBox = document.getElementById("outputBox");

let firstTabId = null;

function renderStatus(res) {
  if (res && res.connected) {
    statusBadge.className = "badge ok";
    statusText.textContent = "已连接 Hub";
  } else {
    statusBadge.className = "badge err";
    statusText.textContent = "未连接";
  }

  tabsList.innerHTML = "";
  const tabs = (res && res.tabs) || [];
  firstTabId = tabs.length > 0 ? tabs[0].tabId : null;

  if (tabs.length === 0) {
    const li = document.createElement("li");
    li.textContent = "未检测到打开的 gemini.google.com 标签页";
    tabsList.appendChild(li);
    return;
  }

  for (const tab of tabs) {
    const li = document.createElement("li");
    const titleDiv = document.createElement("div");
    titleDiv.textContent = `[${tab.tabId}] ${tab.title || "(无标题)"}${tab.active ? " (当前)" : ""}`;
    const urlDiv = document.createElement("div");
    urlDiv.className = "tab-url";
    urlDiv.textContent = tab.url;
    li.appendChild(titleDiv);
    li.appendChild(urlDiv);
    tabsList.appendChild(li);
  }
}

function refresh() {
  chrome.runtime.sendMessage({ popupAction: "status" }, (res) => {
    renderStatus(res);
  });
}

reconnectBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ popupAction: "reconnect" }, () => {
    setTimeout(refresh, 400);
  });
});

testReadBtn.addEventListener("click", () => {
  outputBox.style.display = "block";
  outputBox.textContent = "读取中...";
  chrome.runtime.sendMessage({ popupAction: "test_read", tabId: firstTabId }, (res) => {
    if (res && res.ok) {
      outputBox.textContent = res.preview || "(回复为空)";
    } else {
      outputBox.textContent = `错误: ${(res && res.error) || "未知错误"}`;
    }
  });
});

refresh();
