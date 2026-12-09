# ARCHITECTURE.md — doubao-session-tool v0.1.0

> v0.1.0（2026-11-18 全新基线；包含此前全部功能积累——发布链路、租户用户层、六轮同类项目借鉴落地与安全加固，
> 见 CHANGELOG [0.1.0] 与 docs/RELEASE-v0.1.0.md）· **本仓库源码形态：`doubao_session_tool.mjs` 单文件即唯一源码事实源**
> （不含 src/ 与构建链，直改主文件并重过门禁；上游开发仓另有 src/ 拆分形态，见 §7 注记）
<!-- 交付物规模（docs_truth_check 实测钉定）: 主文件行数/字节/内嵌前端规模以 `node scripts/docs_truth_check.mjs --json` 实时值为准；主文件变更后重跑 --json 重新钉定，行数字节以 docs_truth_check --assert 门禁兜底 -->

---

## 1. 总体形态

v0.1.0 采用**单文件 ESM 交付**形态：`doubao_session_tool.mjs`（规模见上方实测注）零第三方依赖，仅需 Node ≥ 21（`serve` 命令依赖内置全局 WebSocket）。**本仓库中主文件即源码事实源，改动直改主文件并重过门禁**（上游开发仓的 src/ 拆分与 concat 构建链不在本仓库，见 §7 注记）；发布链路的转换/上传/REST 细节独立在零依赖引擎 `wordpress_publish.mjs`（被主文件 import，仍随仓库分发）。Python 端 `doubao_gui/` 为独立桌面应用，与 Node 端通过**相同的数据文件格式**互通（发布侧 Python 引擎为 `doubao_gui/publish_wp.py`）。

```
┌─────────────────────────────────────────────────────────────┐
│  用户接口层                                                   │
│  ┌──────────────────┐       ┌──────────────────┐            │
│  │ CLI（17 子命令）   │       │ Web 控制台 serve │            │
│  └────────┬─────────┘       └────────┬─────────┘            │
├───────────┼──────────────────────────┼──────────────────────┤
│  业务层（cmd* 函数，全部在单文件内）                             │
│  init / collect / crawl / export / verify / delete / run /  │
│  batch / scan / probe / login / report / reset / selftest   │
│  serve / account / publish（发布链路，引擎在 wordpress_publish.mjs） │
├───────────┼──────────────────────────┼──────────────────────┤
│  驱动层                                                      │
│  ┌────────▼─────────┐     ┌────────▼─────────┐              │
│  │ mockCollector    │     │ cdpCollector     │              │
│  └──────────────────┘     └──────────────────┘              │
├─────────────────────────────────────────────────────────────┤
│  数据层（全部落盘 doubao_workspace/）                          │
│  manifest.json / cloud_sessions.json / links.txt /          │
│  batch_state.json / sync_state.json / accounts.json /       │
│  tasks.json / users.json / audit.jsonl / settings.json /    │
│  chrome-profile/                                            │
└─────────────────────────────────────────────────────────────┘
```

---

## 2. 单文件内部区块

| 区块 | 职责 |
|---|---|
| 文件头 | 常量、`block_type` 蓝图、状态机、log + SSE sink（ring buffer 1000 条）|
| 工具函数 | `htmlUnescape` / `unescapeJsEscapes` / `extractSnapshotJson` / `extractShareName` / `extractConversationId` / `deepJsonLoads` |
| Workspace | 路径解析、JSON 原子读写、manifest 操作、账号注册表 |
| 采集层 | `mockCollector` / `cdpCollector` / `cmdCollect` / `cmdScan` |
| 解析层 | `parseThreadPage` / `normalizeBlocks` / `blockView` / 真实分享页夹具 |
| 渲染层 | `renderHtml` / `renderMd` / 文件名规范化 |
| 流水线 | `cmdCrawl` / `cmdExport` / `cmdVerify` / `cmdDelete` / `cmdRun` / `cmdBatch` / `cmdReport` |
| 网页模式 | `resolveCdpConfig` / `CdpClient` / `ensureChrome` / `LOGIN_MARKER_FN` / `PROBE_FN` / `cmdLogin` / `cmdProbe` |
| 发布层（v1.1.0 引入） | `cmdPublish`（编排：选目标→读导出 md→转块→图片转存→WP REST→回写 manifest）+ 零依赖引擎 `wordpress_publish.mjs`（md→Gutenberg 块渲染 / MinIO SigV4 path-style / WP 应用密码 REST / 同题幂等 / SSRF 与本地路径封禁，见 §4.9 与 docs/PUBLISH.md） |
| serve | `serveState` / `serveRoute` / 42 条 `/api/*` 与 `/download/*` 路由（口径「路径判定分支去重」：`serveRouteInner` 34 + `authHandleRouteInner` 8，实测 `node scripts/docs_truth_check.mjs`）/ 访问控制（L0–L4）|
| CONSOLE_HTML | 内嵌前端（含 `__VNC_FLAG__` 占位符，按 DISPLAY 环境变量注入；字符/行数实测见 docs_truth_check）|
| CLI 入口 | 参数解析与命令分发 |

---

## 3. 数据文件流

