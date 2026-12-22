# R2Gate · 网页端设计规范

本文档记录 **R2Gate v1.0.0** 网页端（`/` Status 与 `/_files` Files）的视觉风格、排版布局、色彩语义、交互动效与响应式适配约定。

## 设计理念

- **面向最终用户，克制直观**：只展示运行状态与文件浏览所需信息，不引入上传、删除、登录、统计或后台管理入口。
- **双页独立，视觉统一**：Status 与 Files 为两个独立路由页面，共用 `1120px` 最大内容宽度、顶栏、导航栏、橙色数据库图标、浅暗双主题与内置 MIT License 弹窗。
- **零外部依赖**：HTML、CSS、SVG 与轻量 UI 脚本全部内嵌于 [dist/_worker.js](dist/_worker.js)，不请求外部字体、图片或 CDN 脚本。

## 色彩与状态语义

基于 Material Design 3 紫色主色系，默认跟随系统 `prefers-color-scheme`，手动切换保存至 `localStorage`（`r2gate-theme`）：

| 语义 | 暗色（默认变量） | 浅色（`[data-theme="light"]`） | 使用场景 |
| --- | --- | --- | --- |
| 背景 / 容器 | `#121218` / `#191920` / `#202029` / `#292832` | `#fef7ff` / `#f7f2fa` / `#f3edf7` / `#ece6f0` | 页面背景、顶栏、侧栏、列表与弹窗层级 |
| 主色 (`primary`) | `#cbc2ff` / 容器 `#4c3f78` | `#6750a4` / 容器 `#eaddff` | 导航激活态、表头、操作按钮、焦点轮廓 |
| 成功 (`success`) | `#a9efca` / 容器 `#143c2c` | `#286a48` / 容器 `#b6f2cc` | Status 就绪态、`Public Access` 与 `Public` 徽标 |
| 警示 (`warning`) | `#f4d06f` / 容器 `#4d4112` | `#715c00` / 容器 `#ffdf90` | `Protected Access`、`Protected` 徽标与密钥提醒条 |
| 错误 (`error`) | `#ffb4ab` / 容器 `#5f1717` | `#b3261e` / 容器 `#f9dedc` | 4xx / 5xx 错误状态卡片 |

## 总体布局与导航

- **顶栏**：桌面端高 `72px`、移动端高 `56px`；左侧为橙色数据库图标与 `R2Gate` 标识，右侧为 `44×44` 圆形亮暗主题切换按钮。
- **导航栏**：桌面端左侧 `88px` rail、移动端底部导航栏（兼容 `env(safe-area-inset-bottom)`），固定四项：`Status`、`Files`、`License`（奖章图标，打开页内弹窗）、`GitHub`。
  - `5xx` 配置或服务端错误页禁用 `Files` 导航；`4xx` 请求错误页保持 `Files` 可用。
- **主区域**：居中显示，最大宽度 `1120px`；Status 在桌面视口中纵向居中。

## 页面规范

### 1. Status（`/` 与错误页）

- **就绪态**：绿色状态卡片，显示 `R2Gate is running successfully.` 与 `READY` 徽标。
- **配置错误态（`500`）**：一次列出全部已发现的配置问题；右侧显示 `ERROR 500`。
- **请求错误态（`400` / `403` / `404` / `405`）**：标题旁标注 `Request error`，保留 `Files` 导航方便返回。

### 2. Files（`/_files`）

- 顶部标题为 `Public files` 或 `All files`，右侧标签分别为绿色 `Public Access` 或黄色 `Protected Access`（与列表中 `Public` / `Protected` 徽标共用主题变量）。
- 授权查看全部文件时，列表上方显示黄色安全提示 `Protected links contain an access key.`，页面正文绝不显示 `TOKEN` 或明文密钥列表。
- **桌面端表格列顺序**：图标 | `Object key` | `Access` | `Type` | `Size` | `Uploaded (GMT+8)` | `Copy` | `Open` | `Download`。
  - 自定义 `TZ` 时表头显示对应 IANA 时区名。
  - 文件名区域仅用于展示信息，操作入口统一放在 `Copy` / `Open` / `Download` 按钮。
- **Copy 行为**：复制对应 `Open` 的完整绝对链接（受保护对象保留 `key`，不包含 `token`、`sig` 或 `download=1`）。安全上下文优先使用 Clipboard API，不支持时回退至只读临时文本框；无论成功或失败均在底部 Toast 提示。
- **分页**：每页最多 200 项，仅当存在下一页时显示右下角（移动端全宽）`Next page →` 按钮。

### 3. License 弹窗

- 使用原生 `popover` 承载，直接内嵌仓库 [LICENSE](LICENSE) 的 MIT 许可全文，不跳转外部页面。
- 支持关闭按钮、`Esc` 键与点击遮罩背景关闭。

## 响应式与移动端适配

| 断点 | 布局规则 |
| --- | --- |
| `> 1240px`（桌面） | 完整紧凑列表，操作按钮显示图标与文字，行悬停高亮 |
| `761px – 1240px`（平板） | 隐藏表头与文件图标；单行布局：左侧文件名 + 单行元数据（`type · size · date`），右侧 `Public`/`Protected` 徽标与 3 个 `44×44` 纯图标按钮 |
| `<= 760px`（手机） | 顶栏压缩至 `56px`，导航转为底部栏，隐藏 `eyebrow`；标题与 `Public Access` / `Protected Access` 同行紧凑排布；列表切换为 **2 行网格卡片**（首行：文件名左 + `Public`/`Protected` 徽标右对齐；次行：类型·大小与上传时间两行元数据左 + `Copy` / `Open` / `Download` 3 个 `40×40` 圆形按钮右对齐），确保 `320px` 宽度下无横向滚动且 `Protected` 徽标不被挤压 |

## 安全、可访问性与动效

- 内联 UI 脚本仅通过固定 CSP SHA-256 哈希授权（禁止 `script-src 'unsafe-inline'`），禁止将对象名或凭据写入脚本体。
- 提供 `Skip to content` 跳转链接与高对比度 `:focus-visible` 焦点轮廓；非模态 `popover` 弹窗不声明 `aria-modal="true"`。
- 状态与操作同时使用图标和文本指示，并尊重 `prefers-reduced-motion: reduce`。

## 验证清单

- 桌面（`1440px`）、平板（`1024px`）、手机（`390px`）与超窄屏（`320px`）下亮暗双主题均无横向滚动、按钮不重叠。
- 移动端 `Public` / `Protected` 徽标与文件名同行右对齐，`Copy` / `Open` / `Download` 位于右下角并与元数据同行。
- 修改 `APP_SCRIPT` 后必须同步更新 `PAGE_HEADERS["content-security-policy"]` 中的 SHA-256 哈希并通过 `tests/test_worker.mjs`。
