# `md` — 单二进制 Web Markdown 编辑器设计方案

> **核心定位**：一个真正 **self-contained** 的命令行 Web Markdown 编辑器——**极简、克制、优雅，简洁而不简单**。  
> 整个程序就是**唯一一个二进制文件**（`md` / `md.exe`），唯一脱离程序的是用户自己的 `.md` 文件及其引用的本地资源（如图片）。


---

## 一、 设计哲学

| 原则 | 具体含义 | 刻意避免 |
| :--- | :--- | :--- |
| **完全自包含** | 全部前后端逻辑、样式、脚本与第三方库都通过 `include_str!` / `include_bytes!` 编进**单一静态二进制**；零运行时依赖、零外网请求 | 依赖 Node/Python 运行时、CDN、云服务或专有数据库 |
| **极简** | 打开即一张干净画布：无常驻工具栏、无常驻文件树、无嘈杂状态栏 | IDE 式多面板、Word 式 Ribbon 按钮海 |
| **克制** | 打字时 UI 自动隐退；冷峻克制的亮/暗两色系 + 单一强调色；克制的功能边界 | 花哨动画、主题市场、无节制插件体系 |
| **优雅** | 现代无衬线字体栈 + 舒适的中英文混排节奏、留白与细腻打印样式 | 用粗边框、重阴影和卡片堆砌“假精致” |
| **简洁而不简单** | 表面极简，底层有 Live Preview、键盘命令面板、本地资源安全托管、原子写盘、发布级打印与单文件 HTML 导出 | 简陋的 `<textarea>` + 双栏预览 |

---

## 二、 技术架构与选型（已定稿）

### 1. 宿主与打包：纯 Rust 单二进制（0 第三方 crate）

- 仅依赖 **Rust 标准库**：`std::net::TcpListener`、`std::fs`、`std::process::Command`、`std::path`、`include_str!` / `include_bytes!`。
- 编译产物：`target/release/md.exe`（或 `md`，预计 **1–2 MB**，毫秒级启动）。
- 日常开发与 `cargo build` **不需要安装 Node / npm / `node_modules`**。

### 2. 前端界面：原生 HTML / CSS / ES Module JS

- 无 React / Vue 等框架运行时，直接使用现代浏览器原生能力与 CSS Custom Properties。
- 通过 `include_str!` / `include_bytes!` 将 `web/` 与 `third_party/` 全部吞进最终二进制。

### 3. Markdown 解析与编辑核心（借力成熟小库）

不重复造脆弱的 Markdown 解析轮子，把精力留给排版、交互与克制感：

| 场景 | 选型 | 理由 |
| :--- | :--- | :--- |
| **编辑态（Live Preview）** | **CodeMirror 6 + `@codemirror/lang-markdown`（Lezer）** | 专为编辑器设计的增量语法树解析器，大文档性能极佳；提供精确语法节点偏移量做 Live Preview；中文 IME 友好；100% 保留原始 `.md` 文本 |
| **阅读态 / 打印 / 导出 HTML** | **`marked`**（单文件压缩版，~35 KB / gzip ~12 KB） | 零依赖、极小、完整支持 CommonMark + GFM（表格、任务清单、删除线）；前端直出零延迟 |

上述两个库均以**固定版本的预打包单文件**放入 `third_party/` 目录，离线内嵌，零运行时外链。

---

## 三、 CLI 行为与本地服务设计

### 1. 命令行交互

```text
md                     # 启动空白草稿（支持直接写作，首次保存时提示或写入默认路径）
md note.md             # 打开指定文件（若不存在，进入新文件态，首次保存时创建）
md --no-open note.md   # 仅启动服务并打印地址，不自动唤起浏览器
md --port 0 note.md    # 指定端口（默认随机空闲端口）
md --version           # 查看版本
```

### 2. 本地服务接口（极简 HTTP）

仅监听 `127.0.0.1` 回环地址，并采用**启动时随机生成的一次性 Session Token** 保护 API：