```
                    ┌──────────────────┐
                    │  豆包 web（真实）  │
                    └────────┬─────────┘
                             │ CDP / recent_conv API
                             ▼
                    ┌──────────────────┐
                    │ cloud_sessions.json │ ← scan 写入（真实 conversation_id）
                    └────────┬─────────┘
                             │ collect 读取会话列表
                             ▼
                    ┌──────────────────┐
                    │ links.txt          │ ← 采集层产物（按会话 ID 去重）
                    └────────┬─────────┘
                             │ crawl 抓取
                             ▼
                    ┌──────────────────┐
                    │ raw/<id>.html    │ ← 抓取层产物
                    └────────┬─────────┘
                             │ export 解析渲染
                             ▼
                    ┌──────────────────┐
                    │ exports/<标题>/   │ ← HTML + MD 双格式
                    └────────┬─────────┘
                             │ verify 校验
                             ▼
                    ┌──────────────────┐
                    │ manifest.json    │ ← 状态机记录（含逐条 syncedTo）
                    └────────┬─────────┘
                             │ delete（仅 verified）
                             ▼
                    ┌──────────────────┐
                    │ cloud_sessions.json │ ← 删除层只改这个（本地归档永不触碰）
                    └──────────────────┘

伴随账本与配置（与主流程并行读写）：
  sync_state.json    采集增量水位线（collect 写、scan 复用早停；只增不减，随业务数据清空）
  batch_state.json   分批账本（completed / attempts / failUpd；随业务数据清空）
  accounts.json      多账号注册表（损坏留档，绝不静默重建）
  tasks.json         控制台任务历史（上限 200 条）
  users.json         租户用户库（损坏拒绝启动）
  audit.jsonl        操作审计（追加式，>5MB 轮转保留一代）
  settings.json      系统配置（保存即生效，越界钳制）
```

---

## 4. 关键设计决策

### 4.1 会话 ID 双空间

豆包存在两个 ID 空间，**混淆即污染缓存**：

| 空间 | 来源 | 用途 |
|---|---|---|
| `conversation_id` | 侧边栏 `data-conversation-id` / scan API | 系统内主键 |
| share token | 分享链接 stem（如 `7319123456789012345`）| 仅用于抓取分享页 |

**规则**：`cloud_sessions.json` 只写 `conversation_id`；分享 token 不落库（N2 修复）。

### 4.2 两层 JSON 解析

真实分享页数据在 `<script data-fn-args>` 的 JSON 字符串里，`message_snapshot` 是对象，引号被 HTML 实体（`&quot;`）+ 多层 JS 转义包裹，且**转义层数随页面版本变化**。

**策略**：`extractSnapshotJson` 逐层试解（`unescapeJsEscapes`）→ 花括号配平截取对象 → 用「能否解析出 `message_list`」**自校验**，命中即返回，不写死层数。

### 4.3 删除安全网三道闸

1. **仅 verified 可删**：状态不是 `verified` 一律拒绝
2. **白名单永不删**：`cloud_sessions.json` 的 `current_session_id`
3. **二次确认**：CLI `--yes` / 控制台键入 `DELETE`；**深度重置所有账号**额外要求复核当前登录口令（`POST /api/auth/verify-password`）——v1.0.0 起这是**服务端硬闸**：重置前强校验一次性 `verifyTicket`（按用户绑定、用掉即焚、上限 200 条），API 客户端绕不过前端也绕不过服务端

### 4.4 分批清理账本

`batch_state.json` 记录 `completed` / `attempts` / `failUpd`，中断后重跑自动接续。**重置时必须同步清理账本**（N4 修复）。

失败预算（v0.2.2）：`attempts` 达 3 轮不是无条件跳过——只有当「会话自上次失败后没有新 `update_time`」（`failUpd` 快照比对）才登记跳过；用户在豆包里又聊了几句的会话自动重置预算继续处理。**实现顺序不能反**：必须先读旧 `failUpd` 再写新值，否则 `upd <= failUpd` 恒真、恢复分支永远走不到（本版实测踩中并已加断言）。

### 4.4.1 采集增量水位线（v0.2.2）

`sync_state.json`（工作区根，纯游标，不进整包、随业务数据一起清空）记录上次枚举到的最大会话 `update_time`。

```
recent_conv 翻页（页面内 fetch，按 update_time 倒序）
   │
   ├─ 传入水位线 → 某一页全部条目 update_time ≤ 水位线 ⇒ 整页早停，不再翻后续页
   │     安全依据: 现在存在却上次不在清单里的会话，必然是上次之后新建/更新的，
   │     update_time 一定更大; 反之 ≤ 水位线的上次一定已在清单里
   ├─ 游标去重（seenCursors）+ 300 次上限 ⇒ 防接口回环死循环
   └─ 取不到 update_time 的条目 ⇒ 该页不参与早停判定（宁可不早停，不可漏会话）
```

逐条 `syncedTo` 记在 manifest 记录上：**只在成功拿到分享链接时写**，因此绝不会把从没拿到链接的会话误跳过（不会死循环）。跳过条件 = `!force && rec.syncedTo && update_time ≤ rec.syncedTo && status ∈ {pending, failed} && rec.url`。

### 4.5 serve 任务调度

账号级并行、同账号串行排队。全局并发上限 `SERVE_MAX_CONCURRENT = 4`。**任务结束时必须全局唤醒**（`pumpAll()`，N1 修复），否则其它账号排队任务被饿死。

### 4.5.1 后台管理路由组（v0.2.2）

`/api/admin/*` 整组先过 `serveRequireAdmin()`，**白名单式**只放行 `admin`/`owner`（`SERVE_ADMIN_ROLES`），再按子路径分发；未知子路径返回 404。

> 为什么是白名单不是黑名单：黑名单（只挡 `role === "user"`）在注册表新增第三种角色（auditor/readOnly）时会**静默放行**；白名单一律拒绝，无需记得回来补条件。未登录请求到不了这里（`serveAuthGate` 已挡 401），此处对 identity 缺失同样 fail-closed。

### 4.6 访问控制五层（L0–L4）

