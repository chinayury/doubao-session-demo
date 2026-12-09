# doubao-session-tool v0.1.0

> 开发者：智维ITMSKY
> 版权：Copyright (C) 2026 智维ITMSKY
> 官网：http://www.itmsky.com
> 许可证：GNU Affero General Public License v3.0 or later（AGPL-3.0-or-later，见 [LICENSE](./LICENSE)）
> SPDX-License-Identifier: AGPL-3.0-or-later
>
> 本程序是自由软件：你可以遵照 GNU Affero 通用公共许可证第3版或后续版本的规定，重新分发和/或修改它。
> 本程序旨在广泛共享，但不提供任何担保；甚至不包含适销性和特定用途适用性的默示保证。
> 详情请参阅 GNU Affero General Public License。
> 如果你修改本程序并通过网络向公众提供服务（SaaS、Web、API等在线服务），你必须向该服务的使用者提供对应修改后的完整源代码。
> 你应当随本程序一同收到 GNU Affero General Public License 的副本；如未收到，详见 https://www.gnu.org/licenses/。

> Node.js 单文件零依赖 CLI + HTTP 控制台 · Python Tk GUI 单机版 · Docker Compose 服务器版
> 版本 v0.1.0（2026-11-18 全新基线：本版本为干净初始版，包含此前全部功能积累——六层流水线 + 发布链路 +
> 租户用户体系 + 同类项目借鉴落地成果；版本号锁定 v0.1.0，后续按同版本增补演进）。
> 权威版本号：`TOOL_VERSION` 常量（Node: `doubao_session_tool.mjs`；Python: `doubao_gui/setting.py`）——
> 实测请跑 `node scripts/docs_truth_check.mjs`（tool_version_mjs / tool_version_py），不要按行号找（行号会漂移）。

把豆包（web 版）会话封装成一条可重复运行的流水线：**采集 → 爬取 → 解析 → 渲染 → 验证 → 清理**，
并延伸到**发布**：采集导出的文档一键转成 WordPress 区块编辑器（Gutenberg）文章，图片自动转存 MinIO
（`publish`，见 [docs/PUBLISH.md](./docs/PUBLISH.md)）。两个核心目标：自动生成分享链接（`collect --auto`），
验证通过后再删除（`run --auto` / `batch`）。

