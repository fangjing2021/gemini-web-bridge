# gemini-web-bridge

**Antigravity / MCP 客户端 ↔ Gemini 网页版双向通用通信桥接（Node.js Hub + MCP Stdio + Chrome MV3 扩展）**

让任意项目的 AI 编码代理（如 Antigravity、Claude Desktop、Cursor 等 MCP 客户端）直接与 Chrome 浏览器中已登录的 [Gemini 网页版](https://gemini.google.com) 进行多轮双向通信：**零 API Key、零 AI Studio 费用、完全项目无关**，支持多项目标签页隔离、源码行号切片与哈希去重、原生附件上传、DOM 无损转 Markdown 以及全链路本地审计落盘。

---

## 目录

- [核心特性](#核心特性)
- [系统架构](#系统架构)
- [详细安装指引（从零部署）](#详细安装指引从零部署)
- [使用指南与常见场景](#使用指南与常见场景)
- [MCP 工具说明](#mcp-工具说明)
- [环境变量与模型适配](#环境变量与模型适配)
- [常见问题排查（FAQ）](#常见问题排查faq)
- [目录结构](#目录结构)
- [License & 免责声明](#license--免责声明)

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
        H["hub.mjs<br/>• Host/Origin/Token 鉴权<br/>• 按 tabId 串行队列<br/>• 切片/SHA-256 去重<br/>• Markdown 审计落盘"]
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

## 详细安装指引（从零部署）

### 第 1 步：准备 Node.js（`>= 20.0.0`）与 Google Chrome

检查本地 Node.js 版本并记录 **绝对路径**（重要：桌面端 IDE 往往不继承终端里的 `nvm` / `Homebrew` `PATH`，配置 MCP 时必须写绝对路径）：

```bash
node -v
which node        # macOS / Linux 示例输出: /opt/homebrew/bin/node 或 ~/.nvm/versions/node/v24.x.x/bin/node
# where.exe node  # Windows PowerShell 使用此命令查看绝对路径
```

若尚未安装或版本低于 20：
- **macOS**：`brew install node`（或使用 `nvm install 22`）
- **Windows / Linux**：从 [nodejs.org](https://nodejs.org/) 安装 LTS 版本

同时确保已在 **Google Chrome** 中正常登录 [https://gemini.google.com](https://gemini.google.com)。

---

### 第 2 步：克隆仓库并安装依赖

建议克隆到一个固定且不含临时清理的目录（如 `~/tools/gemini-web-bridge`）：

```bash
mkdir -p ~/tools
cd ~/tools
git clone https://github.com/fangjing2021/gemini-web-bridge.git
cd gemini-web-bridge
npm install
```

运行语法检查与单元测试，确认本地基础环境正常：

```bash
npm run check && npm test
```
> 预期看到 `CHECK_OK` 与 `ALL_UNIT_TESTS_PASSED`。

---

### 第 3 步：安装 Chrome 扩展（Manifest V3）

1. 打开 Chrome 浏览器，地址栏输入并访问：`chrome://extensions/`
2. 打开页面右上角的 **开发者模式**（Developer mode）开关
3. 点击左上角 **加载已解压的扩展程序**（Load unpacked）
4. 选择本仓库目录下的 **`extension/`** 文件夹（例如 `~/tools/gemini-web-bridge/extension`）
5. 建议点击 Chrome 地址栏右侧拼图图标，将 **Gemini Web Bridge** 固定到工具栏，方便随时查看连接状态
6. **可选安全加固**：在 `chrome://extensions/` 复制该扩展卡片上的 **ID**（例如 `abcdefghijklmnop...`），后续填入环境变量 `GEMINI_ALLOWED_EXTENSION_ID`，即可锁定只允许你自己的这一枚扩展连入本地 Hub。

---

### 第 4 步：配置 MCP 客户端

本桥接遵循标准 MCP Stdio 协议，支持 Antigravity、Claude Desktop、Cursor 等任意 MCP 客户端。

#### 方式 A：在 Antigravity 中配置
打开 `~/.gemini/config/mcp_config.json`（若文件已有其他 MCP 服务，请将 `"gemini-web"` **合并**进 `"mcpServers"` 中，切勿覆盖原有配置；可参考 [mcp_config.example.json](./mcp_config.example.json)）：

> 注意：以下 `command` 与 `args` 必须填写第 1 步和第 2 步查到的**真实绝对路径**（路径含空格时在 JSON 字符串中直接写原始路径即可，无需转义）。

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
        "GEMINI_DEFAULT_CHAT_MODE": "keep",
        "GEMINI_DEFAULT_MODEL": "keep",
        "GEMINI_DEFAULT_THINKING_LEVEL": "keep"
      },
      "timeoutSeconds": 450
    }
  }
}
```

> **新手推荐先用 `"keep"`**：上述示例将模式/模型/思考等级设为 `"keep"`（直接沿用你当前 Chrome 标签页选好的模型），确保不同地区账号开箱即用；如果你希望强制使用特定模式/模型（如 `task` + `neon` + `high`），参见下方 [环境变量与模型适配](#环境变量与模型适配)。

#### 方式 B：在 Claude Desktop / Cursor / 其他 MCP 客户端配置
在对应客户端的 `mcpServers` 配置中加入完全相同的 `command`、`args` 与 `env` 即可（部分客户端不支持 `timeoutSeconds` 字段时去掉该行即可）。

保存配置后：
- 在 Antigravity MCP 面板点击 **Refresh**（或重启一次客户端）加载 `gemini-web`；
- 此时 `mcp-server.mjs` 会在后台自动拉起唯一的 `hub.mjs`。

---

### 第 5 步：首次连通验收

1. 在 Chrome 中打开一个 [https://gemini.google.com/app](https://gemini.google.com/app) 对话页。
2. 点击工具栏上的 **Gemini Web Bridge** 扩展图标：
   - 确认顶部徽章显示 **已连接 Hub（绿灯）**（若显示未连接，先确保 MCP 客户端已加载 `gemini-web`，或点 **立即重连**）；
   - 在列表中能看到你打开的 Gemini 标签页；可点击 **测试读取当前页** 验证 DOM 读取正常。
3. 在 Antigravity / AI 客户端里直接对 AI 说：
   > “调用 `gemini_web_status` 检查连通性，然后调用 `gemini_web_send` 发一句你好给 Gemini 网页版。”
4. 验证成功返回网页回复，并在 `~/tools/gemini-web-bridge/transcripts/` 下生成 `.md` 对话审计文件，即部署完成！

---

## 使用指南与常见场景

### 场景 1：日常向 Gemini 网页版发送代码切片或大日志

你可以直接让 AI 代理调用 `gemini_web_send`，或在指令中明确要求它附带文件：
- **传少量源码 / 精准行号切片（推荐 `inline_files`）**：
  - 传入 `["/abs/path/src/hub.mjs:100-180"]`。同一标签页下再次发送未改动的文件时，桥接会自动替换为 `[FILE UNCHANGED]`，大幅节省上下文。
- **传完整大日志 / 截图 / PDF（推荐 `attach_files`）**：
  - 传入 `["/abs/path/crash.ips"]`，扩展会通过浏览器原生 `DataTransfer` 上传文件附件（单文件上限 15MB）。

### 场景 2：多项目并行隔离（`.gemini-web-tab` 绑定）

同时开发多个项目时，不希望所有提问混进同一个 Gemini 对话窗：
1. 在 Chrome 里为项目 A 建一个专属对话（或专属 Gem），复制浏览器地址栏的完整 URL（如 `https://gemini.google.com/app/abc123def456`）。
2. 在项目 A 根目录新建文件 `.gemini-web-tab`，写入这一行 URL：
   ```text
   https://gemini.google.com/app/abc123def456
   ```
   > 建议把 `.gemini-web-tab` 加入项目的 `.git/info/exclude`（仅本地生效，不提交到业务仓库）。
3. 之后在该项目调用 `gemini_web_send` 或 `gemini_web_read_last` 时传入 `project_dir`（或直接传 `tab_url`），桥接就会自动定位到该项目专属对话；即使你顺手关掉了那个标签页，下次调用也会按这个 URL 自动重新打开续聊。

### 场景 3：启用“本地执行 + Gemini 网页版总审”双 AI 协作流

仓库内置了一份通用规则模板 [`templates/web_architect_workflow.md`](./templates/web_architect_workflow.md)：
- 将其复制到业务项目的 `.agents/rules/web_architect_workflow.md`（建议加到 `.git/info/exclude`）。
- 规范效果：
  1. 改架构或修复杂 Bug 前，本地 AI 只能先只读调研并起草方案，送给 Gemini 网页版审核拿到 `[APPROVED]` 后才能动手改代码；
  2. 每次 `git commit` / 遇到卡死超过 1 次的 Bug 时，自动把报错日志和代码切片发给 Gemini 网页版定位根因；
  3. 同一问题最多自动往返 3 轮，未达成一致则暂停并整理分歧交由用户拍板。

### 场景 4：自己在网页聊完，让本地 AI 一键取回结论

如果你自己在 Chrome 的 Gemini 页面里和网页版讨论出了一套方案，可以直接对本地 AI 说：
> “调用 `gemini_web_read_last` 读取当前 Gemini 标签页最新一条回复，并按里面的方案开始实施。”

---

## MCP 工具说明

| 工具名称 | 核心参数 | 说明 |
| --- | --- | --- |
| `gemini_web_status` | 无 | 检查本地 Hub 与 Chrome 扩展连接状态、当前默认配置及所有在线 Gemini 标签页。 |
| `gemini_web_list_tabs` | 无 | 列出 Chrome 中全部 `https://gemini.google.com/*` 标签页的 `tabId`、`title`、`url`、`active`。 |
| `gemini_web_send` | `message`（必填）、`inline_files`、`attach_files`、`tab_id`、`tab_url`、`project_dir`、`new_chat`、`chat_mode`、`model`、`thinking_level`、`strict_config`、`auto_open`、`session_name`、`timeout_sec` | 发送提示词与文件到指定 Gemini 标签页，自动处理建页/唤醒/模式校验，生成完毕后返回 Markdown 正文并落盘审计。 |
| `gemini_web_read_last` | `tab_id`、`tab_url`、`project_dir`、`auto_open` | 读取目标 Gemini 标签页最新一条完整回复的 Markdown 内容（不发送新消息）。 |

---

## 环境变量与模型适配

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `GEMINI_BRIDGE_PORT` | `18765` | 本地 Hub 监听端口（仅绑定 `127.0.0.1`） |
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

> **不同账号模型名称适配与跨平台说明**：
> - 不同地区/账号在 Gemini 网页版看到的模型名称可能不同（例如显示为 `2.5 Pro` / `2.5 Flash` 而非 `4 Neon`）。您可以在 [`extension/selectors.json`](./extension/selectors.json) 的 `modelKeywords` 中自定义匹配关键词，或者直接将 `GEMINI_DEFAULT_MODEL`、`GEMINI_DEFAULT_CHAT_MODE`、`GEMINI_DEFAULT_THINKING_LEVEL` 设为 `"keep"`（完全沿用网页当前选定状态）。
> - **Windows / Linux 用户**：自动拉起 Chrome 功能（`GEMINI_AUTO_LAUNCH_CHROME`）目前仅针对 macOS `open -a` 实现；在 Windows / Linux 上只需手动保持 Chrome 打开（建议设 `GEMINI_AUTO_LAUNCH_CHROME="0"`），其余自动建页、休眠唤醒与双向通信功能均可正常使用。

---

## 常见问题排查（FAQ）

1. **提示 `Chrome extension is not connected to Hub`**
   - 确认 Chrome 正在运行且 `chrome://extensions/` 中 **Gemini Web Bridge** 已开启；
   - 点击扩展图标查看状态灯，必要时点击 **立即重连**；
   - 若刚修改/更新过 `extension/` 目录下的代码，需在 `chrome://extensions/` 点击扩展卡片上的 **刷新（`↻`）** 按钮。
2. **提示 `Strict UI config failed`（找不到目标模型或模式按钮）**
   - 如果您的账号网页菜单显示的模型名不是 `4 Neon` / `4 Hydrogen` 等，请将 `mcp_config.json` 中的 `GEMINI_DEFAULT_MODEL` / `GEMINI_DEFAULT_CHAT_MODE` / `GEMINI_DEFAULT_THINKING_LEVEL` 设为 `"keep"`，或在 [`extension/selectors.json`](./extension/selectors.json) 的 `modelKeywords` 补充您的真实菜单文案。
   - 注意：Gemini 网页版在**已有历史回复的对话**下方通常不再显示“对话 / 任务”切换按钮（仅全新 `/app` 页面存在），本桥接会自动识别并跳过该项，但仍建议新任务使用 `new_chat: true` 或新建对话。
3. **提示 `Google login required in Chrome for Gemini Web`**
   - 说明 Chrome 中 Google 登录态已失效，请在 Chrome 打开 `https://gemini.google.com` 重新登录后重试。
4. **如何查看运行日志与对话审计？**
   - Hub 运行日志：`logs/hub.log`
   - MCP 报错日志：`logs/mcp.log`
   - 双边对话完整 Markdown 记录：`transcripts/<session>.md`
5. **拉取仓库更新后如何生效？**
   - 运行 `git pull && npm install && npm run check && npm test`；
   - 若更新了 `extension/`，在 `chrome://extensions/` 点一次 **刷新（`↻`）**；
   - 若更新了 `src/mcp-server.mjs`，在 MCP 客户端刷新一次 `gemini-web`（新版 `mcp-server.mjs` 会自动把后台旧版 Hub 进程平滑升级到最新版本）。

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