| 层 | 机制 |
|---|---|
| L0 绑定闸门 | 回环默认无鉴权；非回环强制口令 |
| L1 同源守卫 | Host 白名单 + Origin 校验（XFF/XFH 取最右可信段）|
| L2 鉴权 | 租户登录（用户名+口令，scrypt 哈希）+ Cookie 会话（HttpOnly + SameSite=Lax）+ IP 级与用户级双限流 + 强制改密拦截 |
| L3 租户 ACL | `identity.accountIds`：普通用户=自己绑定的账号，admin=通配（v0.2.0 起真实生效）|
| L4 后台管理组 | `/api/admin/*` 白名单式管理员闸（v0.2.2，见 4.5.1）|

### 4.7 前端语法校验

控制台前端 JS 嵌在 `CONSOLE_HTML` 字符串里，`node --check` 整个文件**查不出前端语法错误**。故有独立校验工具：

```bash
node check_fe.mjs   # → FRONTEND_SYNTAX_OK 即通过
```

改前端后必须跑，否则浏览器里白屏。

**id 命名一致性约束**：`CONSOLE_HTML` 里 HTML 的 id 与前端 JS `IDS` 数组的键名必须**逐字一致**（含连字符）。不一致时 `document.getElementById` 返回 `null`，而显隐代码习惯写成 `if (el.xxx) ...`，条件恒假、静默跳过——表现为「页签点了没反应、区块永远不显示」，无任何报错。v0.2.0 即因 `sec-users`（HTML）与 `secUsers`（JS）不一致，导致 07/08 页签失效；v0.2.1 重构分页时又因 `sec-danger` 漏进 `IDS` 导致管理员打不开 06 页。三道防线：

```bash
node scripts/fe_idcheck.mjs    # 静态: IDS 全部键名解析到 HTML id
node scripts/fe_tabcheck.mjs   # 起真实 serve: 静态隐藏态 + 键名 + applyIdentity 赋值方向 + 分页骨架
node doubao_session_tool.mjs selftest   # 步骤 11 含同款断言（防回归）
```

> **新增前端代码的硬规矩**：任何需要 JS 显隐控制的元素，必须同时 (a) 在 HTML 给 id、(b) 把同一个字符串加进 `IDS`、(c) 引用时用 `el["带连字符的id"]`。漏 (b) 是最常见也最难自查的失败——`el.xxx` 为 `undefined`，`if (el.xxx)` 静默跳过，页面无报错。
>
> **第二条硬规矩（v0.2.2 真实浏览器验收教训）**：任何「勾选 A 才显示 B」的条件显隐，必须给 A 绑 `change` 监听并调用同步函数，且判据要**直接读复选框的 `.checked`**，不要只读调用参数。v0.2.2 的口令复核行两件事都漏了：只在 IIFE 启动时同步一次（勾选「所有账号」完全不出现），且判据只读 `scope` 不读 `resetDeep.checked`（取消「深度」不会隐藏）。静态检查全绿、只有真机点测能发现。

**CONSOLE_HTML 提取界标（v0.2.2 改）**：数组终结用主文件里那行行首注释 `//__CONSOLE_HTML_END__`，不再用「行首 `].join(`」——前端脚本内部一旦出现 `].join(` 字样就会被误判成数组结束、抽取截断、报出莫须有的语法错误。`check_fe.mjs` 侧另加两道保险：eval 后断言 `Array.isArray`，以及对 ASCII 单引号给出**精确行列号**（此前只有一个笼统断言，报错时不知道该改哪行）。界标被删、被缩进、数组结构被改，都会立即报 `FRONTEND_EXTRACT_FAIL` 而不是静默出错。

### 4.7.1 两区域分页与工作流引导（v0.2.1）

控制台不再是「单页滚动 + 锚点跳转」，而是两个独立区域、同一时刻只渲染一页：

```
导航栏: [作业台] 01 连接登录台 → 02 采集流水线 → 03 数据总览 → 04 实时日志 → 05 任务队列 | [后台管理] 06 危险操作 → 07 成员与租户 → 08 系统管理
正文:   流程条（作业台 01→05 / 后台管理 06→08 两条，点击跳页）+ 当前页 section.card.on
每页:   底部 .nextbar「下一步 → <下一页>」
反馈:   成功后 showNextTip() 在面板底部追加可点击的「下一步 → X」
```

| 机制 | 实现 | 约束 |
|---|---|---|
| 分页切换 | `showPage(id)` 切 `section.card` 的 `.on` 类；`PAGE_ORDER` 白名单外的 id 回落 01 | CSS 用 `main.wrap section.card { display:none }` + `.on { display:block }`，**不再依赖锚点滚动** |
| 地址栏 | `history.replaceState(null,"", "#"+id)` | 不用 `location.hash =`（会新增历史记录，后退要在 8 页间穿越）；不监听 `hashchange`，因此普通用户手改地址栏不会绕过闸门 |
| 区域标记 | 每个 `<section>` 带 `data-area="work"｜"admin"` | 静态检查据此断言八个分区都标了区域 |
| 管理区闸门 | `applyIdentity` 一次开关 `navDanger/navAdminGrp/flowAdmin/nextDanger/sec-danger/sec-users/sec-admin`；`showPage` 内 `adminOnlyPage(id) && !isAdmin()` 硬闸回落 01 | 双保险：CSS 静态隐藏 + JS 硬闸；登出/降权时若正停在管理区自动退回 01 |
| 工作流引导 | `NEXT_STEP`/`NEXT_NAME` 映射表 + `showNextTip(panel, from, text)` | 接在既有成功路径之后，不改动任何服务端接口；`queued` 也算完成（任务是异步的） |
| 按需加载 | `admLoaded`（登录即载一次后台）/ `usersLoaded`（首次进 07 才载用户表） | 避免登录瞬间打一堆接口 |