- Node 入口：`doubao_session_tool.mjs`（单文件 ESM，零第三方依赖）+ `wordpress_publish.mjs`（发布引擎，纯 Node 内置模块）
  ⚠ **源码形态说明**：本仓库**不含 src/ 与 templates/**（历史周期的模块化拆分件保留在上游开发仓）——
  主文件 `doubao_session_tool.mjs` 即唯一源码事实源，改动请直改主文件并重过门禁
  （selftest / check_fe / fe_idcheck / fe_tabcheck / smoke 系列）。
- Python GUI：`doubao_gui/`（Tk 桌面界面，17 个顶层 .py（含 `__init__.py`；`feature_manifest.py` / `test_runner.py` 功能清单与 runner 为收尾轮新增）+ 5 个分包 `__init__.py`——buffer/db/dedup/network/utils，递归合计 22 个 .py；数据格式与 Node 完全互通）
- Docker Compose：服务器一键部署，内置 Chromium + Xvfb + noVNC（容器非 root 运行 Chromium，UID 1000）

实测规模（2026-11-18 实测，口径与实时值以 `node scripts/docs_truth_check.mjs` 为准）：
CLI **18 个子命令**（`KNOWN_COMMANDS`：init / collect / crawl / export / publish / verify / verify-package / report / login /
probe / scan / delete / run / batch / account / reset / serve / selftest）、
HTTP 端到端 **43 条路由**（口径「路径判定分支去重」：`serveRouteInner` 35 + `authHandleRouteInner` 8；
「唯一路径串」口径得 40（/api/admin/ 伞路由吞并 settings、overview 两条子路由），两口径不得混用，详见 docs_truth_check 头注）、
访问控制 **L0–L4 五层**（详见下文「访问控制五层」）、
Node selftest **19 步**（12 主步 + 7 子步 8.5/8.7/8.8/8.9/9.5/11.5/12.2，`step(` 计数；静态 `check(` 计 440 项
（含 12 项静态回归锚点 + 16 项通知/保留策略断言 + 6 项错误分类/完整性账本断言 + 3 项定时发布时区断言 + 3 项设置白名单断言 + 8 项便携清单/队列时间断言 + 4 项 ZIP 恢复验证断言），2026-12-09 实跑 **459 项 OK / 0 FAIL**——
静态与运行数不一致系循环展开，引用时注明口径）、
Python selftest **24 步**（静态 `check(` 计 303 项——docs_truth_check 口径含 `def check(` 定义行，
「调用点」口径略少，见 docs/ACCEPTANCE-v0.1.0.md 口径注；2026-12-09 实跑 **313 项 OK / 0 FAIL**）、
主文件 13,897 行 / 844,495 字节、内嵌前端 CONSOLE_HTML 1,987 行 / 73,318 字符。

环境要求：Node.js ≥ 21（`serve` 的 SSE 与 CDP 客户端依赖内置全局 WebSocket）；Python 端 ≥ 3.9 +
`websocket-client>=1.6,<2`（requirements.txt）。

---

## 快速开始

三种形态各自最短可跑命令（完整教程见 [docs/DEPLOY-v0.1.0.md](./docs/DEPLOY-v0.1.0.md)）：

### 形态一 · Node CLI + 本地控制台

```bat
:: 离线演示（不碰网络，先验证工具本身）
node doubao_session_tool.mjs selftest                  :: 端到端自测（19 步；断言数实测：node scripts/docs_truth_check.mjs；2026-12-09 实跑 459 项全过）
node doubao_session_tool.mjs init                      :: 生成示例数据
node doubao_session_tool.mjs run --auto                :: 全自动（mock 采集 + 模拟云端删除）
node doubao_session_tool.mjs verify-package <zip路径> [--deep] :: 校验 ZIP；--deep 在隔离临时目录恢复验证

:: 本地控制台（默认端口 8787 = SERVE_DEFAULT_PORT，仅绑定 127.0.0.1 时无需口令）
node doubao_session_tool.mjs serve                     :: 浏览器访问 http://127.0.0.1:8787

:: 真实网页模式
node doubao_session_tool.mjs login                     :: 弹专属 Chrome，登录一次 Cookie 永久保存
node doubao_session_tool.mjs run --auto --collector cdp --dry-run    :: 预演
node doubao_session_tool.mjs run --auto --collector cdp --auto-delete :: 正式全自动（含网页端删除）

:: 发布到 WordPress（详见 docs/PUBLISH.md）
node doubao_session_tool.mjs publish --all             :: 已导出/已验证文档 → WP 区块文章（图片自动转存 MinIO；候选=exported 或 verified，见 cmdPublish 候选筛选）
node doubao_session_tool.mjs publish --id a001         :: 发布指定会话；--dry-run 只转换预览；--force 更新已发文章
```

> 发布功能一句话：把采集导出的 Markdown 转成 **WordPress 区块编辑器（Gutenberg）原生块**发布成文章，
> 文档里的图片自动上传 **MinIO 对象存储**并把正文 URL 重写为直链（同图按内容哈希去重、绝不覆盖已有对象；
> 私密文档的图片走 WP 媒体库/预签名 URL，不进匿名桶）。已发布文档重跑自动跳过（幂等），
> 配置在工作区 `publish.json`（含密钥，已列入 .gitignore；支持 `publish.json.enc` AES-256-GCM 加密落盘）。

### 形态二 · Python GUI 单机版

```bat
:: 打包好的单文件 exe（分发首选，双击即用）
doubao_gui\dist\DoubaoSessionTool.exe

:: 本机有 Python 直接跑（或双击 doubao_gui\run.vbs，无黑框）
py -X utf8 doubao_gui/doubao_gui.py
```

处理流水线页「05 · 发布」：导出文档一键发布到 WordPress（区块编辑器格式，图片自动转存 MinIO 直链），
配置见 [docs/PUBLISH.md](./docs/PUBLISH.md)。

浏览器运行时解析顺序（`doubao_gui/browser.py` 的 `find_browser`）：`CHROME_PATH` 环境变量 → 应用自身
`runtime/`（绿色便携随目录搬移）→ 系统 Chrome → 系统 Edge；都没有时首次启动弹「下载浏览器运行时」对话框
（**官方源自动下载**，SHA256 防篡改校验，清单实测 205,614,867 字节 ≈ 196 MB，只下一次）。
`doubao_gui/browser_runtime.json` 的 `mirrorSources` 是**预留的备用镜像直链**（当前 `url` 为空待填；
填入与官方 zip 字节一致的 https 直链后即可双源自动切换，SHA256 校验不过会自动弃用该源）。

### 形态三 · Docker Compose 服务器版

```bash
cp .env.sample .env        # 放开监听时必填 ALLOW_HOST=<实际访问的 IP/域名>
docker compose up -d --build
docker compose logs -f     # 看启动横幅与口令提示
```

访问 `http://<服务器IP>:8788`（控制台，compose 显式 `command: serve --port 8788`）；扫码登录走 `http://<服务器IP>:6080/vnc.html`。
**注意：8787 是 Node 本机 serve 的默认端口（`SERVE_DEFAULT_PORT`），8788 只出现在 Docker 部署。**
镜像为 node:22-bookworm-slim + chromium + 中文字体 + xvfb/x11vnc/novnc/websockify/tini，挂载 `./data:/data`；
容器健康检查探 `/api/health`（免鉴权、只暴露版本与任务水位计数 tasksRunning/tasksQueued，不含工作区/账号信息）；`docker stop` 走 SIGTERM 优雅停机（运行中任务落账改判 failed 后退出）。

---

## 控制台：两区域八页

`serve` 启动后访问 `http://127.0.0.1:8787`。控制台不是「一页滚完」，而是两个独立区域、同一时刻只显示一页
（作业区 01-05 为 `data-area="work"`，管理区 06-08 为 `data-area="admin"` 且**静态隐藏**）；
每页底部有「下一步 →」流程条（`data-next`），页与页之间按工作流串联。

> **视觉体系（2026-11-17 改版）**：控制台与 Python GUI 统一采用「墨玉 · 暖杏」（InkJade · Session Atelier）
> 浅色主题——暖杏纸底、墨玉青主色、赭金点缀、衬线标题、方角编号章、双线分隔；无暗色主题、无背景图。
> 功能、交互、id/接口契约与旧版完全一致（前端 id 共 157 键，`fe_idcheck` / `fe_tabcheck` 门禁全绿）。

### 作业区（所有登录用户）

| 页 | 做什么 |
|---|---|
| **01 账号接入** | 每账号一台专属浏览器：登录一次长期复用，Cookie 持久化到隔离 profile；登录检查 / probe 校准 |
| **02 流水线作业** | 按 扫描 → 采集 → 爬取 → 验证 → 清理 顺序推进；含发布到 WordPress、生成下载包、分批全自动、半自动 / 演示全自动（mock）/ 真实全自动（含删除）；同一账号同一时刻只允许一个任务在跑 |
| **03 数据台账** | 状态统计、云端会话清单与导出产物一览（每 5 秒自动刷新） |
| **04 事件日志流** | 服务端实时推送：先回放历史记录再持续追加，连接自动保活；操作审计查看器 |
| **05 执行队列** | 任务按账号排队执行，不同账号之间并行推进；分别显示排队等待与执行时长，并按最近 60 分钟完成量估算积压清空时间（无样本显示“样本不足”）；运行中任务显示当前步骤与「N 分未动」最近活动标记（卡死可见性，超 5 分钟提示） |

### 管理区（仅管理员，登录后页签才开闸）

| 页 | 做什么 |
|---|---|
| **06 危险操作** | 清空业务数据（保留登录态）/ 深度重置（含登录态，可作用于所有账号）；执行前必须键入大写 DELETE |
| **07 成员与租户** | 创建用户（临时密码一次性返回并强制首次改密）、重置密码、启用/禁用、换绑账号；每位成员绑定一个工作区账号，数据互相隔离 |
| **08 系统管理** | 系统状态与参数、各工作区数据量、全局任务与审计检索；配置保存后立即生效，无需重启 |

- 普通用户即使手改地址栏 `#sec-admin` 也会被前端硬闸落回作业台（`adminOnlyPage(id) && !isAdmin() → sec-access`）；
  服务端 `/api/admin/*` 路由组另有白名单式管理员闸（`SERVE_ADMIN_ROLES = {"admin","owner"}`，fail-closed，
  非管理员一律 403；未知子路径返回 404 而非穿透到后面的路由）。
- 深度重置所有账号的口令复核是**服务端硬闸**（一次性 `verifyTicket`，有效期 300 秒、用掉即焚、按用户绑定），
  不是只有前端拦截——直接用 API 客户端也绕不过。

---

## 三种运行模式

| 模式 | 命令 | 采集 | 删除 |
|---|---|---|---|
| **离线演示（mock）** | `run --auto` | mock GUI 驱动模拟剪贴板循环 | 模拟云端（本地 `cloud_sessions.json`） |
| **真实网页全自动** | `run --auto --collector cdp --auto-delete` | CDP 驱动遍历 web 侧边栏 | 网页端 UI 自动删除 |
| **窗口模式（控制台）** | `serve` | 浏览器里点按钮 | 同上 |

`batch --collector cdp [--batch-size 200] [--yes] [--dry-run] [--once] [--skip-failed]` 分批全自动清理，
`batch_state.json` 显式三态账本（pending→in_flight→done/failed，认领超时回收重排队）断点续跑，
`--skip-failed` 本轮不重放失败项；`--yes` 是真闸门：live 且非预演时不带 `--yes` 会走交互确认，
非交互环境直接拒绝。

---

## 安全须知

### 使用边界（伦理与合规）

- 本工具仅用于**备份与整理你自己的豆包账号会话**：采集对象是你自己账号侧边栏可见的会话，
  分享链接是你自己通过豆包官方「复制分享链接」功能生成的产物。
- 工具**不**绕过登录、验证码、付费墙或平台风控：登录必须由你在专属浏览器窗口人工完成，
  每步 UI 操作内置随机间隔（模拟人工节奏），无任何签名逆向或协议重放。
- 请遵守豆包平台服务条款与你所在司法辖区的法律；不要用本工具处理他人的账号、会话或数据。

### 删除红线

**所有删除均只作用于模拟云端（`cloud_sessions.json`）或真实网页端会话，不触碰本地导出文件。**

- 白名单会话与当前活跃会话**永不删除**（`--whitelist` 追加，命中即跳过）
- 只有 **verified**（导出文件完整且验证通过）的会话才进入删除候选；云端存在但本地未导出/未验证的直接拒绝
- 消息数不一致（本地 ≠ 云端）的会话**验证不通过**（⚠ 比对条件是两侧都拿到计数才触发：真实 cdp 模式下
  recent_conv 接口按 `message_count_per_conv:0` 枚举、云端计数恒为 null，因此真实模式此红线**从不触发**，
  删除前需人工核对消息数；已由 selftest「消息数红线: 云端计数缺失(null)时比对不触发」显式钉住）
  ⚠ 工具**没有**强制的人工核对环节：`batch` 全自动循环与 serve `cdp-full` 一键模式中间不会停下来等人工确认。
  这条「人工核对」落点在**流程上**：live 批量前先用 `--dry-run` 预演并人工审阅「将删除清单」
  （`batch --collector cdp --dry-run` 或 `run --auto --collector cdp --auto-delete --dry-run`），
  或用 `--once` 逐批推进、每批核对后再放行下一批。属已知流程性缺口（真机核对 `message_count_per_conv` 排期中，
  见 docs/RELEASE-v0.1.0.md「遗留事项」第 5 条），不是已实现的功能闸门。
- 确认机制：CLI `--yes` / 控制台键入 `DELETE` / 深度重置所有账号追加当前登录口令复核（服务端 `verifyTicket` 强校验）
- `>500` 条消息的会话拿不到分享链接（登记 `unshareable`），不进入删除流程

### 口令与 noVNC

- 控制台口令优先级：`--auth-password` > 环境变量 `DOUBAO_CONSOLE_PASSWORD` > `--auth-password-file` > 已保存哈希 > 自动随机生成。
- 放开监听（`--bind 0.0.0.0` 或 `BIND_HOST=0.0.0.0`）**强制要求口令**，非回环无口令直接拒绝启动。
- 自动生成时**日志只显前 3 位 + `***`**，完整口令落 `<workspace>/.console_auth.json.plain`（0600，重启沿用同一口令）；显式传入的口令绝不回显。
- `NOVNC_BIND` 默认 `127.0.0.1`（SSH 隧道访问）；**放开且未设 `VNC_PASSWORD` 时自动生成 8 位口令**——启动日志只显前 3 位 + `***`，完整口令落 `<workspace>/.vnc_password`（600，重启不变），**仅当口令生成/落盘失败才退回 `-viewonly`**（只读兜底）。
- `--trust-proxy` 仅在上游只有可信反向代理时开启，且防火墙必须只允许反代连后端端口（限流与锁定一律按不可伪造的直连 IP 计数，XFF 只进审计）。

### 访问控制五层（L0–L4）

代码依据：`doubao_session_tool.mjs` 内「访问控制层」注释（L0 绑定层 / L1 同源守卫 / L2 鉴权层 + L3 租户 ACL / L4 入参边界）。

| 层 | 职责 |
|---|---|
| **L0 绑定** | 默认仅 127.0.0.1（本机零配置、无鉴权）；`--bind` 放开监听则闸门强制启用口令鉴权，未提供口令时自动生成并落盘；已存在 `users.json` 的租户部署一律要求口令 |
| **L1 同源守卫** | 校验 Host 与 Origin（不在允许列表 403，防 drive-by/CSRF 与 DNS rebinding）；`--trust-proxy` 时才采信反代的 X-Forwarded-Host/Proto |
| **L2 鉴权** | 口令 + Cookie 会话（HttpOnly / SameSite=Lax）。免鉴权端点只有 `/api/health`、`/api/auth/status` 与纯页面骨架 GET /；其余业务接口与 `/download/*` 一律要求已登录 |
| **L3 租户 ACL** | `serveAclAllow(identity, accountId)`：admin/owner 通配，普通用户按 `accountIds` 收窄到自己绑定的账号 |
| **L4 入参边界** | 带账号作用域的入参（account/targets/confirm/scope/purge 等）统一在 serve 侧独立强制复核；危险操作（live 删除等）后端强校验 `confirm: "DELETE"`，不信任前端 |

> 安全审查报告见 [docs/SECURITY-v0.1.0.md](./docs/SECURITY-v0.1.0.md)（该文 §6 为依赖与组件审查，**不含**部署
> Checklist 节）；部署 Checklist（部署后自检清单）见 [docs/DEPLOY-v0.1.0.md](./docs/DEPLOY-v0.1.0.md) 第 6 节。

---

## 数据文件说明

| 文件 | 作用 |
|---|---|
| `manifest.json` | 状态机账本：`pending→crawled→exported→verified→deleted`，另有 `failed`（重试队列）/`unshareable`/`cloud_only`；记录带 `conversation_id` 与逐条 `syncedTo`；导出附 `file_hashes` 完整性哈希账本（export 钉入 sha256、verify 重算比对，legacy 记录自动回填） |
| ZIP 内 `manifest.json` / `portable-manifest.json` | 便携清单：导出包使用根 `manifest.json`，工作区包使用 `portable-manifest.json` 以避免覆盖状态账本；记录相对路径、大小、SHA-256、会话 ID、标题与导出时间，不含分享 token、Cookie 或发布配置 |
| `cloud_sessions.json` | 云端清单缓存（scan 写入；删除层只改它，本地归档永不触碰）；含 `whitelist` 与 `current_session_id` |
| `links.txt` | 采集层产物：自动采集填充 / 半自动手动追加；按会话 ID 去重 |
| `batch_state.json` | 分批账本：显式三态（pending→in_flight→done/failed），认领租约超时回收重排队、乐观并发（`_version`）、fail-closed 记账；清空业务数据时一并删除 |
| `sync_state.json` | 采集增量水位线（`{version, syncedTo, at, sessions}`，只增不减；随业务数据一起清空） |
| `session_state.json` | 会话导出/导入（`export_session`/`import_session`，十字段 Cookie 白名单，与 Python 端同契约） |
| `.account-lock.json` | 账号级租约锁（同账号同时只允许一个删除/采集任务；TTL 900 秒，跨进程死锁可接管） |
| `raw/` | 爬取层原文（thread 页 HTML） |
| `exports/<安全标题>[-<会话ID>]/` | 每会话一夹：`<标题>.html` + `<标题>.md` + `.session_id`（属主标记，缺标记时导出加 ID 后缀防串目录） |
| `downloads/` | `doubao_exports_<stamp>.zip` 与 `doubao_workspace_<账号>_<stamp>.zip`（`<stamp>` = YYYYMMDD_HHMMSS_三位序号，防同一秒内互相覆盖） |
| `sample_data/` | 离线演示样例页（mock 专用） |
| `chrome-profile/` | 专属 Chrome profile（含豆包登录 Cookie，**等同凭据**，已入 .gitignore，容器内 chmod 700） |
| `accounts.json` | 多账号注册表（id/name/workspaceRoot/profileDir/cdpPort）；损坏时改名留档绝不静默重建 |
| `tasks.json` | 任务历史（上限 `TASKS_MAX = 200` 条，queued/running 永不淘汰） |
| `users.json` | 租户用户库（0600 原子写；损坏拒绝启动） |
| `audit.jsonl` | 操作审计（追加式 JSONL；>5MB 轮转为 `audit-<时间戳>.jsonl`，按 `auditKeep` 保留最近 N 份、默认 10） |
| `settings.json` | 系统配置（并发/锁定/注册上限/会话有效期/密码最小长度/自助注册/下载包保留 `keepDownloads`/爬取原文保留 `keepRaw`（0=不限，serve 模式爬取后按账号施策；Python GUI 侧以 setting.py 常量 KEEP_RAW/KEEP_DOWNLOADS 同语义治理，默认 0=不限）/任务超时 `taskTimeoutMinutes`（默认 120 分钟、0=不限）/审计日志保留 `auditKeep`（轮转代默认 10 份、0=不限）/任务通知 `notify`），保存即生效 |
| `.console_auth.json`（+ `.plain`） | 控制台口令哈希（0600）/ 自动生成口令的明文（0600，只落盘不进日志） |
| `.vnc_password` | noVNC 自动生成口令（600；仅容器放开 NOVNC_BIND 时生成） |
| `publish.json`（+ `.enc`） | 发布配置（WordPress 站点/账号/MinIO 端点等，含密钥已入 .gitignore；设 `DOUBAO_PUBLISH_MASTER_KEY` 后首次 publish 自动迁移为 AES-256-GCM 加密的 `.enc` 并删除明文） |
| `runtime/`（Python 端） | 浏览器运行时版本键布局：`runtime/chrome-<版本号>/` + `active.json` 指针 + `.runtime_links` 在册清单 + `.runtime_version` 完成标记 |

完整字段说明见 [docs/USAGE-v0.1.0.md](./docs/USAGE-v0.1.0.md)。

---

## 目录结构（交付物与主要文件；非穷举）

> 下树只列**交付物与开发主链路**文件。运行期生成物（`doubao_workspace/`、`data/`、`release/`、
> Python 端浏览器运行时 `runtime/`、`doubao_gui/dist|build/` 等）均已列入 `.gitignore`/`.dockerignore`，
> 不入库不进镜像，此处不列。

```text
doubao-session-demo/
├── doubao_session_tool.mjs     # Node 单文件 ESM 主程序（唯一源码事实源，直改后须重过门禁；实测规模见 docs_truth_check）
├── wordpress_publish.mjs       # 发布引擎（md → WP 区块 + MinIO 图片转存，零第三方依赖）
├── check_fe.mjs                # 前端 JS 语法 / 单引号 / 界标自检（node check_fe.mjs）
├── Dockerfile                  # node:22-bookworm-slim + chromium + xvfb/x11vnc/novnc/websockify/tini
├── docker-compose.yml          # host 网络；8788 控制台 / 6080 noVNC / 9222 CDP；挂载 ./data:/data
├── .env.sample                 # 部署变量样例（BIND_HOST / ALLOW_HOST / CONSOLE_PASSWORD / DOUBAO_WP_* / DOUBAO_MINIO_* …）
├── .gitattributes              # *.sh/*.mjs/*.md 等一律 LF
├── .gitignore / .dockerignore  # 凭据与工作区目录的排除规则
├── docker/
│   └── entrypoint.sh           # 容器入口：root 接管 /data 属主 + 清 X 锁 → setpriv 降权 node(UID 1000) → Xvfb→x11vnc→noVNC→serve，含口令脱敏与退出收尸
├── scripts/                    # 门禁 / 发布 / 打包脚本（13 个文件，实测以 docs_truth_check scripts_files 为准）
│   ├── build_exe.bat           # Python 打包（PyInstaller，配置事实源是 doubao_gui/DoubaoSessionTool.spec）
│   ├── make_release.mjs        # 打 release zip，生成 FILE-MANIFEST/第三方声明/SBOM 并打印摘要
│   ├── generate_third_party.mjs# 零依赖生成直接依赖级 THIRD_PARTY_NOTICES.txt 与 sbom.spdx.json
│   ├── make_browser_manifest.py# 对官方 chrome-win64.zip 实测字节数/SHA256 写回清单
│   ├── docs_truth_check.mjs    # 文档数字门禁（版本/行数/路由/断言实测 + --assert CI 断言）
│   ├── fe_idcheck.mjs          # 前端 el[id] 与 HTML id 一致性（161 键）
│   ├── fe_tabcheck.mjs         # 起真实 serve 核对八页静态/键名/闸门三态（20 项）
│   ├── smoke_serve.mjs         # serve 冒烟（健康检查 + SSE 断线补发）
│   ├── smoke_tenant.mjs        # 租户端到端冒烟（隔离/ACL/打包/审计/强制改密）
│   ├── smoke_publish_serve.mjs # 发布 serve 路由冒烟（POST /api/publish 入队）
│   ├── test_publish_unit.mjs   # 发布引擎离线单测（SSRF/SigV4/列表/临时目录，131 项，零依赖不触网）
│   ├── test_publish_e2e.mjs    # 发布真实端到端（真实 WP+MinIO，运行后自清理）
│   └── test_traversal_guard.mjs# 本地图片路径穿越封禁回归
├── third_party/                # 直接依赖级第三方清单、Debian 版权快照与许可证文本
├── doubao_gui/                 # Python 单机版（17 个顶层 .py 含 __init__.py + 5 个分包 __init__.py = 递归 22 个；口径见 docs_truth_check gui_py_files=顶层枚举）
│   ├── doubao_gui.py           # Tk 主窗口（入口；侧栏六分区 ①账号接入 ②流水线作业 ③数据台账 ④事件日志流 ⑤执行队列 ⑥危险操作）
│   ├── setting.py              # 配置/常量/TOOL_VERSION 事实源（settings 单例）
│   ├── core.py                 # 工作区/解析/渲染/流水线（与 Node 数据互通）
│   ├── pipeline.py / browser.py / cdp.py / mock.py / pure_crypto.py
│   ├── publish_wp.py           # 发布引擎 Python 侧（与 wordpress_publish.mjs 配置/manifest 互通）
│   ├── selftest.py             # Python 自测（24 步；2026-12-09 实跑 313 项 OK / 0 FAIL）
│   ├── test_publish_e2e.py     # 发布真实端到端（Python 侧）
│   ├── feature_manifest.py     # Python 侧功能覆盖清单（stable 三态套件）
│   ├── test_runner.py          # Python 侧功能覆盖 runner（JSON/MD 双报告 + --meta 元测试）
│   ├── smoke_gui.py / dl_smoke.py / verify_real.py
│   ├── __init__.py + buffer/ db/ dedup/ network/ utils/ 五个分包（各含 __init__.py）
│   ├── DoubaoSessionTool.spec  # PyInstaller 打包配置（唯一事实源）
│   ├── run.bat / run.vbs       # 双击启动（vbs 无黑框）
│   └── browser_runtime.json    # 浏览器运行时版本/SHA256/mirrorSources 备用镜像清单
├── docs/                       # v0.1.0 文档套件 + 调研清单 + 开发日志（索引见下表）
├── CHANGELOG.md / ARCHITECTURE.md / SECURITY.md
├── requirements.txt            # Python 端唯一依赖 websocket-client>=1.6,<2
└── README.md                   # 本篇（门面；权威细节以 docs/*-v0.1.0.md 为准）
```

---

## 文档索引

`docs/` 全部文档（18 篇；同类项目调研清单各轮相互衔接、共同构成「已调研项目」去重基线，新一轮调研前必读）：

| 文档 | 内容 |
|---|---|
| [docs/DEPLOY-v0.1.0.md](./docs/DEPLOY-v0.1.0.md) | 三种形态部署教程 + 部署后自检清单 + 服务器更新/回滚 |
| [docs/USAGE-v0.1.0.md](./docs/USAGE-v0.1.0.md) | 用户旅程式功能说明 + CLI/数据文件参考 |
| [docs/BUGFIX-v0.1.0.md](./docs/BUGFIX-v0.1.0.md) | 本周期全部排查发现与修复方案（163 条，含行号口径与复核状态） |
| [docs/OPTIMIZATION-v0.1.0.md](./docs/OPTIMIZATION-v0.1.0.md) | 功能优化与新增日志（含门禁实测基线与「明确不做」负清单） |
| [docs/RELEASE-v0.1.0.md](./docs/RELEASE-v0.1.0.md) | 版本演进与升级指引 |
| [docs/SECURITY-v0.1.0.md](./docs/SECURITY-v0.1.0.md) | 安全审查报告（21 条发现：20 修复 / 1 部分修复）；部署 Checklist 在 [docs/DEPLOY-v0.1.0.md](./docs/DEPLOY-v0.1.0.md) 第 6 节，不在该文内 |
| [docs/ACCEPTANCE-v0.1.0.md](./docs/ACCEPTANCE-v0.1.0.md) | 验收记录 |
| [docs/同类项目可借鉴要点清单-v0.1.0.md](./docs/同类项目可借鉴要点清单-v0.1.0.md) | 九类短板全域对标（70 候选 → 8 入围 → 64 条要点：P0 直接采纳 22 / P1 改造采纳 38 / P2 后续观察 2 / 负清单 2；短板编号 ①–⑨，入围项目 browserless / ArchiveBox / feapder / DrissionPage / steel-browser / elog / PicList / moondownloader）；落地对照见 [docs/OPTIMIZATION-v0.1.0.md](./docs/OPTIMIZATION-v0.1.0.md) §9 与该清单文末「v0.1.0 落地情况」 |
| [docs/同类项目可借鉴要点清单-v0.2.1.md](./docs/同类项目可借鉴要点清单-v0.2.1.md) | 第二轮全域调研（2026-10-15，8 路并行检索 → 24 项目源码级深挖 → 78 条要点，覆盖采集/账本/控制台/租户/部署）；「我们缺什么」逐条回到主文件核对行号 |
| [docs/同类项目可借鉴要点清单-v1.1.0.md](./docs/同类项目可借鉴要点清单-v1.1.0.md) | 第三轮·发布链路专题（2026-10-25，内容发布器/图床转存/会话导出同类；B1-B8 落地） |
| [docs/同类项目可借鉴要点清单-增补-20261111.md](./docs/同类项目可借鉴要点清单-增补-20261111.md) | 第四轮增量调研（2026-11-11，聚焦豆包域新工具与既有基线未覆盖项目） |
| [docs/同类项目可借鉴要点清单-增补-20261117.md](./docs/同类项目可借鉴要点清单-增补-20261117.md) | 增补轮三两阶段调研（10 组角度 / 27 候选实测 → 6 入围 → 24 条要点：P0×5 / P1×12 / P2×5 / 负清单 4；入围 chatgpt-exporter / sharextract / doubao2api / doubao-playwright-skill / block-runner / bull-board）；落地对照见该清单 §6 与 [docs/OPTIMIZATION-v0.1.0.md](./docs/OPTIMIZATION-v0.1.0.md) §10 |
| [docs/同类项目可借鉴要点清单-增补-20261118.md](./docs/同类项目可借鉴要点清单-增补-20261118.md) | 增补轮四两阶段调研（6 组新角度 / 12 候选实测 → 6 入围 → 22 条要点：P0×6 / P1×3 / P2×9 / 负清单 6 / 印证 4；入围 ntfy / restic / MiniSearch / Cronicle / Pagefind / VESTI + 豆包域新项目 doubao_export / kb_export / doubao-chat-exporter / doubao-batch-delete）；落地对照见该清单 §六（N1 任务通知 / N2 下载包保留 / N3 多词搜索 / N4 豆包协议知识库 / N5 体积护栏 / N6 倒计时） |
| [docs/同类项目可借鉴要点清单-增补-20261118-2.md](./docs/同类项目可借鉴要点清单-增补-20261118-2.md) | 第七轮·工程基础设施轴（apify/crawlee 错误分类 → B1 确定性错误不盲重试修复 N10；restic check --read-data → B2 导出完整性哈希账本；SpecShot/chat-export-toolkit 等负清单） |
| [docs/同类项目可借鉴要点清单-增补-20261119.md](./docs/同类项目可借鉴要点清单-增补-20261119.md) | 第八轮·调度时区与文件锁语义轴（node-cron/croniter 时区约定 → 服务器时区可见性；proper-lockfile → 账号锁印证；自检挖出定时发布 nextRunAt 取值缺陷并修复，B1+P0/B2+P1） |
| [docs/同类项目可借鉴要点清单-增补-20261121.md](./docs/同类项目可借鉴要点清单-增补-20261121.md) | 第十轮·部署面实机全验证（entrypoint/进程栈/健康检查/鉴权/noVNC 绑定全绿；noVNC/websockify 安全实践全对照印证；无代码改动） |
| [docs/同类项目可借鉴要点清单-增补-20261122.md](./docs/同类项目可借鉴要点清单-增补-20261122.md) | 第十一轮·资源治理轴（raw/ 唯一无治理目录 → keepRaw 保留策略默认 0 兼容；Docker json-file 无上限 → compose 日志轮转 3×10MB；logrotate 外部守护负清单） |
| [docs/同类项目可借鉴要点清单-增补-20261123.md](./docs/同类项目可借鉴要点清单-增补-20261123.md) | 第十二轮·跨端一致性轴（Python GUI 侧 raw/downloads 保留策略对等落地，KEEP_RAW/KEEP_DOWNLOADS 默认 0 兼容；Tk 设置页与 settings.json 互通负清单） |
| [docs/同类项目可借鉴要点清单-增补-20261124.md](./docs/同类项目可借鉴要点清单-增补-20261124.md) | 第十三轮·任务悬挂治理轴（serve 队列无整体兜底 vs batch 租约对照 → taskTimeoutMinutes 默认 120 分钟护栏；BullMQ/Cronicle 语义模板；per-kind 差异化与主动取消负清单） |
| [docs/同类项目可借鉴要点清单-增补-20261125.md](./docs/同类项目可借鉴要点清单-增补-20261125.md) | 第十四轮·优雅停机轴（node 侧 SIGTERM/SIGINT 记账+flush+兜底自退，与 docker stop/entrypoint trap 配合；health 增 tasksRunning/tasksQueued 水位；drain 模式负清单） |
| [docs/同类项目可借鉴要点清单-增补-20261126.md](./docs/同类项目可借鉴要点清单-增补-20261126.md) | 第十五轮·资源治理补缺（审计轮转只增不删 → auditKeep 默认 10 份；restic forget 同构；Python 侧无审计写入如实记录；归档压缩负清单） |
| [docs/同类项目可借鉴要点清单-增补-20261127.md](./docs/同类项目可借鉴要点清单-增补-20261127.md) | 第十六轮·任务可观测性轴（队列页 fmtIdle「N 分未动」标记，BullMQ stalled/Cronicle 最近活动列语义；发布配置 fail-fast 已在前位如实否决） |
| [docs/同类项目可借鉴要点清单-增补-20261128.md](./docs/同类项目可借鉴要点清单-增补-20261128.md) | 第十七轮·通知可验证性轴（/api/admin/notify-test 测试推送 await 回显，与任务事件 fire-and-forget 分工；08 页「发条测试通知」按钮 161 键；CDP 端口查重轴已有等价实现否决） |
| [docs/同类项目可借鉴要点清单-增补-20261129.md](./docs/同类项目可借鉴要点清单-增补-20261129.md) | 第十八轮·跨端一致性轴（N5 VESTI 体积护栏 Python 对等：ledger_export_summary 聚合 + 超 500MB ⚠ 告警，与 Node 同口径同文案；Tk 着色留待人工轮） |
| [docs/同类项目可借鉴要点清单-增补-20261130.md](./docs/同类项目可借鉴要点清单-增补-20261130.md) | 第十九轮·输入治理轴（readLinks/read_links 源头去重 + crawl 同 sid 去重显式计数，双端；HEALTHCHECK 与 publish 提示两轴已有等价实现否决） |
| [docs/同类项目可借鉴要点清单-增补-20261201.md](./docs/同类项目可借鉴要点清单-增补-20261201.md) | 第二十轮·状态文件容错一致性轴（Node loadSyncState 损坏静默回退 → 留档+warn 对齐 doctrine；Python 侧早已正确补断言锁定；五类状态文件容错一致） |
| [docs/同类项目可借鉴要点清单-增补-20261202.md](./docs/同类项目可借鉴要点清单-增补-20261202.md) | 第二十一轮·设置白名单漂移防护轴（数值设置三处手工接线无 fail-loud：服务端 POST 白名单 + 08 页 FE 保存体 + CLI usage 全 17 命令，3 条断言锁定；schema 自动派生负清单） |
| [docs/PUBLISH.md](./docs/PUBLISH.md) | 发布功能：采集文档 → WordPress 区块编辑器（图片自动转存 MinIO），配置/命令/测试 |
| [同名发布包替换](./docs/同类项目可借鉴要点清单-增补-20261128-2.md) | 第 22 轮打包故障重现、上游实现对照及修复验证 |
| [docs/开发日志.md](./docs/开发日志.md) | 开发问题闭环记录（现象 → 根因 → 解决方案；自 2026-11-17 起维护，更早排查见 BUGFIX-v0.1.0.md） |
| [docs/导出归档Git化指南.md](./docs/导出归档Git化指南.md) | 用 git 仓库管理会话导出物的操作建议（文档级，不改代码行为） |
| [docs/用户管理需求说明文档-v0.1.0-20261007.md](./docs/用户管理需求说明文档-v0.1.0-20261007.md) | 租户用户层需求说明（目标/非目标/裁剪理由；设计被 ARCHITECTURE §4.8 借鉴） |
| [docs/用户管理技术设计文档-v0.1.0-20261007.md](./docs/用户管理技术设计文档-v0.1.0-20261007.md) | 租户用户层技术设计（用户↔账号 1:1 绑定、独立工作区隔离模型） |

---

## 已知边界

- mock 驱动不访问真实网络；CDP 驱动访问真实豆包 web，删除作用于你的真实云端数据
- CDP 驱动的 UI 定位以「可见文本」为主，**首次登录后需 `probe` 校准一次**；平台改版可能破坏选择器
- 每步 UI 操作内置随机间隔（350–900ms 模拟人工节奏，`doubao_gui/setting.py` 的 `STEP_DELAY`），请勿调快
- `>500` 条消息的会话拿不到分享链接（登记 `unshareable`），不进入删除流程
- 不是 SaaS：登录会话仅内存（重启掉线）、无字段级 diff 审计、无邮件队列

---

## 版本

**v0.1.0**（2026-11-18 全新基线，版本号锁定 v0.1.0、按同版本增补演进）。三种形态（Node CLI + 控制台 /
Python Tk GUI / Docker Compose）与六层流水线（采集 → 爬取 → 解析 → 渲染 → 验证 → 清理）+
发布链路（WordPress 区块 + MinIO 图片转存）；访问控制 L0–L4 五层、租户用户体系与操作审计内置；
任务通知 webhook（ntfy/JSON）、下载包保留策略、台账多词搜索、导出物聚合统计、定时发布倒计时（状态行
显式标注服务器时区——Docker 默认 UTC 时的 09:00 语义不再含混）、爬取错误分类重试（确定性 403/404/410
不盲重试）、导出完整性哈希账本（verify 防篡改/损坏检测）、单任务执行超时护栏（默认 120 分钟，挂死任务
改判 failed 并释放账号队列）内置。许可与版权信息见本文顶部，完整许可证见根目录 [LICENSE](./LICENSE)。
功能面的排查修复与优化记录见 [docs/BUGFIX-v0.1.0.md](./docs/BUGFIX-v0.1.0.md) 与
[docs/OPTIMIZATION-v0.1.0.md](./docs/OPTIMIZATION-v0.1.0.md)；版本演进说明见
[docs/RELEASE-v0.1.0.md](./docs/RELEASE-v0.1.0.md)；变更记录见 [CHANGELOG.md](./CHANGELOG.md)。

2026-12-09 第 29 轮在本机复跑以下门禁。新增 `verify-package [--deep]` 隔离恢复验证与 `BUILD-INFO.json` 构建来源凭据；发布 ZIP 现在包含 108 个条目。

用 `node scripts/make_release.mjs` 打包后，可用输出的 `zip sha256` 核对上传或下载的 ZIP。递归打包会跳过 `.env`、`.env.*`，根目录的部署模板 `.env.sample` 随包提供。用同一份源文件独立重建时，可设置 `SOURCE_DATE_EPOCH` 固定 ZIP 时间戳。用法见[服务器更新流程](./docs/DEPLOY-v0.1.0.md#34-服务器更新流程)。
`node scripts/docs_truth_check.mjs` 输出事实表（版本 / 行数 / 字节 / 路由 / 断言静态计数）；
`node doubao_session_tool.mjs selftest` **459 项 OK / 0 FAIL**（19 步；在既有断言基础上新增 ZIP shallow/deep、损坏包与路径穿越 4 项）；
`py -X utf8 doubao_gui/selftest.py` **313 项 OK / 0 FAIL**（步骤 1–24）；
`node check_fe.mjs` FRONTEND_SYNTAX_OK（73,318 字符 / 1,987 行）；`node scripts/fe_idcheck.mjs` 161 键全解析；
`node scripts/fe_tabcheck.mjs` TABCHECK_OK（Windows 在通过后退出时触发已知 libuv 断言）；`node scripts/test_publish_unit.mjs` 131 项全部通过；
`node scripts/smoke_serve.mjs` PASS（health 200 version=0.1.0 + SSE 补发）；
`node scripts/smoke_tenant.mjs` **TENANT SMOKE PASS**；`py -X utf8 doubao_gui/smoke_gui.py` GUI SMOKE PASS；
`py -X utf8 doubao_gui/dl_smoke.py` DL-SMOKE PASS；
历史视觉验收：本地 serve 截图（账号接入 / 流水线作业 / 系统管理 / 登录遮罩）排版对齐、无截断溢出。
未实跑项：`test_publish_e2e.mjs` / `test_publish_e2e.py` / `smoke_publish_serve.mjs`（需真实 WP/MinIO 外网）、
`test_traversal_guard.mjs`（需发布配置）、PyInstaller 重打包及本机 Docker 验证。
> **实跑口径说明**：本节为本基线会话的环境口径；需真实 WP/MinIO 的端到端项沿用
> [docs/RELEASE-v0.1.0.md](./docs/RELEASE-v0.1.0.md) 门禁表与 [docs/SECURITY-v0.1.0.md](./docs/SECURITY-v0.1.0.md) §4.2
> 在具备局域网环境会话的既有 PASS 记载，两类记载并存系环境差异，不矛盾。

历史口径（2026-11-10 重钉复核 / 2026-11-08 修订轮）的门禁实测数字与构建链路记录已归档至
[docs/RELEASE-v0.1.0.md](./docs/RELEASE-v0.1.0.md) 门禁表与 [CHANGELOG.md](./CHANGELOG.md) 对应轮次，不再在门面重复。

详见 [CHANGELOG.md](./CHANGELOG.md)。

---

## 许可与信息

开发者：智维ITMSKY
版权：Copyright (C) 2026 智维ITMSKY
官网：http://www.itmsky.com
许可证：GNU Affero General Public License v3.0 or later（AGPL-3.0-or-later，见 LICENSE）
SPDX-License-Identifier: AGPL-3.0-or-later

> 本程序是自由软件：你可以遵照 GNU Affero 通用公共许可证第3版或后续版本的规定，重新分发和/或修改它。
> 本程序旨在广泛共享，但不提供任何担保；甚至不包含适销性和特定用途适用性的默示保证。详情请参阅 GNU Affero General Public License。
> 如果你修改本程序并通过网络向公众提供服务（SaaS、Web、API等在线服务），你必须向该服务的使用者提供对应修改后的完整源代码。
> 你应当随本程序一同收到 GNU Affero General Public License 的副本；如未收到，详见 <https://www.gnu.org/licenses/>。

发布包同时包含 `BUILD-INFO.json`、`THIRD_PARTY_NOTICES.txt`、`sbom.spdx.json` 与 `FILE-MANIFEST.json`。`BUILD-INFO.json` 记录可获取的 source commit/dirty 标记、`SOURCE_DATE_EPOCH` 与固定构建命令；第三方声明当前为 **直接依赖级** 范围，覆盖 Python 依赖、Dockerfile 直接声明组件与 Chrome for Testing 运行时，不声称是完整 Docker 镜像 SBOM；Debian 版权快照与许可证文本随 `third_party/` 分发。
