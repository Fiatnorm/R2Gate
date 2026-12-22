# R2Gate v2026.12.22.02

[![CI](https://github.com/Fiatnorm/R2Gate/actions/workflows/ci.yml/badge.svg)](https://github.com/Fiatnorm/R2Gate/actions/workflows/ci.yml)

R2Gate 是运行在 Cloudflare Workers 或 Cloudflare Pages 上的轻量 R2 文件访问网关。它按路径提供公开或带密钥的文件直链与网页浏览，并附带一个 Python 脚本用于通过 S3 Compatible API 上传文件。

> 版本号采用日期格式 `vYYYY.MM.DD.NN`（同日发布按 `01`、`02` 递增）。

## 核心特性

- **双平台单文件**：Cloudflare Workers（控制台粘贴 / Wrangler CLI）与 Cloudflare Pages 共用单个 [dist/_worker.js](dist/_worker.js)。
- **文件访问鉴权**：公开直链、受保护密钥直链、强制下载（`download=1`）与全局跨域读取（CORS）。
- **轻量无刷新浏览**：无参数访问 `/` 自动 `302` 跳转至 `/_files` 文件页（与 `/_status` 状态页对称），浏览器标题栏统一为 `R2Gate`；侧栏保留 `Status` 在 `Files` 上方的顺序，页面切换与分页采用无刷新 SPA 导航，点击左上角 `R2Gate` 图标可整页刷新返回 `/_files`，支持浅暗双主题、一键复制链接与移动端正圆形纯图标操作按钮。
- **S3 兼容上传**：本地 Python 脚本通过 R2 S3 Compatible API 创建或覆盖对象，自动识别常见 MIME 类型。

## 快速部署

### 方式一：Cloudflare Workers（控制台粘贴，最简单）

1. 在 Cloudflare 控制台创建 Worker，将 [dist/_worker.js](dist/_worker.js) 全文粘贴并部署。
2. 进入 **Settings → Bindings**，添加 R2 Bucket，变量名固定填写 **`BUCKET`**。
3. 进入 **Settings → Variables and Secrets**，添加以下文本变量：
   - **`KEYS`**（必填）：受保护文件的访问密钥配置。
   - **`TOKEN`**（必填）：查看全部文件的浏览口令（最长 128 字符，不含首尾空格）。
   - **`TZ`**（选填）：显示时间的 IANA 时区，默认 `Asia/Singapore`（`GMT+8`）。
4. 重新部署后访问 Worker 地址会自动跳转至 `/_files` 文件列表页；访问 `/_status` 显示 `R2Gate is running successfully.` 即表示配置就绪。

### 方式二：Cloudflare Workers（Wrangler CLI）

修改 [wrangler.toml](wrangler.toml) 中的 `bucket_name`、`KEYS` 与 `TOKEN`，然后运行：

```powershell
npx wrangler deploy
```

### 方式三：Cloudflare Pages

- **Git 集成**：Framework preset 选择 `None`，构建命令与输出目录留空（内置 [functions/_middleware.js](functions/_middleware.js) 会接管所有请求并转发至 `dist/_worker.js`，不泄露仓库文件）。
- **Direct Upload**：直接上传 `dist` 目录或其 ZIP。

部署后在 Production（及所需 Preview）环境中添加与 Worker 相同的 `BUCKET`、`KEYS`、`TOKEN` 和选填 `TZ`，重新部署即可。

## 配置说明

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | :---: | --- |
| `BUCKET` | R2 Binding | 是 | 绑定的私有 R2 存储桶，名称固定为 `BUCKET` |
| `KEYS` | 文本变量 | 是 | 受保护文件与访问密钥映射；全公开时填 `{}` |
| `TOKEN` | 文本变量 | 是 | 查看全部文件的自定义口令（最长 128 字符，不含首尾空格） |
| `TZ` | 文本变量 | 否 | IANA 时区名称，默认 `Asia/Singapore`（页面显示 `GMT+8`） |

### `KEYS` 写法

仅支持**单行或多行 JSON 对象**（其他格式一律拒绝并返回配置错误），键为 R2 Object Key，值为非空访问密钥（均不超过 4096 字符）。公开对象直接省略，全公开填 `{}`：

```json
{
  "DanFeng_bestip.txt": "fzj35lv4t3",
  "RackNerd-AGX-Router.txt": "0xdc16316v",
  "folder/report.pdf": "my-secret-key"
}
```

单行写法示例：

```json
{"DanFeng_bestip.txt":"fzj35lv4t3","RackNerd-AGX-Router.txt":"0xdc16316v"}
```

## 使用方式

### 文件访问与下载

```text
# 公开直链
https://example.com/files/public.txt

# 受保护直链
https://example.com/files/private.txt?key=file-key

# 强制下载（末尾加 download=1）
https://example.com/files/public.txt?download=1
https://example.com/files/private.txt?key=file-key&download=1

# 含特殊字符的文件名建议使用查询页链接
https://example.com/_files?object=files/private.txt&key=file-key
```

- 未写入 `KEYS` 的文件均可公开读取；受保护文件必须提供唯一且匹配的 `key`。
- 所有响应附带 `Access-Control-Allow-Origin: *`，可供任意来源的浏览器脚本读取。

### 网页浏览与状态检查

```text
# 首页（无参数时 302 跳转至 /_files；带查询参数返回 400）
https://example.com/

# 公开文件列表
https://example.com/_files

# 全部文件（含受保护文件；仅支持 /_files?token=... 规范形式）
https://example.com/_files?token=your-token

# 服务状态页
https://example.com/_status
```

- 点击操作按钮即可 **Copy**（复制打开链接）、**Open**（浏览器打开）或 **Download**（触发下载）。
- 桌面端完整显示 `application/octet-stream` 等常见 MIME 类型；超长类型自动保留更具辨识度的子类型后缀（悬停可查看完整值）。
- 移动端与平板端操作按钮以正圆形纯图标显示，紧凑清晰且无横向溢出。
- `TOKEN` 不会显示在页面中，翻页时通过 HMAC-SHA-256 签名参数 `sig` 维持授权，不在地址栏重复 `TOKEN`。
- 点击右上角按钮可切换浅色与深色主题（首次跟随系统，手动选择保存在浏览器本地）。

## 上传文件

1. 首次准备 Python 环境与本地配置：

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   Copy-Item .\config.example.json .\config.json
   ```

2. 在本地 `config.json` 中填入 R2 Account ID、S3 API 密钥、存储桶名、`LOCAL_FILE` 与 `R2_OBJECT_KEY`（不要以 `/` 开头）。
3. 执行上传：

   ```powershell
   .\.venv\Scripts\python.exe .\upload_r2.py
   ```

脚本会自动识别常见文件类型（优先按 `R2_OBJECT_KEY` 后缀，其次按本地文件名），并在上传后提示 `[CREATE]` 或 `[UPDATE]`。

## 安全提示

- 保持 R2 存储桶为私有状态，避免通过 `r2.dev` 或自定义域名绕过 R2Gate。
- 不要提交 `config.json`、`.env*`、`.dev.vars*`、`.vscode/` 或任何真实密钥。
- `KEYS` 与 `TOKEN` 会出现在访问链接和浏览器历史中，请避免过于简单的口令，也不要复用重要密码。
- 修改 `TOKEN` 不会使已发出的单文件链接失效；如需撤销单文件链接，请修改 `KEYS` 中对应密钥。

## 项目结构

| 路径 | 说明 |
| --- | --- |
| [dist/_worker.js](dist/_worker.js) | Workers 与 Pages 共用的单文件运行时入口 |
| [functions/_middleware.js](functions/_middleware.js) | Cloudflare Pages 全路径转发中间件（留空输出目录即可） |
| [upload_r2.py](upload_r2.py) | R2 S3 Compatible API 上传脚本 |
| [wrangler.toml](wrangler.toml) | Wrangler 部署配置示例 |
| [config.example.json](config.example.json) | 上传脚本配置示例 |
| [scripts/preview.mjs](scripts/preview.mjs) | 本地模拟数据预览服务（`http://127.0.0.1:8799`） |
| [tests/](tests/) | Worker 与上传脚本回归测试 |
| [WEB_UI_DESIGN.md](WEB_UI_DESIGN.md) | 网页端视觉与交互设计规范 |
| [AGENTS.md](AGENTS.md) | 开发与维护约定 |
| [LICENSE](LICENSE) | MIT License |

## 问题反馈

遇到配置问题时，访问首页 `/` 或 `/_status` 查看页面列出的具体提示。提交反馈前请移除真实 `TOKEN`、访问密钥与 S3 凭据：[GitHub Issues](https://github.com/Fiatnorm/R2Gate/issues)

## 许可证

项目以 [MIT License](LICENSE) 发布。

## 免责声明

本项目仅供学习与技术交流使用。部署和使用须遵守 Cloudflare 平台条款以及所在地适用的法律法规；作者不对使用者的不当行为及其后果承担责任。