### 4.8 租户用户层（v0.2.0）

设计借鉴《docs/用户管理需求说明文档-v0.1.0-20261007》。核心模型：**用户 ↔ 账号（工作区）1:1 绑定**——注册即通过 `addAccount` 创建独立工作区（`accounts/<acc>/workspace` + 隔离 profile + 独立 CDP 端口），用户的所有操作内容（清单/导出/任务/日志/审计）都落在自己账号的作用域内，互相不可见。

```
users.json（根目录, 0600, 原子写, 损坏拒绝启动）
  { version, allowSelfRegister, users: [{ username, passwordHash(salt:hash), role, status,
    mustChangePassword, accountId, failedAttempts, lockedUntil, ... }] }
audit.jsonl（追加式操作审计, >5MB 轮转; 登录/注册/改密/任务提交/删除/打包/重置 全留痕）
```

| 机制 | 实现 |
|---|---|
| 角色与权限 | `admin`（用户管理 + 全量审计 + 跨账号）/ `user`（仅自己绑定账号）。权限点收敛为路由级守卫，不做配置表 |
| 首次引导 | users.json 不存在且（非回环监听 或 显式给过控制台口令）→ 用该口令哈希创建 `admin`（绑定 default）；老部署口令无缝平移 |
| 账号缺省 | `resolveAccountId` 对普通用户默认解析到自己绑定的账号；显式传参仍过 L3 ACL |
| 双重锁定 | IP 级（防单点爆破）+ 用户名级（防分布式撞库），各 5 次/15 分钟 |
| 防枚举 | 用户不存在与密码错误返回逐字节一致的 401 |
| 强制改密 | 管理员重置 → 临时密码一次性返回 + `must_change_password=1` + 全部会话失效；服务端硬闸：除 改密/登出/资料 外一律 403 `password_change_required`；改密成功同步刷新在途会话旗标 |
| 工作区整包 | `POST /api/workspace/package` → 白名单收集（manifest/cloud/links/report/raw/exports/sample_data/downloads，**绝不含 chrome-profile 登录态**）→ 追加 `portable-manifest.json` → `buildZip` → `/download/<acc>/doubao_workspace_<acc>_<ts>.zip`（下载路由同样过 ACL） |
| 审计隔离 | `auditQuery(scope)`：数据层按 username 过滤，路由层对普通用户强制注入自己的身份——隔离责任在路由，职责单一 |
| 后台管理 | 「08 系统管理」页（仅管理员）：系统状态（版本/监听/文件清单）、系统配置（`settings.json`：并发上限/锁定阈值/注册限速/会话时长/密码策略/自助注册——`GET/POST /api/admin/settings` 保存即生效，越界自动钳制，CLI `--max-concurrent` 在启动时仍优先）、租户数据总览（`/api/admin/overview` 每账号业务数据统计）、全局任务与审计检索。**`/api/admin/*` 整组走白名单式管理员闸**（v0.2.2，见 4.5.1）|
| 高危分档确认 | 清空/重置业务数据：键入 `DELETE`；**深度重置所有账号**：额外 `POST /api/auth/verify-password` 复核当前登录口令（服务端 scrypt 比对 + 一次性 `verifyTicket` 强校验，口令不随重置请求体传输、不进审计正文，成功/失败均留痕 `verify_password`）。前端口令行 `#resetPwRow` 仅在两条件同时满足时显示；**第二道闸在服务端，前端只是入口** |
| 借鉴文档的取舍 | scrypt（内置）替代 argon2id；JSON 注册表（users.json/settings.json）替代 SQLite；Cookie 会话替代 JWT；审计记「动作+对象+结果」不做字段级 diff 快照；公告/邮件队列**延后**（见 CHANGELOG 已知问题） |

### 4.8.1 自研 ZIP 与产物校验（v0.2.2）

`buildZip()` 手写 local header / central directory / EOCD（零依赖，`zlib.deflateRawSync` 压缩，压不动回落 store）。三处边界处理：

| 项 | 做法 | 不做会怎样 |
|---|---|---|
| UTF-8 文件名 | 通用头 bit11（`0x0800`）+ `0x7075` Info-ZIP Unicode Path Extra Field 双保险 | 老解压软件忽略 bit11，中文名解成乱码 |
| DOS 时间戳 | 年份钳制到 1980..2107（`dosDateField`） | `(year-1980)<<9` 对 1980 年前的 mtime 下溢成垃圾日期 |
| 产出即校验 | `readZipCentralDir()` 从文件尾向前找 EOCD 签名再顺中央目录走，selftest 逐条断言条目数/中文名/bit11/0x7075/年界 | 自研写入器没有现成库可对照，错了没人知道 |
| 便携清单 | 导出包根 `manifest.json` / 工作区包 `portable-manifest.json`：只记录路径、大小、SHA-256、会话 ID、标题、导出时间；清单自身不入 `files`，不复制分享 token、Cookie 或发布配置 | 下载包离开工作区后无法独立核对文件集合与完整性 |
| 隔离恢复验证 | `verify-package [--deep]` 严格校验 ZIP 结构、成员集合、CRC/SHA-256、路径与资源上限；`--deep` 只把已验证字节写入系统临时目录，复用 `cmdVerify` / `cmd_verify` 恢复验证，`finally` 清理 | 哈希账本只能证明字节未变，不能证明包仍可恢复使用 |
| 发布合规 | `scripts/generate_third_party.mjs` 从入库清单、Dockerfile、requirements 与浏览器运行时元数据生成 `THIRD_PARTY_NOTICES.txt` / `sbom.spdx.json`；`FILE-MANIFEST.json` 覆盖发布包全部其它条目，`BUILD-INFO.json` 记录 source commit/dirty、`SOURCE_DATE_EPOCH` 与固定命令 | AGPL 分发与网络服务场景缺少可审计的第三方声明与构建来源 |