- `GET /`：返回内嵌编辑器页面（注入当前会话 token 与初始文档元数据）。
- `GET /api/doc`：读取当前 `.md` 原文、文件名、路径、是否新建、上次修改时间（mtime）。
- `PUT /api/doc`：将编辑器内容**原子写入**磁盘（写临时文件 → `Rename` 覆盖，防止崩溃损坏原文件）。
- `GET /asset/<relpath>`：安全托管当前 `.md` 所在目录下的相对引用资源（如 `![图](./img/a.png)`），严格执行路径规范化与 `canonicalize()` 根目录校验，**拒绝任何 `..` 路径穿越**。
- `POST /api/quit`（可选）：配合命令行优雅退出。

### 3. 生命周期与容错

- 启动后自动调用系统默认浏览器打开本地 URL（Windows: `rundll32`/`cmd /c start`，macOS: `open`，Linux: `xdg-open`）。
- 支持 `Ctrl+C` 优雅关闭。
- 保存前可轻量比对 `mtime`，避免外部修改被静默覆盖（仅作克制提示）。
- 同时保留浏览器 `localStorage` 临时草稿兜底，防止异常断电丢字。

---

## 四、 视觉与交互设计

### 1. 默认视觉气质：现代无衬线 · 冷峻克制

- **字体栈（零外部字体请求）**：
  - 默认正文（现代无衬线）：`system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", sans-serif`
  - 可选正文（人文衬线，命令面板按需切换）：`"Iowan Old Style", "Songti SC", "Noto Serif CJK SC", Georgia, serif`
  - 等宽代码：`ui-monospace, "SF Mono", "JetBrains Mono", "Cascadia Code", "Fira Code", Menlo, monospace`
- **配色 Token**：
  - **Light（冷白纸感）**：背景 `#FAFAFA`，正文 `#18181B`，语法标记/次要 `#8E8E93`，极细分割线 `rgba(24,24,27,0.08)`，单一强调色 `#2F5D8A`（低饱和钢蓝）。
  - **Dark（深炭灰）**：背景 `#141416`，正文 `#E4E4E7`，语法标记/次要 `#71717A`，极细分割线 `rgba(255,255,255,0.08)`，强调色做低亮度适配。
  - 默认跟随系统 `prefers-color-scheme`，支持手动切换并记忆。
- **排版节奏**：
  - 画布居中，最大阅读宽度 `680px–740px`，上下留足滚动缓冲。
  - 正文字号默认 `16px`，行高 `1.75`（针对中英文混排优化）。

### 2. 视图形态与核心快捷键

默认进入 **Live Preview 单栏写作**，通过快捷键在三种视图间切换：

- **Live Preview（默认）**：光标离开时隐藏 `#`、`**`、`>` 等标记并应用优雅排版；光标进入时精确展开源码。
- **纯净阅读**：由 `marked` 渲染的出版级只读视图，支持直接浏览器打印为 PDF。
- **源码视图**：关闭 Live Preview 装饰，回归纯粹等宽/无衬线 Markdown 源码编辑。

常用快捷键（克制、符合直觉）：

