# gemini-web-bridge

[English](./README.md) | **简体中文**

**让 IDE 里的 `Flash` 当手脚，让网页版 Gemini（`Pro` / `Thinking` / `Neon`）当架构大脑与代码总审——零 API Key、零额外账单，专为学生党与独立开发者打造的双 AI 协作桥接。**

让任意项目的 AI 编码代理（如 Antigravity、Claude Desktop、Cursor 等 MCP 客户端）直接与 Chrome 浏览器中已登录的 [Gemini 网页版](https://gemini.google.com) 进行多轮双向通信：**完全项目无关**，支持多项目标签页隔离、源码行号切片与哈希去重、原生附件上传、DOM 无损转 Markdown 以及全链路本地审计落盘。

---

## 目录

- [设计初衷：为什么做这个插件？](#设计初衷为什么做这个插件)
- [核心特性](#核心特性)
- [系统架构](#系统架构)
- [安装指引](#安装指引)
  - [方式一：通过 Antigravity Plugin 一键安装（推荐）](#方式一通过-antigravity-plugin-一键安装推荐)
  - [方式二：标准源码部署（通用 MCP 客户端）](#方式二标准源码部署通用-mcp-客户端)
- [首次连通验收](#首次连通验收)
- [使用指南与常见场景](#使用指南与常见场景)
- [MCP 工具说明](#mcp-工具说明)
- [环境变量与模型适配](#环境变量与模型适配)
- [常见问题排查（FAQ）](#常见问题排查faq)
- [目录结构](#目录结构)
- [License & 免责声明](#license--免责声明)

---

## 设计初衷：为什么做这个插件？

很多**学生用户**或使用免费 / 限额版 Antigravity（及其他 AI IDE）的开发者都有同感：**编辑器里用不了高级推理模型（或高级额度极其紧缺）**，日常几乎只能靠速度最快、额度宽裕的 **`Flash` 模型**硬扛全流程。`Flash` 在检索仓库、修改代码、跑编译和单测等“执行层”表现出色，但单独做复杂系统架构设计、疑难跨文件排错或严谨代码审查时容易顾此失彼。

`gemini-web-bridge` 正是为此而生——把你 Chrome 里已登录的 [Gemini 网页版](https://gemini.google.com)（`Pro` / `Thinking` / `Neon`）接入本地 IDE，构建一套**分级双 AI 协同架构**：

| 分工角色 | 模型层级 | 擅长任务 |
| :--- | :--- | :--- |
| **执行层（“手脚”）** | **Antigravity（`Flash` / IDE Agent）** | 本地只读检索、代码修改、执行构建与单元测试、按审稿意见快速落地修复。 |
| **架构与总审（“大脑”）** | **Gemini 网页版（`Pro` / `Thinking` / `Neon`）** | 撰写与评审技术方案、跨文件/复杂日志根因诊断、提交前 Diff 复审（`[APPROVED]` 门禁）。 |

通过 `inline_files` 精准行号切片 + SHA-256 哈希去重（未改代码自动替换为 `[FILE UNCHANGED]`）与 `attach_files` 原生日志上传，每次送审既省上下文又高效；**无需任何 API Key 或 AI Studio 额外计费**。事实上，**本仓库本身自 `v1.0.2` 起的架构迭代、Bug 排查与每次发版前审查，就是完全跑在这套自举工作流之上的**。

---

## 核心特性

- **双层本地架构（支持多窗口并发）**：
  - `src/mcp-server.mjs` 作为轻量 MCP stdio 入口挂在各 IDE 窗口下，自动拉起并复用唯一的本地守护进程 `src/hub.mjs`（`127.0.0.1:18765`），避免多窗口抢占端口冲突，并在 IDE 重启时保持浏览器连接不断。
- **开箱支持 Antigravity Plugin（`agy plugin install`）**：
  - 内置 `plugin.json`、`mcp_config.json`、`rules/gemini-web-bridge.md`、`assets/logo.svg` 与 `scripts/plugin-mcp.mjs`，首次启动自动将依赖自举安装到可写的 `${PLUGIN_DATA}/runtime/` 目录，日志与审计记录安全持久化于 `${PLUGIN_DATA}`，兼容只读 `${PLUGIN_ROOT}` 约束。
- **冷启动自愈与休眠恢复**：
  - 支持在 Chrome 关闭（macOS `open -g -a "Google Chrome"`）或 Gemini 标签页关闭时自动唤醒打开页面并等待输入框就绪；
  - 检测 Chrome Memory Saver 休眠/丢弃页（`tab.discarded`），发送前自动执行最多 1 次安全重载恢复。
- **模式、模型与思考等级强校验**：
  - 支持全局默认配置与单次调用覆盖 **模式（`task` 任务 / `chat` 对话 / `keep`）**、**模型（`neon` / `hydrogen` / `carbon` / `auto` / `keep`）** 与 **思考等级（`high` / `medium` / `low` / `keep`）**，并兼容已有历史会话锁定态与无子菜单降级。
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

## 安装指引

### 基础前置环境

- **Node.js `>= 20.0.0`**（运行 `node -v` 检查；若需手动配置 MCP，桌面端 IDE 常不继承 `nvm` / Homebrew `PATH`，请先用 `which node` 或 `where.exe node` 记下 **绝对路径**）
- **Google Chrome** 已正常登录 [https://gemini.google.com](https://gemini.google.com)

---

### 方式一：通过 Antigravity Plugin 一键安装（推荐）

如果你使用 **Antigravity（`agy` CLI）**，可直接从 GitHub 一条命令安装插件（自动配置 MCP Server 与按需引导规则）：

1. **安装插件**：

   ```bash
   agy plugin install https://github.com/fangjing2021/gemini-web-bridge
   ```

   首次启动 MCP 时，`scripts/plugin-mcp.mjs` 会自动把运行时文件与生产依赖安装到可写目录 `${PLUGIN_DATA}/runtime/`，日志与对话审计统一保存在 `${PLUGIN_DATA}` 中。

2. **手动加载 Chrome 扩展** *（必做：Antigravity 插件不会自动向 Chrome 注册扩展）*：
   - 在 Chrome 打开 `chrome://extensions/`
   - 打开右上角 **开发者模式**（Developer mode）
   - 点击左上角 **加载已解压的扩展程序**（Load unpacked），选择已安装插件目录中的 `extension/`：
     - **macOS / Linux**：`~/.gemini/config/plugins/chrome-gemini/extension/` *（macOS 文件选择框内按 `Cmd+Shift+.` 可显示 `.gemini` 隐藏目录）*
     - **Windows**：`%USERPROFILE%\.gemini\config\plugins\chrome-gemini\extension\`
   - 建议将 **Gemini Web Bridge** 固定到 Chrome 工具栏，方便查看连接状态灯。

   > **插件模式注意事项**：
   > - 每次执行 `agy plugin update chrome-gemini` 升级插件后，请记得去 Chrome `chrome://extensions/` 点击 **刷新（`↻`）** 使新版扩展生效。
   > - **切勿同时启用**「Antigravity 插件版（`chrome-gemini`）」和「手动 `mcp_config.json` 源码版」共用默认 `18765` 端口，因为两者使用不同的 `DATA_DIR` 与 `hub.token`；如发生冲突，新版 `mcp-server.mjs` 会明确提示 `dataDir` 不一致，停用其中之一或改用不同 `GEMINI_BRIDGE_PORT` 即可。

完成上述两步后直接跳至 [首次连通验收](#首次连通验收)。

---

### 方式二：标准源码部署（通用 MCP 客户端）

适用于 **Claude Desktop**、**Cursor**、独立手动配置 **Antigravity** 或本地源码开发调试。

#### 第 1 步：克隆仓库并安装依赖

```bash
mkdir -p ~/tools
cd ~/tools
git clone https://github.com/fangjing2021/gemini-web-bridge.git
cd gemini-web-bridge
npm install
```

运行语法检查与单元测试确认环境正常：

```bash
npm run check && npm test
```
> 预期看到 `CHECK_OK` 与 `ALL_UNIT_TESTS_PASSED`。

#### 第 2 步：安装 Chrome 扩展（Manifest V3）

1. 打开 Chrome 浏览器，访问 `chrome://extensions/`
2. 打开右上角 **开发者模式** 开关
3. 点击左上角 **加载已解压的扩展程序**，选择本仓库目录下的 **`extension/`**（如 `~/tools/gemini-web-bridge/extension`）
4. 将 **Gemini Web Bridge** 固定到工具栏
5. **可选安全加固**：复制扩展卡片上的 **ID** 填入环境变量 `GEMINI_ALLOWED_EXTENSION_ID`，锁定只允许这枚扩展连入本地 Hub `/ws`。

#### 第 3 步：配置 MCP 客户端

- **在 Antigravity 中配置**：打开 `~/.gemini/config/mcp_config.json`，将 `"gemini-web"` **合并**进 `"mcpServers"`（切勿覆盖原有配置；可参考 [mcp_config.example.json](./mcp_config.example.json)）：

> 注意：`command` 与 `args` 必须填写 `node` 与 `src/mcp-server.mjs` 的**真实绝对路径**。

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

> **也可以用 `agy` CLI 添加**（前提是终端 `PATH` 中已有 `node`）：
> ```bash
> agy mcp add gemini-web -e GEMINI_DEFAULT_CHAT_MODE=keep -e GEMINI_DEFAULT_MODEL=keep -e GEMINI_DEFAULT_THINKING_LEVEL=keep -- /ABSOLUTE/PATH/TO/node /ABSOLUTE/PATH/TO/gemini-web-bridge/src/mcp-server.mjs
> ```
> **新手推荐先用 `"keep"`**：直接沿用当前 Chrome 标签页选好的模式与模型，确保不同地区账号开箱即用；如需强制切换 `task` / `neon` / `high`，参见下方 [环境变量与模型适配](#环境变量与模型适配)。

- **在 Claude Desktop / Cursor / 其他 MCP 客户端配置**：在对应客户端的 `mcpServers` 中填入相同的 `command`、`args` 与 `env` 即可（若客户端不支持 `timeoutSeconds` 字段去掉该行即可）。

保存配置后在 IDE 中 **Refresh** 或重启 MCP（`mcp-server.mjs` 会在后台自动拉起唯一的 `hub.mjs`）。

---

## 首次连通验收

1. 在 Chrome 中打开一个 [https://gemini.google.com/app](https://gemini.google.com/app) 对话页。
2. 点击工具栏上的 **Gemini Web Bridge** 扩展图标：
   - 确认顶部徽章显示 **已连接 Hub（绿灯）**（若未连接，先确认 MCP 客户端已加载 `gemini-web`，或点 **立即重连**）；
   - 在列表中能看到打开的 Gemini 标签页；可点击 **测试读取当前页** 验证 DOM 读取正常。
3. 在 Antigravity / AI 客户端里直接对 AI 说：
   > “调用 `gemini_web_status` 检查连通性，然后调用 `gemini_web_send` 发一句你好给 Gemini 网页版。”
4. 验证成功返回网页回复，并在 `transcripts/`（插件版在 `${PLUGIN_DATA}/transcripts/`）生成 `.md` 审计文件，即部署完成！

---

## 使用指南与常见场景

### 场景 1：日常向 Gemini 网页版发送代码切片或大日志

可直接让 AI 代理调用 `gemini_web_send` 并附带文件：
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
3. 之后在该项目调用 `gemini_web_send` 或 `gemini_web_read_last` 时传入 `project_dir`（或直接传 `tab_url`），桥接就会自动定位到该项目专属对话；即使关掉了那个标签页，下次调用也会按这个 URL 自动重新打开续聊。

### 场景 3：启用“本地执行 + Gemini 网页版总审”双 AI 协作流

仓库内置了一份严格模式通用规则模板 [`templates/web_architect_workflow.md`](./templates/web_architect_workflow.md)：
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
| `gemini_web_list_tabs` | 无 | 列出 Chrome 中全部 `https://gemini.google.com/*` 标签页的 `tabId`、`title`、`url`、`active`、`windowId`。 |
| `gemini_web_send` | `message`（必填）、`inline_files`、`attach_files`、`tab_id`、`tab_url`、`project_dir`、`new_chat`、`chat_mode`、`model`、`thinking_level`、`strict_config`、`auto_open`、`session_name`、`timeout_sec` | 发送提示词与文件到指定 Gemini 标签页，自动处理建页/唤醒/模式校验，生成完毕后返回 Markdown 正文并落盘审计。 |
| `gemini_web_read_last` | `tab_id`、`tab_url`、`project_dir`、`auto_open` | 读取目标 Gemini 标签页最新一条完整回复的 Markdown 内容（不发送新消息）。 |

---

## 环境变量与模型适配

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `GEMINI_BRIDGE_PORT` | `18765` | 本地 Hub 监听端口（仅绑定 `127.0.0.1`） |
| `GEMINI_BRIDGE_DATA_DIR` | `PLUGIN_DATA` 或仓库根目录 | `logs/` 与 `transcripts/`（及插件自举 `runtime/`）的可写存储目录 |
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
   - 若刚修改/更新过 `extension/` 目录或运行过 `agy plugin update`，需在 `chrome://extensions/` 点击扩展卡片上的 **刷新（`↻`）** 按钮。
2. **提示 `Port 18765 is already in use by another gemini-web-bridge Hub (... dataDir=...)`**
   - 说明本机同时存在两套指向不同 `DATA_DIR` 的实例抢占 `18765` 端口（常见原因：同时开启了 Antigravity 插件版与手动 `mcp_config.json` 源码版）。停用其中一套配置或为其中一方设置不同的 `GEMINI_BRIDGE_PORT` 即可。
3. **提示 `Strict UI config failed`（找不到目标模型或模式按钮）**
   - 如果您的账号网页菜单显示的模型名不是 `4 Neon` / `4 Hydrogen` 等，请将配置中的 `GEMINI_DEFAULT_MODEL` / `GEMINI_DEFAULT_CHAT_MODE` / `GEMINI_DEFAULT_THINKING_LEVEL` 设为 `"keep"`，或在 [`extension/selectors.json`](./extension/selectors.json) 的 `modelKeywords` 补充您的真实菜单文案。
   - 注意：Gemini 网页版在**已有历史回复的对话**下方通常不再显示“对话 / 任务”切换按钮（仅全新 `/app` 页面存在），本桥接会自动识别并跳过该项，但仍建议新任务使用 `new_chat: true` 或新建对话。
4. **提示 `Google login required in Chrome for Gemini Web`**
   - 说明 Chrome 中 Google 登录态已失效，请在 Chrome 打开 `https://gemini.google.com` 重新登录后重试。
5. **如何查看运行日志与对话审计？**
   - 源码克隆版：项目目录下的 `logs/hub.log`、`logs/mcp.log`、`transcripts/<session>.md`。
   - Antigravity Plugin 版：位于 Antigravity 分配的 `${PLUGIN_DATA}` 目录（或自定义 `GEMINI_BRIDGE_DATA_DIR`）下的 `logs/` 与 `transcripts/`。
6. **更新后如何生效？**
   - 源码版：运行 `git pull && npm install && npm run check && npm test`；更新过 `extension/` 时在 `chrome://extensions/` 点一次 **刷新（`↻`）**；在 MCP 客户端刷新一次 `gemini-web`（新版 `mcp-server.mjs` 会自动把后台旧版 Hub 平滑升级）。
   - 插件版：运行 `agy plugin update chrome-gemini`，在 `chrome://extensions/` 点击 **刷新（`↻`）**，必要时在 IDE 刷新 MCP（`scripts/plugin-mcp.mjs` 会在版本变化时自动同步 `${PLUGIN_DATA}/runtime/`）。

---

## 目录结构

```text
gemini-web-bridge/
├── .github/workflows/ci.yml           # GitHub Actions CI
├── assets/
│   └── logo.svg                       # 128x128 插件图标
├── extension/                         # Chrome Manifest V3 扩展
│   ├── manifest.json
│   ├── selectors.json                 # DOM 选择器与语义关键词配置
│   ├── background.js                  # Service Worker 保活、Tab 路由与休眠恢复
│   ├── content.js                     # 模式/模型切换、三段式注入、忙态与完成检测
│   ├── markdown.js                    # DOM -> Markdown 转换器
│   └── popup.html / popup.js          # 扩展连接状态面板
├── rules/
│   └── gemini-web-bridge.md           # 插件内置按需引导规则（model_decision）
├── scripts/
│   └── plugin-mcp.mjs                 # 零依赖插件运行时与 DATA_DIR 自举入口
├── src/
│   ├── config.mjs                     # 环境变量、DATA_DIR 解析与常量配置
│   ├── files.mjs                      # 切片读取、SHA-256 去重、敏感文件拦截、Base64 编码
│   ├── transcript.mjs                 # 对话 Markdown 审计落盘
│   ├── hub.mjs                        # 本地唯一 HTTP + WebSocket Hub
│   └── mcp-server.mjs                 # MCP stdio 入口
├── templates/
│   └── web_architect_workflow.md      # 可选：双 AI 严格协作门禁规则模板
├── test/
│   └── run-tests.mjs                  # 单元测试
├── mcp_config.json                    # Antigravity 插件 MCP 配置
├── mcp_config.example.json            # 手动独立部署 MCP 配置示例
├── plugin.json                        # Antigravity 插件清单
├── README.md                          # 英文文档
├── README.zh-CN.md                    # 简体中文文档
├── CHANGELOG.md                       # 版本变更记录
├── LICENSE                            # MIT 协议
└── package.json
```

---

## License & 免责声明

- 协议：[MIT](./LICENSE)
- 免责声明：本项目为个人开源本地自动化桥接工具，非 Google 官方产品，与 Google 无任何关联。若 Gemini 网页版前端 DOM 结构改版，可通过调整 [`extension/selectors.json`](./extension/selectors.json) 适配。