> 已用 Python `zipfile` 做**跨实现交叉验证**：CRC 全通过、中文名无损、bit11 与 0x7075 均被识别。

### 4.8.2 浏览器运行时版本键安装（v0.2.2 · Python 端）

`doubao_gui/browser.py` 把便携 Chromium 装到版本键目录，取代早期的固定 `chrome-win64/`：

```
runtime/
  chrome-<version>/      # 版本键安装目录（zip 内层 chrome-win64/ 提上来）
    .runtime_version     # 完成标记 —— 没有它说明是半成品，runtime_browser_path 不认
    chrome.exe
  active.json            # 当前生效版本指针（可切版本/回滚）
  .runtime_links         # 在册版本清单，不在册的旧目录才被 GC
```

三条关键约束：

1. **绝不在验证通过前动已能用的旧运行时**——解压先进 `.staging-*`，校验 exe 存在后同目录 `os.replace` 原子改名。旧代码先 `rmtree` 再解压，下载一断用户就连浏览器都没了。
2. **完成标记门禁**：`_valid_runtime_dir()` 要求标记 + exe 同时存在，下载/解压中断的半成品不会被 `find_browser` 指向。
3. **下载轮换重试**：源列表 × `DOWNLOAD_ROUNDS=3` 轮，每轮把起始源轮换一位（避免同一个坏源连续撞满三轮），半成品目录每次重试前清掉。

### 4.9 发布链路（v1.1.0 引入 · Node 引擎 `wordpress_publish.mjs`，Python 同构 `doubao_gui/publish_wp.py`）

```
导出 md ──> extractFrontmatter（零依赖 YAML 子集）──> parseMdToAst（块 AST）
        ──> collectImageRefs（md 图片语法 + 未知块 JSON 救援 + 裸扩展名兜底，剥离代码块）
        ──> resolveImageBytes（远程: SSRF 三层防护；本地: realpath 白名单根）
        ──> transferImages（落点按文档可见性路由: 公开→MinIO 匿名直链；
            私密→WP 媒体库或 MinIO 私有桶短时效预签名；失败按 needRetry 语义）
        ──> renderWpBlocks（→ Gutenberg 原生块标记；classic 模式剥离块注释）
        ──> wpCreatePost / wpUpdatePost（REST 应用密码 Basic；同题幂等 + --force 更新）
        ──> manifest 回写（publish.post_id/link/images）
```

关键设计（曾对照 v1.1.0 轮发布面审计逐项核验——该历史报告已随 v0.1.0 基线清理移除；SSRF/强校验加固见 [docs/SECURITY-v0.1.0.md](./docs/SECURITY-v0.1.0.md) §3.2 面B）：

1. **SSRF 三层防护**：`isPrivateHost`（IPv4/IPv6 字面量全形态，含 IPv4-mapped/ULA/链路本地/云元数据）→
   `assertPublicHttpUrl`（域名 DNS 解析落点逐 IP fail-closed 复核）→ `fetchPublicUrl`（redirect:"manual"
   逐跳重跑校验，公网 URL 302 到 127.0.0.1 不放行）。`allowPrivateImages: true` 显式放开内网图源。
2. **图片落点路由**：`resolveImageTarget` 按文档 status 路由 —— 私密文档的图片不进匿名可读桶
   （auto：私密→WP 媒体库 / 私有桶预签名；公开→MinIO 匿名直链）；私密文档图片转存失败带 `needRetry`
   标记（编排层进待重试不发布），公开文档保留原 URL 并逐条告警。
3. **MinIO SigV4（path-style，零依赖）**：签名与请求路径共用同一份未编码 key 段（`minioObjectUrl` 导出
   `canonicalUri` 供断言，消除双重编码 403）；对象 key 含完整 64 位 sha256 内容哈希 → 同图复用、绝不覆盖。
4. **幂等**：发布前 `wpFindPostByTitle` 按标题精确检索（per_page=100 + orderby=date&order=asc +
   X-WP-TotalPages 翻页），同题复用 post_id —— manifest 丢失也不重复发文；`--force` PUT 更新原文。
5. **本地路径封禁**：本地图片 realpath 必须落在工作区/导出目录（或显式 `allowExtraImageRoots`）内，
   `../` 逃逸一律拒绝；不把 `process.cwd()` 隐式算作可信根。
6. **凭据**：工作区 `publish.json`（WP 应用密码 + MinIO Secret Key）可加密为 `publish.json.enc`
   （AES-256-GCM + PBKDF2-SHA512，双端同格式互通）；损坏/无主口令时按「配置缺失」分支打印模板，
   绝不回退读旧明文。

---

## 5. Python 端结构

