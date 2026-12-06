# dsh-sillytavern (`dsh-strp`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)
[![DSH Compatible](https://img.shields.io/badge/DSH-Desktop%20%7C%20NEXT%20%7C%20Web-5b8cff.svg)](#安装指南)

适用于 **DeepSeek Harness（DSH / DSH NEXT）** 的 **SillyTavern 兼容 RP 工作台插件**。

插件以独立一级面板（`sidebar.panellist` + `main`）挂载在 DSH 左侧栏，与编码 Agent 会话及工作区完全隔离；原生兼容酒馆角色卡、Chat Completion 预设、世界书、三层正则、宏与 5 级变量、独立多协议 API 以及内置 **酒馆助手（TavernHelper / JS-Slash-Runner）** 运行时。

---

## 核心特性

- **角色卡完整兼容**：支持 PNG（`ccv3` 优先于 `chara` base64 tEXt）与 JSON（V1 / V2 / V3 / Gradio）导入导出；自动解包绑定内嵌 `character_book`、`depth_prompt`、`regex_scripts`、`tavern_helper` 及多开场白（`alternate_greetings`）。
- **Chat Completion 预设与 Prompt Manager**：兼容 `prompts[]` 与 `prompt_order[]`（`character_id: 100001 / 100000`）、12 个内置 Marker、卡片覆写与 `forbid_overrides`、`RELATIVE` / `ABSOLUTE (@depth)` 注入、`squash_system_messages` 与 `custom_prompt_post_processing`。
- **世界书（World Info）引擎**：支持角色卡内嵌 `character_book` 与独立世界书 JSON 双向转换；支持 4 级绑定源、关键词与 `/regex/` 匹配、`selectiveLogic (0..3)`、8 种注入位置（含 `@D` 深度与 `outlet`）、递归扫描、Token 预算、互斥组与 `sticky / cooldown / delay` 状态回滚。
- **三层正则引擎与流式实时渲染**：严格按 `GLOBAL -> PRESET -> SCOPED` 顺序执行；支持 `markdownOnly` / `promptOnly` / 双模式、`minDepth` / `maxDepth`、`trimStrings`、`substituteRegex` 及替换后宏展开；流式输出期间支持节流实时应用展示类正则（如思考链实时折叠）。
- **宏、5 级变量与 EJS**：支持平衡括号嵌套宏（含嵌套注释 `{{//...{{user}}...}}`）、`{{setvar}}` / `{{getvar}}`、`{{.var}}` / `{{$var}}`、`{{if}}...{{else}}...{{/if}}`、5 级变量作用域（`global / preset / character / chat / message[swipe]`）以及纯 TS 实现的浏览器安全 EJS 模板求值。
- **独立多协议 LLM + 复用 DSH 渠道**：自动发现 DSH 已配置的 `llm-pi-ai` 与 `deepseek-official` 模型渠道，也可配置独立直连渠道（OpenAI / Anthropic / Gemini）；支持输入框底部独立切换模型，不影响 DSH 正常编码对话。
- **内置酒馆助手（TavernHelper / JS-Slash-Runner）**：无需额外安装扩展即可运行依赖酒馆助手的角色卡与预设脚本；内置楼层沙箱 `iframe`（自动匹配明暗主题透明背景与自适应高度）、后台脚本宿主、`jQuery/$` / `lodash/_` / `YAML` / `Zod` / `marked` / `toastr` / `errorCatched`、`TavernHelper` API、`SillyTavern.getContext()`、ST DOM 契约及 Slash 命令引擎。
- **Prompt 透视与对话管理**：内置 Dry-Run Prompt 透视弹窗（查看实际发往模型的完整消息、触发的世界书条目、变量快照与 Token 估算），支持多分支、Swipe 切换、重生成、续写与标准 `.jsonl` 聊天记录导入导出。

---

## 安装指南

> **环境要求**：DSH / DSH NEXT（`>= 0.2.1-rc.1`，实测兼容 `0.2.2-rc.x` 及 DSH NEXT）或 Node.js `>= 20`。

### 方式一：通过 GitHub Release 压缩包安装（推荐，无需编译）

预编译好的 `.tgz` 包已包含构建后的宿主与前端产物，下载后即可直接使用。

#### 1) DSH / DSH NEXT 界面安装
1. 打开 DSH / DSH NEXT 的 **插件 → 添加插件**（如使用自定义插件源或直接添加包 URL）。
2. 输入 Release 压缩包地址：
   ```text
   https://github.com/Sanrifo/dsh-strp/releases/latest/download/dsh-sillytavern.tgz
   ```
   （也可前往 [Releases](https://github.com/Sanrifo/dsh-strp/releases) 页面复制指定版本号的 `dsh-sillytavern-<version>.tgz` 链接。）
3. 安装完成后，按 `Ctrl+Shift+R`（macOS 为 `Cmd+Shift+R`）硬刷新界面或重启客户端。

#### 2) DSH CLI 命令行安装
如果本机已安装 `dsh` 命令行工具：

```bash
# Desktop / DSH NEXT（默认 profile 为 desktop）
dsh plugin --profile desktop add "https://github.com/Sanrifo/dsh-strp/releases/latest/download/dsh-sillytavern.tgz"

# Web / CLI 模式（默认 profile 为 web）
dsh plugin --profile web add "https://github.com/Sanrifo/dsh-strp/releases/latest/download/dsh-sillytavern.tgz"
```

安装完成后重启 DSH 或硬刷新浏览器，左侧栏即可出现 **STRP** 入口。

---

### 方式二：从源码安装（适合开发者 / Windows、macOS、Linux 通用）

先完全退出正在运行的 DSH / DSH NEXT，然后执行：

```bash
git clone https://github.com/Sanrifo/dsh-strp.git
cd dsh-strp
npm install
npm run build

# 自动链接到 ~/.dsh/profiles/desktop 并注册 bundle（Windows / macOS / Linux 通用）
node scripts/install-dsh.mjs --profile desktop
```

- 如果使用 Web profile，将 `--profile desktop` 改为 `--profile web`。
- 如果自定义了 `DSH_HOME`，可追加 `--dsh-home <路径>`。
- Windows 用户也可使用 PowerShell 脚本：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\install-dsh-desktop.ps1
  ```
- **后续更新**：在仓库目录执行 `git pull && npm install && npm run build`，随后在 DSH 中按 `Ctrl+Shift+R` 刷新即可生效。
- **卸载**：退出 DSH 后执行 `node scripts/install-dsh.mjs --uninstall --profile desktop`。

---

### 方式三：独立浏览器预览（无需 DSH）

想直接体验或调试界面时，可以启动独立本地预览服务：

```bash
npm install
npm run dev:standalone
```

启动后访问 `http://127.0.0.1:3890`。

---

## 快速上手

1. **打开工作台**：点击 DSH 左侧栏的 **STRP** 图标进入独立 RP 工作台。
2. **导入资产**：点击右上角 **展开管理栏**，按需导入：
   - **角色卡**：上传 SillyTavern `.png` 或 `.json` 角色卡。
   - **预设**：导入 Chat Completion 预设 `.json`（支持条目开关、排序及导出）。
   - **世界书 / 正则 / 酒馆助手脚本**：支持全局管理与卡片/预设内嵌条目联动。
3. **选择独立 API 模型**：在底部输入框下方点击模型选择器，可直接选用 DSH 已配置好的模型渠道，或在管理栏的 **API 与渠道** 中添加自定义 OpenAI / Anthropic / Gemini 渠道。
4. **脚本信任授权**：当角色卡或预设包含楼层交互前端或后台酒馆助手脚本时，顶部会弹出授权提示条；点击 **信任并启用脚本** 后才会挂载运行。
5. **可选：将华丽美化预设转换为 DSH 极简暗色风格**：
   仓库内置了一个可选脚本，可将包含复杂动画/外链字体的展示类正则（如 `TG-思维链美化`、`TG-行动选项美化` 等）一键重写为贴合 DSH 暗色界面的极简文本 UI：
   ```bash
   node scripts/rewrite-tgbreak-minimal.mjs /path/to/preset.json /path/to/preset-DSH-Minimal.json
   ```

---

## 数据存储与安全说明

- **数据隔离**：所有角色卡、聊天记录、预设、世界书与插件设置均保存在 `~/.dsh/sillytavern/`（可通过环境变量 `DSH_HOME` 指定根目录），不会修改 DSH 原本的编码工作区或会话记录。
- **零密钥下发**：复用 DSH 渠道或使用自定义渠道时，API Key 仅在本地 Node 宿主侧解析与发起请求，绝不下发至浏览器客户端或任何角色卡/酒馆助手脚本。
- **沙箱与净化**：楼层富文本经过 `DOMPurify` 净化与独立 CSS 作用域隔离；交互式 HTML/JS 组件在受控沙箱 `iframe` 中运行，且按单角色卡/单预设粒度实行显式信任授权。

---

## 开发、测试与打包发布

### 日常开发与测试

```bash
npm install
npm run typecheck   # 宿主 + 客户端 TypeScript 类型检查
npm run build       # 构建 lib/ 与 client/
npm test            # 运行全部单元测试
```

如需在本地用个人角色卡或预设跑额外的真实资产回归测试，可通过环境变量传入路径（不会写入仓库）：

```bash
DSH_ST_TEST_CARD=/path/to/card.png DSH_ST_TEST_PRESET=/path/to/preset.json npm test
```

### 打包并发布新版本（GitHub Releases）

维护者在发布新版时，只需运行：

```bash
npm run pack:release
```

脚本会自动执行 `npm run build && npm pack`，并在项目根目录生成：
- `dsh-sillytavern-<version>.tgz`（带版本号归档包）
- `dsh-sillytavern.tgz`（固定文件名，供 `/releases/latest/download/dsh-sillytavern.tgz` 长期稳定引用）

将这两个 `.tgz` 文件上传至 GitHub Release 附件，其他用户即可直接通过上述「方式一」一键安装或更新。

---

## 常见问题

<details>
<summary><b>Q1：安装完插件后，在左侧栏看不到「STRP」？</b></summary>

- 请确认你安装时指定的 `--profile` 与实际运行的 DSH 实例一致（桌面端/DSH NEXT 默认为 `desktop`，CLI/Web 默认为 `web`）。
- 修改 profile 后请完全退出 DSH 再重新启动，或在界面内按 `Ctrl+Shift+R` / `Cmd+Shift+R` 强制刷新。
</details>

<details>
<summary><b>Q2：需要单独安装「酒馆助手（JS-Slash-Runner）」吗？</b></summary>

不需要。本插件已内置 TavernHelper 兼容运行时，导入角色卡或预设后在管理栏的 **酒馆助手** 标签页即可管理内嵌/全局脚本，并在顶部提示条点击信任授权后启用。
</details>

<details>
<summary><b>Q3：如何备份或迁移我的角色卡与聊天记录？</b></summary>

直接备份 `~/.dsh/sillytavern/` 目录即可；聊天记录也支持在工作台顶部一键导出为 SillyTavern 标准 `.jsonl` 文件。
</details>

---

## License

[MIT](LICENSE)
