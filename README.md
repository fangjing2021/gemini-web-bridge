# gemini-web-bridge

**Antigravity ↔ Gemini Web 双向通用通信桥接（Node.js Hub + MCP Stdio + Chrome MV3 扩展）**

让任意项目的 Antigravity / MCP 客户端直接与日常 Chrome 浏览器中已登录的 [Gemini 网页版](https://gemini.google.com) 进行多轮双向通信：**零 API Key、零 AI Studio 费用、完全项目无关**，支持多项目标签页隔离、行号切片哈希去重、原生附件上传、DOM 无损转 Markdown 以及全链路审计落盘。

---

## 核心特性

- **双层本地架构（支持多窗口并发）**：
  - `src/mcp-server.mjs` 作为轻量 MCP stdio 入口挂在各 IDE 窗口下，自动拉起并复用唯一的本地守护进程 `src/hub.mjs`（`127.0.0.1:18765`），避免多窗口抢占端口冲突，并在 IDE 重启时保持浏览器连接不断。
- **冷启动自愈与休眠恢复**：
  - 支持在 Chrome 关闭（macOS `open -g -a "Google Chrome"`）或 Gemini 标签页关闭时自动唤醒打开页面并等待输入框就绪；
  - 检测 Chrome Memory Saver 休眠/丢弃页（`tab.discarded`），发送前自动执行最多 1 次安全重载恢复。
- **模式、模型与思考等级强校验**：
  - 支持全局默认配置与单次调用覆盖 **模式（`task` 任务 / `chat` 对话）**、**模型（`neon` / `hydrogen` / `carbon` / `auto`）** 与 **思考等级（`high` / `medium` / `low`）**，并兼容已有历史会话锁定态与无子菜单降级。
- **高性价比代码与日志传递**：
  - `inline_files`：支持 `/abs/path/file` 或 `/abs/path/file:start-end` 精确行号切片（支持对 `>2MB` 大文件流式切片），按标签页维护 SHA-256 去重缓存（发送成功后才提交），未修改片段自动替换为 `[FILE UNCHANGED]`。
  - `attach_files`：通过 `DataTransfer` 原生上传日志、截图、PDF 或大文件（单文件上限 15MB）。
- **无剪贴板污染的 Markdown 采集与审计**：
  - 递归将网页最新回复 DOM（排除折叠思考块）转为保留代码块语言头、表格与列表的 Markdown；
  - 每次发送与回复自动追加保存为本地 `transcripts/<session>.md` 审计记录。
- **本地安全防线**：
  - 仅绑定 `127.0.0.1`，HTTP IPC 校验 `Host` 白名单、拒绝浏览器 `Origin` 头（防 CSRF / DNS Rebinding），并通过 `0600` 权限的 `logs/hub.token`（`x-hub-token`）鉴权；
  - WebSocket `/ws` 严格校验 `chrome-extension://` Origin（支持环境变量锁定单一扩展 ID）；
  - 通过 `fs.realpath` 解析符号链接后拦截 `.env`、`*.pem`、`*.key`、`*.p12`/`*.pfx`、`id_rsa*`、`.ssh/`、`.aws/`、`.kube/`、`.gnupg/`、`.npmrc`、`.netrc` 等敏感凭据。

---

## 系统架构

```mermaid
flowchart LR
    subgraph IDE["Antigravity / MCP 客户端（多窗口并发）"]
        A1["项目 A"] <-->|"MCP stdio"| M1["mcp-server.mjs"]
        A2["项目 B"] <-->|"MCP stdio"| M2["mcp-server.mjs"]
    end

    subgraph Hub["本地唯一 Hub (127.0.0.1:18765)"]
        H["hub.mjs<br/>• Host/Origin/Token 鉴权<br/>• 按 tabId 串行队列<br/>• 文件切片 / SHA-256 去重<br/>• Markdown 审计落盘"]
    end

    subgraph Chrome["日常 Chrome 浏览器（复用现有登录态）"]
        BG["Chrome MV3 扩展<br/>background.js<br/>• WS 长连接 + alarm 保活<br/>• 自动建页 / 休眠恢复"] <-->|"Chrome Messaging"| CS["content.js + markdown.js<br/>• 模式/模型/思考等级校验<br/>• 三段式注入 & DataTransfer<br/>• 强/弱忙态判定 & DOM 转 MD"]
        CS <--> W["Gemini 网页版<br/>（多标签页隔离多项目）"]
    end

    M1 <-->|"HTTP JSON"| H
    M2 <-->|"HTTP JSON"| H
    H <-->|"ws://127.0.0.1:18765/ws<br/>Origin 校验"| BG
```

---

## 快速开始

### 1. 环境要求
- **Node.js `>= 20.0.0`**
- **Google Chrome**（已在浏览器中登录 `https://gemini.google.com`）

### 2. 克隆仓库并安装依赖

```bash
git clone https://github.com/fangjing2021/gemini-web-bridge.git
cd gemini-web-bridge
npm install
npm run check && npm test
```

### 3. 加载 Chrome 扩展（MV3）

1. 在 Chrome 地址栏打开 `chrome://extensions/`
2. 开启右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本仓库下的 `extension/` 目录
4. 确保浏览器已登录 [https://gemini.google.com](https://gemini.google.com)（点击扩展图标可查看 Hub 连接状态与在线标签页）

### 4. 配置 MCP 客户端（以 Antigravity 为例）

参考 [mcp_config.example.json](./mcp_config.example.json)，将 `gemini-web` 合并到 `~/.gemini/config/mcp_config.json`（注意将 `command` 与 `args` 替换为本机 `node` 和仓库的**绝对路径**）：

```json
{
  "mcpServers": {
    "gemini-web": {
      "command": "/ABSOLUTE/PATH/TO/node",
      "args": [
        "/ABSOLUTE/PATH/TO/gemini-web-bridge/src/mcp-server.mjs"
      ],
      "env": {
        "GEMINI_BRIDGE_PORT": "18765",
        "GEMINI_DEFAULT_CHAT_MODE": "task",
        "GEMINI_DEFAULT_MODEL": "neon",
        "GEMINI_DEFAULT_THINKING_LEVEL": "high"
      },
      "timeoutSeconds": 450
    }
  }
}
```

保存后在 Antigravity MCP 面板刷新（或重启 Antigravity）即可使用。

---

## MCP 工具说明

| 工具名称 | 说明 |
| --- | --- |
| `gemini_web_status` | 检查本地 Hub 与 Chrome 扩展连接状态、当前默认配置及所有在线 Gemini 标签页。 |
| `gemini_web_list_tabs` | 列出 Chrome 中全部 `https://gemini.google.com/*` 标签页的 `tabId`、`title`、`url`、`active`。 |
| `gemini_web_send` | 发送文本、`inline_files`（支持 `:start-end` 切片）与 `attach_files`，支持指定 `tab_id`/`tab_url`/`project_dir`、`chat_mode`、`model`、`thinking_level` 等参数，流式生成完成后返回 Markdown。 |
| `gemini_web_read_last` | 读取目标 Gemini 标签页最新一条完整回复的 Markdown 内容（不发送新消息）。 |

---

## 环境变量配置项

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `GEMINI_BRIDGE_PORT` | `18765` | 本地 Hub 监听端口（绑定 `127.0.0.1`） |
| `GEMINI_ALLOWED_EXTENSION_ID` | `""` | 可选：锁定允许连入 `/ws` 的单一 Chrome 扩展 ID |
| `GEMINI_AUTO_LAUNCH_CHROME` | `"1"` | 扩展未连接时是否允许在 macOS 自动拉起 Chrome |
| `GEMINI_CHROME_APP` | `"Google Chrome"` | macOS `open -a` 目标浏览器名称 |
| `GEMINI_CHROME_LAUNCH_BG` | `"1"` | `"1"` 时使用 `open -g -a` 后台静默拉起 |
| `GEMINI_CHROME_CONNECT_WAIT_MS` | `"20000"` | 拉起 Chrome 后等待扩展 WebSocket 连上的超时（ms） |
| `GEMINI_AUTO_OPEN_TAB` | `"1"` | 目标标签页未打开时是否自动新建标签页 |
| `GEMINI_DEFAULT_TAB_URL` | `"https://gemini.google.com/app"` | 未指定 `tab_url` 且无可用标签页时的默认打开地址 |
| `GEMINI_TAB_READY_TIMEOUT_MS` | `"25000"` | 新建/恢复标签页等待输入框就绪的超时（ms） |
| `GEMINI_DEFAULT_CHAT_MODE` | `"task"` | 默认模式：`task`（任务）/ `chat`（对话）/ `keep` |
| `GEMINI_DEFAULT_MODEL` | `"neon"` | 默认模型：`neon` / `hydrogen` / `carbon` / `auto` / `keep` |
| `GEMINI_DEFAULT_THINKING_LEVEL` | `"high"` | 默认思考等级：`high` / `medium` / `low` / `keep` |
| `GEMINI_STRICT_UI_CONFIG` | `"1"` | `"1"` 时核心模式/模型校验失败直接拦截发送 |
| `GEMINI_DEFAULT_TIMEOUT_MS` | `"360000"` | 等待网页版生成回复的默认超时（ms） |

> **提示（不同账号模型名称适配与跨平台说明）**：
> - 不同地区/账号在 Gemini 网页版看到的模型名称可能不同（例如显示为 `2.5 Pro` / `2.5 Flash` 而非 `4 Neon`）。您可以在 [`extension/selectors.json`](./extension/selectors.json) 的 `modelKeywords` 中自定义匹配关键词，或者直接将 `GEMINI_DEFAULT_MODEL`、`GEMINI_DEFAULT_CHAT_MODE`、`GEMINI_DEFAULT_THINKING_LEVEL` 设为 `"keep"`（完全沿用网页当前选定状态）。
> - **Windows / Linux 用户**：自动拉起 Chrome 功能（`GEMINI_AUTO_LAUNCH_CHROME`）目前仅针对 macOS `open -a` 实现；在 Windows / Linux 上只需手动保持 Chrome 打开（建议设 `GEMINI_AUTO_LAUNCH_CHROME="0"`），其余自动建页、休眠唤醒与双向通信功能均可正常使用。

---

## 双 AI 协作规范模板（可选）

仓库内置了通用工作流规范模板 [`templates/web_architect_workflow.md`](./templates/web_architect_workflow.md)：
- 可复制到任意目标项目的 `.agents/rules/web_architect_workflow.md`（建议将该目录加入 `.git/info/exclude`）；
- 在项目根目录放置 `.gemini-web-tab` 文件（写入该项目专属的 `https://gemini.google.com/app/<id>` 链接），传入 `project_dir` 时即可自动路由到对应项目对话窗，实现多项目并行互不串线。

---

## 目录结构

```text
gemini-web-bridge/
├── .github/workflows/ci.yml           # GitHub Actions CI
├── extension/                         # Chrome Manifest V3 扩展
│   ├── manifest.json
│   ├── selectors.json                 # DOM 选择器与语义关键词配置
│   ├── background.js                  # Service Worker 保活、Tab 路由与休眠恢复
│   ├── content.js                     # 模式/模型切换、三段式注入、忙态与完成检测
│   ├── markdown.js                    # DOM -> Markdown 转换器
│   ├── popup.html / popup.js          # 扩展连接状态面板
├── src/
│   ├── config.mjs                     # 环境变量与常量配置
│   ├── files.mjs                      # 切片读取、SHA-256 去重、敏感文件拦截、Base64 编码
│   ├── transcript.mjs                 # 对话 Markdown 审计落盘
│   ├── hub.mjs                        # 本地唯一 HTTP + WebSocket Hub
│   └── mcp-server.mjs                 # MCP stdio 入口
├── templates/
│   └── web_architect_workflow.md      # 双 AI 通用协作规范模板
├── test/
│   └── run-tests.mjs                  # 单元测试
├── mcp_config.example.json            # MCP 配置示例
├── CHANGELOG.md                       # 版本变更记录
├── LICENSE                            # MIT 协议
└── package.json
```

---

## License & 免责声明

- 协议：[MIT](./LICENSE)
- 免责声明：本项目为个人开源本地自动化桥接工具，非 Google 官方产品，与 Google 无任何关联。若 Gemini 网页版前端 DOM 结构改版，可通过调整 [`extension/selectors.json`](./extension/selectors.json) 适配。