```
doubao_gui/
├── setting.py     # 配置/常量/TOOL_VERSION 事实源（settings 单例；历史调用点 from setting import 兼容）
├── core.py       # Workspace / 解析 / 渲染 / 六层流水线
├── pipeline.py    # scan / collect / batch / init
├── cdp.py         # CdpClient / ensure_chrome / 页面 JS 片段 / CdpCollector
├── mock.py        # MockCollector
├── browser.py     # 浏览器运行时懒下载 / 版本键安装 / 三级解析（见 4.8.2）
├── pure_crypto.py # 纯 Python 加密原语（无外部依赖场景）
├── publish_wp.py  # 发布引擎 Python 侧（与 wordpress_publish.mjs 同构：配置/manifest 完全互通，见 4.9）
├── doubao_gui.py # tkinter 六页签
├── selftest.py    # Python 自测（23 步；断言数实测：py -X utf8 doubao_gui/selftest.py —— 收尾轮 2026-11-09 实跑 271 项 [OK]/0 FAIL，静态口径 260 见 docs_truth_check）
├── feature_manifest.py # Python 侧功能覆盖清单（stable 三态套件，与 scripts/feature_manifest.mjs 同构）
├── test_runner.py # Python 侧功能覆盖 runner（JSON/MD 双报告 + --meta 元测试，与 scripts/feature_runner.mjs 同构）
├── test_publish_e2e.py # 发布真实端到端（真实 WP+MinIO，19 处 check() 断言，运行后自清理）
├── smoke_gui.py   # GUI 冒烟（打桩弹窗防阻塞；项数实测见脚本输出）
├── dl_smoke.py    # 运行时下载冒烟（file:// 小 zip 不拉 196MB；场景数见脚本）
├── verify_real.py # 真实分享页人工验收小工具
├── __init__.py
├── DoubaoSessionTool.spec  # PyInstaller 打包配置（唯一事实源）
├── browser_runtime.json    # 运行时版本/SHA256/mirrorSources 备用镜像清单
├── run.bat        # 启动脚本
└── run.vbs        # 无黑框启动
```

**数据互通**：Python 端直接读写 Node 端的数据文件（`manifest.json` / `cloud_sessions.json` / `links.txt` / `batch_state.json`），无需转换。

**关键约束**：
- `CdpCollector.list_sessions` 必须带 `cloud=None` 参数（与 Node 契约一致）
- `websocket-client` 必须 `suppress_origin=True`（否则 Chrome 403）
- 运行时安装用**同目录临时文件 + `os.replace`** 原子写，不走 `tempfile.mkdtemp()`——Windows 上 `%TEMP%` 下建的文件属主-only ACL，换账户登录同一台机器会读不到

---

## 6. 部署架构

```
┌────────────────────────────────────────────┐
│  Docker 容器（host 网络）                     │
│  ┌──────────────────────────────────────┐  │
│  │ Xvfb :99                              │  │
│  │  └── Chrome（CDP 9222）               │  │
│  │       └── doubao_session_tool.mjs    │  │
│  │             serve --port 8788        │  │
│  └──────────────────────────────────────┘  │
│  ┌──────────────────────────────────────┐  │
│  │ x11vnc → noVNC 6080                   │  │
│  └──────────────────────────────────────┘  │
└────────────────────────────────────────────┘
         │
         ▼ /data（持久化卷：manifest / cloud / profile）
```

---

## 7. 模块化路线图（设计记录；拆分件位于上游开发仓，本仓库不含）

> **本仓库形态注记（2026-11-18 v0.1.0 基线核实）**：本节描述的 `src/` 30 文件拆分与
> `scripts/build_concat.mjs` 构建链**均不在本仓库**（它们保留在上游开发仓）。本仓库以
> `doubao_session_tool.mjs` 主文件为唯一源码事实源——**直改主文件并重过门禁**，不要按本节
> 「编辑请改 src/ / 重跑 build_concat」的流程操作。以下内容作为设计决策与复盘记录保留。

**版本注记**：v0.2.0 已被「租户用户层」（见 §4.8）占用，v0.2.x 又排了工程加固批，v1.1.0 新增了发布链路（见 §4.9，以独立零依赖引擎 `wordpress_publish.mjs` 落地、主文件只做编排 —— 这是「按交付契约边界拆」而非「按层拆」）；**src/ 拆分第一期已落地**（补完轮实施，随本次 v0.1.0 发布：连续区间等价切分 + 零依赖 concat 构建，见下），目录化/三件套细化拆分仍顺延。

**旧 0.1.0（2026-10-04 功能基线版）拆分失败的真正结论**（复盘；勿与本次 v0.1.0（2026-11-08）混淆，见 docs/RELEASE-v0.1.0.md「旧产物重命名说明」）：当时把 `src/` 27 模块**直接当作交付物**、入口改成多文件，导致 selftest 大面积回归失败，于是回退单文件。**失败与「拆分」本身无关，与「交付方式」有关**——本项目的交付契约就是「一个 `doubao_session_tool.mjs` 拷走即用」（服务器更新流程、Docker 镜像、发布 zip 都以单文件为单元）。**正解是：源码放 `src/` 多文件维护，另写一个零依赖 concat 构建脚本，产出单文件作为交付物**，`node doubao_session_tool.mjs` 用法不变。构建脚本本身也要过全部门禁（见下）。

**第一期落地（补完轮实施，随本次 v0.1.0 发布，`scripts/build_concat.mjs`）**：按主文件既有的顶层区块边界做**连续区间等价切分**——30 个 src 文件保持原文行序（不重排、不改写代码行，仅 `00-header.mjs` 的说明性头注换成「构建产物声明」），构建产物除头注外与切分前主文件**逐字节等价**，因此全部门禁基线从机制上不可能回退（构建当日实测：selftest 341/0、check_fe、fe_idcheck 141、fe_tabcheck 20、smoke_serve、smoke_tenant 35/0 全绿）。src 级静态断言随构建执行：**顶层声明跨文件唯一**（防 concat 后静默覆盖/TDZ）、**入口与前端禁止直连内核私有符号**（300-cli.mjs / 210-console-html.mjs 不得出现 `extractSnapshotJson`/`cdpSend` 等清单，只许经由 cmd* / REST 统一入口）、**SECTIONS 清单固定**（清单外 src 文件即红灯）、**import 只许在 00-header**。主文件被直接改动而 src 未同步时构建 fail-closed（`--split` 反向同步回 src/，绝不静默覆盖改动）。

