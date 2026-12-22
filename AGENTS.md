# R2Gate 项目约束

## 项目边界

- 当前版本为 **v2026.12.22.02**；版本控制统一采用日期格式 `vYYYY.MM.DD.NN`（同日发布按 `01`、`02` 递增）。
- 只维护 R2 文件读取鉴权与 S3 Compatible API 上传功能。
- 不增加 JWT、登录、数据库、KV、D1、后台、Presigned URL、角色或多用户系统。
- 不保留或跟踪 `pages-dist/`、`design-demos/`、`direction-approved.md` 与 `.vscode/`（`.vscode/` 已加入 `.gitignore` 并从 GitHub 移除）。

## 运行时与配置

- **`dist/_worker.js` 是唯一的 Worker 运行时源码**（`wrangler.toml` `main = "dist/_worker.js"`；Workers 控制台直接粘贴 `dist/_worker.js`；Pages Direct Upload 上传 `dist` 目录）。
- **`functions/_middleware.js` 仅做 Cloudflare Pages 全路径转发**（直接调用 `dist/_worker.js` 且不调用 `context.next()`，确保 Git 集成留空构建命令与输出目录时不泄露仓库静态文件）。
- R2 Binding 名称固定为 **`BUCKET`**。
- 仅支持以下精简变量名（不向后兼容旧变量名）：
  - **`KEYS`**：必填普通文本变量，仅支持单行或多行 JSON 对象（不再支持逐行 `path: secret`、`path = secret` 或 `#` 注释等其他格式）。键与值均须为非空（非纯空白）字符串且不超过 `4096` 字符；公开对象直接省略，全公开用 `{}`。
  - **`TOKEN`**：必填普通文本变量，最长 `128` 字符且不含首尾空白，仅用于全部文件浏览页口令鉴权。
  - **`TZ`**：可选普通文本变量，默认 `Asia/Singapore`（表头显示 `GMT+8`），须为有效 IANA 时区。
- 任意路由在进入业务逻辑前均须一次收集并展示全部配置问题（缺失或无效返回 `500`）；配置有效时，访问无参数首页 `/` 以 `302` 重定向至 `/_files`（与 `/_status` 对称），`/_status` 展示 Status 页面并返回英文 `R2Gate is running successfully.`。

## 路由与安全约定

- `/` 在配置有效且不带查询参数时返回 `302`（`Location: /_files`，附带 `private, no-store`、`no-referrer`、`nosniff`、`noindex` 与 CORS 头，不读取 R2）；携带任何查询参数（含 `/?token=...`、`/?object=...` 等）均返回 `400` 且不得读取 R2。
- `/_files` 提供文件列表浏览（未带 `token`/`sig` 时仅列出公开对象；仅支持 `/_files?token=<口令>` 或 `/_files?cursor=<游标>&sig=<签名>` 列出全部对象）；分页链接固定使用 `/_files`，后续页使用 `TOKEN` 签发的 cursor 专用 HMAC-SHA-256 签名参数 `sig`（复用同一 `CryptoKey`），不得在分页链接中重复 `TOKEN`。
- 保留 `/<Object Key>?key=<访问密钥>` 直链与 `/_files?object=<Object Key>&key=<访问密钥>` 查询页链接，首个查询分隔符固定为 `?`。
- `/_files?object=...` 拒绝携带 `token`、`cursor`、`sig` 参数。
- `/_status` 返回服务就绪状态页（`R2Gate is running successfully.`）。
- 直链路径按标准百分号编码解码，失败、为空或超过 `4096` 字符返回 `400` 且不得读取 R2。
- 携带且仅携带一个 `download=1` 时返回 `Content-Disposition: attachment`（RFC 5987 转义）；重复或其他值返回 `400` 且不得读取 R2。
- 受保护对象必须且只能携带一个 `key` 参数；密钥、`TOKEN` 与分页签名 `sig` 均使用定长 SHA-256 摘要 + 常数时间比较，失败不得读取 R2。
- 所有响应返回 `Access-Control-Allow-Origin: *`、`Access-Control-Allow-Methods: GET, HEAD, OPTIONS` 和 `Access-Control-Max-Age: 86400`；`OPTIONS` 返回 `204` 且不读取 R2。
- 对象与图标响应统一返回 `X-Content-Type-Options: nosniff`；对象响应在元数据存在时补充 `ETag`、`Content-Length` 与 `Last-Modified`，受保护响应额外返回 `private, no-store` 与 `no-referrer`。
- 列表查询单次 `BUCKET.list({ limit: 200, include: ["httpMetadata"] })` 不做 N+1 读取；`truncated=true` 时须校验非空、合规且不同于当页的 `cursor`，否则返回 `500`。
- 全部 HTML 响应标题统一为 `R2Gate`，启用 `no-referrer`、`nosniff`、`DENY` 与严格 CSP（含 `connect-src 'self'` 以支持同源无刷新 SPA 导航）；内联脚本 `APP_SCRIPT` 仅通过固定 SHA-256 哈希授权，修改脚本须同步更新哈希。
- UI 规范详见 [WEB_UI_DESIGN.md](WEB_UI_DESIGN.md)；源码与文档通过 `.gitattributes` 统一为 LF，防止 Windows 检出破坏 CSP 哈希与内置 `LICENSE` 匹配。

## Python 上传脚本

- 所有 Python、pip 与测试命令默认使用 `.venv\Scripts\python.exe`。
- `upload_r2.py` 依赖 `boto3>=1.36,<2`，显式配置 S3v4 与 `when_required` 校验和选项以兼容 R2。
- 拒绝以 `/` 开头或超过 `4096` 字符的 `R2_OBJECT_KEY`；使用去除首尾空白后的配置值。
- `Content-Type` 优先按 R2 Object Key、其次按本地文件名判断，`MIME_TYPE_OVERRIDES` 覆盖跨平台差异后缀，未知类型回退为 `application/octet-stream`。

## 安全与发布

- `config.json`、`.venv`、`.vscode/`、`.env*`、`.dev.vars*` 和真实凭据不得提交。
- 发布或推送前核查 `git status`、`git diff --cached` 与 `git ls-files`。
- 未经明确请求，不部署 Cloudflare 或修改真实 R2 对象。

## 验证

- JavaScript：`node --check dist/_worker.js` 与 `node --check functions/_middleware.js`
- Worker 测试：`node --test tests/test_worker.mjs`
- Python：`.venv\Scripts\python.exe -m pip check`
- Python 测试：`.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -v`
- 配置校验：解析 `config.example.json` 与 `wrangler.toml`
- 差异检查：`git diff --check`
- 本地预览：`node scripts/preview.mjs`（仅监听 `127.0.0.1:8799`，使用模拟数据）