| 快捷键 | 功能 |
| :--- | :--- |
| `Cmd/Ctrl + S` | 保存至磁盘（原子写盘） |
| `Cmd/Ctrl + K` | 呼出极简命令面板（模糊搜索全部动作） |
| `Cmd/Ctrl + E` | 切换 Live Preview / 纯净阅读 |
| `Cmd/Ctrl + Shift + M` | 切换源码视图 |
| `Cmd/Ctrl + \` | 切换打字机居中 / 当前段专注模式 |

### 3. 隐形 HUD 与微交互

- **无常驻工具栏、无常驻底部状态栏**；打字时所有边缘控件自动淡出，鼠标移动或悬停才轻柔显现。
- 顶部极简角落：文件名 + 未保存小圆点、视图切换图标、命令面板入口。
- 边缘细微大纲刻度（按需展开目录浮层，不长期占视野）。
- 智能编辑辅助：列表/引用自动续行、回车退出空列表、选中文字粘贴 URL 自动包裹为 `[text](url)`、点击任务列表复选框直接改写源码 `- [ ]` / `- [x]`。
- 字数统计仅在命令面板或悬停角落安静展示。
- 支持一键导出自包含 `.html` 文件（内联精简排版 CSS）。

---

## 五、 明确的非目标（Non-goals）

为了守住极简、克制与单二进制定位，以下内容**明确排除**：

- ❌ 账号、云同步、数据库、多人协作
- ❌ 常驻双栏文件管理器 / 知识库双链图谱
- ❌ 富文本工具栏按钮海
- ❌ 插件市场与主题商店
- ❌ 首版内塞入 Mermaid / KaTeX / 全语言高亮包（避免破坏体积与启动速度；后续如有需要可作为独立可选构建变体评估）

---

## 六、 建议目录结构

```text
md_edit/
├─ docs/
│  └─ design.md            # 本文档
├─ third_party/            # 预打包、固定版本的离线前端库
│  ├─ codemirror.bundle.js # CodeMirror 6 + lang-markdown 精简单文件
│  └─ marked.min.js        # marked 压缩版 (~35 KB)
├─ web/                    # 被 include_str! 内嵌的前端界面（原生 HTML/CSS/JS）
│  ├─ index.html
│  ├─ styles/
│  │  ├─ tokens.css        # 亮暗配色、字体栈、排版变量
│  │  ├─ app.css           # 布局、隐形 HUD、命令面板、Live Preview 样式
│  │  └─ print.css         # 打印与 PDF 排版
│  └─ js/
│     ├─ app.js            # 入口与全局状态
│     ├─ editor.js         # CodeMirror 6 初始化与 Live Preview 扩展
│     ├─ reader.js         # marked 阅读模式与 HTML 导出
│     ├─ api.js            # 与本地 Rust 服务通信（读写、token、mtime）
│     └─ ui.js             # 隐形 HUD、命令面板、大纲刻度、轻提示
├─ src/
│  ├─ main.rs              # CLI 入口、资源内嵌、启动服务与打开浏览器
│  ├─ http.rs              # 极简 std HTTP/1.1 服务与路由
│  └─ file_io.rs           # 原子写盘、mtime 检查、安全资源托管（防路径穿越）
└─ Cargo.toml              # 0 外部 crate 依赖
```

---

## 七、 分阶段落地路线

### Phase 1：最小闭环（能编译、能跑、单二进制）
- 初始化 `Cargo.toml`（0 crate 依赖）与 `src/main.rs` / `src/http.rs` / `src/file_io.rs`。
- 实现 `md [file.md]` 启动本地服务、Token 校验、原子读写、安全资源托管、自动打开浏览器。
- 引入 `third_party/` 的 `marked.min.js` 与 `codemirror.bundle.js`（或先用最简编辑核心跑通链路，再接入 CM6）。
- 完成现代无衬线冷峻亮/暗主题、Live Preview / 纯净阅读 / 源码基础切换与 `Cmd/Ctrl + S` 保存。

### Phase 2：灵魂体验（Live Preview 与克制交互）
- 完善 **Live Preview** 装饰规则：标题、粗斜体、删除线、行内代码、链接、引用、列表、任务清单勾选、分割线、图片内联预览。
- 完成打字自动隐退的 HUD、命令面板（`Cmd/Ctrl + K`）、打字机居中/段落专注模式。
- 完成智能编辑辅助（列表续行、粘贴 URL 成链、中文 IME 边界测试）。
- 完成浮动大纲刻度与按需字数统计。

### Phase 3：打磨与分发（简洁而不简单）
- 完善表格排版与 `@media print` 出版级 PDF 打印样式。
- 实现一键导出自包含 `.html`。
- 优化 `md` 二进制体积与启动速度，验证 Windows / macOS / Linux 交叉编译。

---

## 八、 质量与安全红线

- **零外网请求**：浏览器 DevTools Network 面板除 `127.0.0.1` 本地请求外为 0。
- **路径安全**：`/asset/*` 严禁越出当前 `.md` 所在目录（防范 `../` 与符号链接逃逸）。
- **API 防护**：所有 `/api/*` 请求必须携带当前进程启动生成的随机 Token。
- **数据安全**：保存采用临时文件 + 原子重命名；打开未修改直接保存，文件内容 100% 字节一致。
- **IME 红线**：重点验证拼音输入法在标题、粗体、列表、行内代码边界处的 Live Preview 表现，绝不吞字、不跳光标。
- **体积目标**：最终 `md` 单二进制控制在 **2–3 MB 以内**，本地启动首屏渲染 `< 100ms`。