**实际结构（`node scripts/build_concat.mjs` 的 SECTIONS 清单即权威定义）**：

```
src/
├── 00-header.mjs        # 头注（构建产物声明）+ 全部 import（唯一允许 import 的文件）
├── 10-blocktypes.mjs    # block_type 蓝图常量
├── 20-infra.mjs         # log / 时间 / 文本工具（safeFilename / htmlUnescape / deepJsonLoads / dig）
├── 30-collect.mjs       # 半自动采集 + mockCollector + collectorFor
├── 31-lease.mjs         # 账号级锁与租约（⑨-B4）
├── 32-cmd-collect.mjs   # cmdCollect
├── 40-crawl.mjs         # extractSessionId / defaultFetch / tryFetch / cmdCrawl
├── 50-parse.mjs         # extractSnapshotJson / parseThreadPage / blockView
├── 60-render.mjs        # renderHtml / renderMd
├── 70-store.mjs         # Workspace / cloudFind
├── 75-registry.mjs      # 多账号注册表
├── 80-verify.mjs        # cmdVerify
├── 90-zip.mjs           # 零依赖 zip 读写器 + packageExports
├── 95-reset.mjs         # clearBusinessData
├── 100-delete.mjs       # deleteGuardReason / cmdDelete
├── 110-report.mjs       # buildReport / cmdReport
├── 120-sample.mjs       # makeThreadPage / buildSamplePages / buildCloud
├── 130-cdp.mjs          # CDP 客户端 / 登录持久化 / cmdLogin / cmdProbe / cmdScan
├── 140-cmd-init.mjs     # cmdInit
├── 150-batch.mjs        # cmdBatch
├── 160-run-export.mjs   # cmdRun / cmdExport
├── 170-publish.mjs      # cmdPublish（编排；引擎在 ../wordpress_publish.mjs）
├── 180-selftest.mjs     # cmdSelftest
├── 200-serve-state.mjs  # serveState / 任务队列 / 日志环
├── 210-console-html.mjs # 内嵌前端（编辑入口 templates/console.html，构建回写）
├── 220-auth.mjs         # serveJson / auth* 访问控制
├── 230-serve-helpers.mjs# serve 快照 / 审计 / Chrome 租借
├── 240-serve-route.mjs  # serveRoute / serveRouteInner
├── 250-cmd-serve.mjs    # cmdServe（http server 装配）
└── 300-cli.mjs          # 参数解析 / main() 分发
```

**依赖方向**：`300-cli → 250-cmd-serve/160-run-export/.../32-cmd-collect → 130-cdp/90-zip/.../50-parse/60-render → 70-store/75-registry → 20-infra → 10-blocktypes`（序号即拼接顺序 = 单向依赖；禁止循环，违反会以 TDZ/未定义形态在门禁暴露）。后续细化拆分（目录化 / routes-controller-schema 三件套）必须在现有序号文件**内部**进行并每步重跑全部闸门。

**风险点（旧 0.1.0 尝试的教训）**：

| 风险 | 说明 |
|---|---|
| `CdpClient` 跨层调用 | `cmdLogin / cmdProbe / cmdScan` 直接调用，需定义清晰接口 |
| `CONSOLE_HTML` 内嵌前端 | 万行级单文件里最大的字符串区块（字符/行数实测见 docs_truth_check），需整体迁移，`__VNC_FLAG__` 占位符与 `//__CONSOLE_HTML_END__` 界标机制必须原样保留 |
| `serveState` 全局单例 | 需改为显式传入或依赖注入 |
| 一次性拆全量 | 旧 0.1.0 教训：必须**分步拆 + 每步过闸门**，不要一次拆 27 个模块 |
| 交付物仍是单文件 | 构建脚本产出的单文件必须与手维护版行为一致，否则服务器更新流程全链路失效 |

**每步验证闸门（拆分后新增 build_concat 为第一道）**：

```bash
node scripts/build_concat.mjs   # src 静态断言（声明唯一/边界越界/清单固定）+ 重建交付物
node --check doubao_session_tool.mjs
node doubao_session_tool.mjs selftest
node check_fe.mjs          # 输出须含 FRONTEND_SYNTAX_OK
node scripts/fe_idcheck.mjs
node scripts/fe_tabcheck.mjs
node scripts/smoke_serve.mjs
node scripts/smoke_tenant.mjs
```

**第二期计划（域目录细化 —— 本轮仅排期未动工）**：`--split` 红灯刚收口，立即开二期会重新拉高回归面，
故本轮不动结构，只把计划钉细如下。动工前置条件：① 主文件连续一个整轮全部门禁绿灯；② 下方步骤表冻结不再改。
二期在现有序号文件**内部**进行（不重排文件、不新增顶层文件，SECTIONS 清单与锚不变，断言 C 持续生效），
每完成一步**立即按下列顺序重跑全部 8 道闸门**（上表命令即清单；顺序固定：build_concat → node --check →
selftest → check_fe → fe_idcheck → fe_tabcheck → smoke_serve → smoke_tenant，前一道红灯不进下一道）：

| 步 | 内容 | 触碰文件 | 验收口径 |
|---|---|---|---|
| P2-0 | 冻结基线：8 道闸门全跑一遍并留存输出（selftest OK/FAIL 数、docs_truth_check 事实表） | 无（只读） | 8 道全绿，输出留档作为对照基线 |
| P2-1 | 每个 src 文件头部补「域职责 + 依赖方向」注释（纯注释，零代码行变更） | 全部 30 个 | 重建后 node --check + selftest 全绿；行数增量全部来自注释行 |
| P2-2 | 采集域归组：30-collect / 31-lease / 32-cmd-collect 内部按 routes/controller/schema 三件套命名归段 | 3 个 | 全部门禁 + smoke_serve 全绿 |
| P2-3 | serve 域归组：220-auth / 230-serve-helpers / 240-serve-route 内部归段（路由判定 / 控制器 / 入参 schema 三层） | 3 个 | 全部门禁 + smoke_tenant + fe_tabcheck 全绿 |
| P2-4 | 发布域核对 + apply_cfg 统一入参表接线（覆盖全部 42 条路由，骨架见 src/230-serve-helpers.mjs `APPLY_CFG_SPEC`，盘点清单同处注释；届时另行评审接线的分步切法） | 170-publish.mjs + wordpress_publish.mjs 边界核对 | 全部门禁 + scripts/test_publish_unit.mjs；docs_truth_check routes_total=42 不变 |
| P2-5 | 收尾：SECTIONS desc 与实际职责不符的旧注释订正；README/ARCHITECTURE 规模事实行按 docs_truth_check 实时值订正 | 文档 | node scripts/docs_truth_check.mjs → DOCS TRUTH OK |

红线（每步都适用）：① 不改任何函数签名与顶层符号名（静态断言 A 顶会红）；② import 仍只许在 00-header.mjs；
③ 每步一个独立提交粒度，任一闸门红灯立即回退该步、不带红推进；④ CONSOLE_HTML 区块与
`//__CONSOLE_HTML_END__` 界标原样保留；⑤ fail-closed 语义（主文件被直改时 build_concat 拒绝构建）不得绕过。

---

## 8. 扩展点

| 场景 | 扩展方式 |
|---|---|
| 新增采集驱动 | 实现 `mockCollector` 契约（`listSessions / produceShareLink / deleteSession / probe / ensure / close`）|
| 新增命令 | CLI 分发加一条 case + 对应 `cmd*` 函数 |
| 新增页面 | `CONSOLE_HTML` 加区块 + 对应 `/api/*` 路由 |
| 新增账号后端 | `accounts.json` 替换为 DB |
| 多语言渲染 | `renderHtml` / `renderMd` 参数化 |

---

## 9. 性能与资源

| 场景 | 当前表现 | 瓶颈 |
|---|---|---|
| 扫描 1000+ 会话 | `recent_conv` API 翻页，约 50 条/页 | 豆包接口 QPS 限制 |
| 控制台渲染 | 签名比对 + 200 条渲染上限 | DOM 重排 |
| 导出大批量 | 每会话独立目录，无并发 | Node 单线程 |
| `/api/package` | 同步全量读盘 + deflate | 阻塞事件循环（A8）|

---

## 10. 已知架构债务

| # | 债务 | 现状与正解 |
|---|---|---|
| 1 | **单文件规模（万行级，实测见 docs_truth_check）** | 拆分第一期（src/ 30 文件 + concat 构建链）**位于上游开发仓，本仓库不含**——本仓库以主文件为唯一源码事实源，直改并重过门禁（见 §7 注记）。旧 0.1.0（2026-10-04）的失败与拆分无关、与交付方式有关（见 §7）。目录化/三件套细化拆分在上游仓顺延（每步过全部门禁） |
| 2 | **serve 全局单例** | `serveState` 无法多实例 → 依赖注入重构（A3） |
| 3 | **emitLog 反向依赖 serve** | 日志耦合 → LogContext 注入（A2） |
| 4 | **扩展点硬编码** | 新增驱动/命令需改主文件 → 抽象接口（A9） |
| 5 | **Python 端无测试覆盖 CDP** | 真实链路依赖人工验证（`verify_real.py` + GUI 冒烟部分覆盖） |
| 6 | **容器内 root 运行 Chromium** | **已修（分期实施落地，随 v0.1.0 发布）**：entrypoint root 阶段仅接管 /data 属主，随后 setpriv 整体降权 node(UID 1000)，Xvfb/x11vnc/websockify/Chromium/node 全部非 root；Chromium 真实沙箱 `CHROME_SANDBOX=1` 显式启用。剩余：容器内 login/scan/delete 全流程实测需在有 docker 的环境补一轮（见安全报告 R-3 收尾项与 docs/SECURITY-v0.1.0.md §5 R-9） |
| 7 | **`/api/package` 阻塞事件循环** | 同步全量读盘 + deflate（A8）：大批量打包时其他请求排队 |
| 8 | **容器入口未实跑验证** | 本机无 docker/POSIX shell，`docker/entrypoint.sh` 只做了结构自检 + 人工复核；上线前需在服务器实测一次启停（另：X socket 等待失败文案写「20 秒」与实际 10 秒上限不一致，属代码现存小瑕疵） |

> 安全面的风险清单与渗透实测不在本文重复，本周期（v0.1.0）权威版见 **[docs/SECURITY-v0.1.0.md](./docs/SECURITY-v0.1.0.md)**
> （21 条发现 20 修复 / 1 部分修复见其 §2，本周期残留风险台账 R-1～R-10 在其 §5）；访问控制 L0–L4 逐层说明
> 见 §5；更早轮次的 11 类渗透实测报告已随 v0.1.0 基线清理移除（结论性修复已并入本文与 SECURITY.md）。
