# 发布功能：采集文档 → WordPress（图片自动转存 MinIO）

> 引入版本：CHANGELOG **[1.1.0]**（2026-10-25 ·「发布功能正式版」，`publish` 命令与 `POST /api/publish` 随该版引入）；
> 其后的发布引擎安全/健壮性修复见 CHANGELOG [Unreleased]。当前交付版本号以 `TOOL_VERSION` 为准
> （本版 **v0.1.0**，实测 `node scripts/docs_truth_check.mjs` 的 tool_version_mjs / tool_version_py）。
> 引擎双实现、行为与配置完全对齐：
> - Node 版 `wordpress_publish.mjs`（CLI `publish` 命令 + serve 控制台 `POST /api/publish`）
> - Python GUI 版 `doubao_gui/publish_wp.py`（Session Atelier 流水线作业页「05 · 发布」按钮）
>
> 两个版本共用工作区同一份 `publish.json`（同一工作区可混用两种形态，发布状态都在 manifest 里）。

## 它做什么

把**已导出的采集文档**（`exports/<会话>/<标题>.md`，由 `export` 命令产出）发布成 WordPress 文章：

1. **格式转换** — 导出 Markdown 解析为块 AST，再渲染为 WordPress **区块编辑器（Gutenberg）原生块**
   （`<!-- wp:paragraph -->` / `wp:heading` / `wp:list`（支持嵌套）/ `wp:table` / `wp:code` / `wp:quote` /
   `wp:image` / `wp:separator`）。在 WP 编辑器里打开即是结构化区块，可直接编辑，不是一坨经典 HTML。
   行内语法同样转换：`**粗体**`、`*斜体*`、`` `行内代码` ``、`[链接](url)`、`~~删除线~~`；
   所有 HTML 实体先转义再还原受限标签（与导出 HTML 的 safeHref 同思路，只放行 http(s)/相对链接）。
2. **图片转存 MinIO** — 从文档提取图片引用（Markdown `![alt](url)` 语法 + 「未支持块」JSON 片段里
   的图片 URL 启发式救援），本地文件与远程 URL 统一上传到 MinIO，正文 URL 重写为 MinIO 匿名直链。
   - 对象 Key：`<minioPrefix>/<内容哈希前16位>.<扩展名>`（默认 `dev/202610/blog/`）——**同图只存一份**，
     重跑自动复用（先匿名 GET 探测，已存在即跳过上传，**绝不覆盖既有对象**）。
   - 上传后立即匿名 GET 复核（同时验证桶策略允许直链读取）；复核失败会明确报错提示检查桶策略。
   - 单图解析/上传失败**不阻断发布**：保留原 URL 并记录警告。
3. **发布** — WordPress REST API（`POST/PUT /wp-json/wp/v2/posts`，应用密码 Basic 认证）。
   - 幂等：发布成功后把 `publish: { post_id, link, status, images[] }` 回写到 manifest 记录；
     重跑自动跳过已发布文档；`--force` 改为 **PUT 更新原文**（不产生重复文章）。
4. **导出元信息清理** — `> 来源：…`、`> 消息数：…` 工具元信息行与 `> ⚠️ 未支持的块类型` 警告行
   不进入文章正文（警告行里的图片 URL 先行救援）。

## 命令

Node 版：

```bat
node doubao_session_tool.mjs publish --all                    :: 发布全部已导出/已验证文档
node doubao_session_tool.mjs publish --id <会话ID|标题关键词>   :: 发布指定文档
node doubao_session_tool.mjs publish --file <路径.md>          :: 发布单个 md（不经清单，标题取首行 h1）
node doubao_session_tool.mjs publish --all --dry-run          :: 只转换预览（块数/图片清单/前 600 字符），不发布不上传
node doubao_session_tool.mjs publish --all --force            :: 已发布的改为 PUT 更新原文
node doubao_session_tool.mjs publish --all --limit N          :: 定额发布：未发布池按导出顺序最早的前 N 篇（配合定时任务每日额度）
```

**定额发布（`--limit`，2026-11-10 新增）**：仅与 `--all` 组合生效（`--id`/`--file` 不受影响，行为不变）。
候选池仍是 manifest 状态 exported/verified 的文档，其中**已发布（有 post_id）与待重试
（`publish.needRetry`，上轮图片转存失败）的文档不占配额**；按导出顺序
（`exported_at||verified_at||updated_at||created_at||id` 升序，实际数据走 `updated_at`）取前 N 篇，
结果带 `limitApplied`（实际入池篇数）。`N` 合法范围 1..10000；数值参数按 CLI 统一范式解析，
低于下限（如 `--limit 0`）告警后回退默认——即不启用定额池 → **全量发布**（`src/300-cli.mjs:274`、
`src/170-publish.mjs:50-70`）。不带 `--limit` 时路径与旧逻辑逐字等价（`--force` 更新已发、
`--dry-run` 预览仍入池）。

Python GUI 版：Session Atelier「流水线作业」页 →「05 · 发布」→ 点「发布到 WordPress」。
默认发布全部未发布的已导出/已验证文档（幂等，重跑自动跳过）；勾选「已发布过的更新原文（不新建）」
等价于 `--force`。配置缺失时日志里会打印 publish.json 模板。Python GUI 无定额发布与定时发布
（调度器/管理路由属 serve 控制台，见下两节）。

## 配置

工作区根目录 `publish.json`（默认 `<项目>/doubao_workspace/publish.json`；**含密钥，已列入
.gitignore / .zcodeignore，勿提交勿外传**）。缺配置时命令会打印模板。同名环境变量可逐项覆盖
（容器部署用）：`DOUBAO_WP_URL`、`DOUBAO_WP_USER`、`DOUBAO_WP_APP_PASSWORD`、`DOUBAO_WP_STATUS`、
`DOUBAO_MINIO_ENDPOINT`、`DOUBAO_MINIO_BUCKET`、`DOUBAO_MINIO_AK`、`DOUBAO_MINIO_SK`、
`DOUBAO_MINIO_PREFIX`、`DOUBAO_MINIO_PUBLIC_BASE`。

```json
{
  "wpUrl": "http://your-wordpress-site:8080",
  "wpUser": "doubao-publisher",
  "wpAppPassword": "xxxx xxxx xxxx xxxx xxxx xxxx",
  "wpStatus": "publish",
  "minioEndpoint": "https://minio.cnesa.cn",
  "minioBucket": "developer",
  "minioAccessKey": "your-access-key",
  "minioSecretKey": "your-secret-key",
  "minioPrefix": "dev/202610/blog",
  "minioPublicBase": "",
  "imageMaxBytes": 20971520
}
```

| 字段 | 说明 |
| ---- | ---- |
| `wpStatus` | `publish`（默认）/ `draft` / `pending` / `private` |
| `minioPrefix` | 对象 Key 前缀；**桶的匿名读策略必须覆盖该前缀**（如 developer 桶的 `dev/202610/*`），否则图片直链 403，上传复核会直接报错 |
| `minioPublicBase` | 直链前缀，留空 = `<endpoint>/<bucket>`（配 CDN/反代域名时才需要显式设） |
| `imageMaxBytes` | 单图大小上限，默认 20 MB |

## WordPress 侧要求与准备

- WP ≥ 5.6（应用密码）；区块编辑器内容需 WP 5.x+，实测 WP 7.1.3。
- **HTTP 站点必须让应用密码可用**：内网部署在 `wp-config` 加 `define('WP_ENVIRONMENT_TYPE', 'local');`
  （本项目服务器 compose 的 `WORDPRESS_CONFIG_EXTRA` 已加），否则 REST 一律 `rest_not_logged_in`。
- 建议给本工具建**专属发布账号**（作者角色即可），不要共用 admin：
  `wp user create doubao-publisher someone@example.com --role=author`
  `wp user application-password create doubao-publisher doubao-publish`
  （共享账号的应用密码可能被同机的其它自动化清理/轮换，专属账号互不影响。）

## 验收与测试

```bat
node doubao_session_tool.mjs selftest          :: Node 版自测，含第 12 步: 块转换/SigV4 离线断言（不触网）
py -3.14 -X utf8 doubao_gui\selftest.py        :: Python 版自测，含第 15 步: 同款离线断言
node scripts\test_publish_e2e.mjs              :: Node 版端到端（触网）: 真实导出→发布→图片转存→匿名直链 200→幂等/--force→自动清理
py -3.14 -X utf8 doubao_gui\test_publish_e2e.py :: Python 版端到端（同款 21 项断言，运行后自清理）
node scripts\test_publish_unit.mjs             :: 发布引擎/编排离线单测（131 项：块转换/SigV4/定额 limit/栏目注入落盘，零触网）
node scripts\smoke_publish_serve.mjs           :: serve 控制台发布面冒烟（真实 WP：定时发布/栏目路由 S1-S6 + 发布受理/幂等/405，自动清理）
py -3.14 -X utf8 doubao_gui\smoke_gui.py       :: GUI 冒烟（含发布控件构建断言）
```

## 控制台 API（serve 窗口模式 / Docker 租户版）

`POST /api/publish`（**仅管理员/owner**；body: `{ "id": "a001" }` 或 `{ "all": true }`，可选 `force`）
→ 进同账号任务队列（与爬取/验证同一套串行排队，可在「执行队列/事件日志流」页看进度与文章链接）。
控制台作业台「发布」区有对应按钮（勾选=force）。非管理员调用返回 403（发布目标是共享博客）。

租户版注意：publish.json 按工作区读取 —— 默认账号的工作区即挂载卷的 `doubao_workspace/`，
其它账号工作区在 `accounts/<id>/workspace/`；给谁用就把 publish.json 放进谁的工作区。

## 定时发布（控制台调度器）

serve 进程内置 30 秒轮询的定时发布调度器（`src/250-cmd-serve.mjs:165-202`，`setInterval` +
`unref` 不阻碍退出）：每天到点自动给**默认账号**提交一次「发布全部，最多 N 篇」的任务，
走与手动发布同一条任务队列（任务名「定时发布（每日 N 篇）」，可在执行队列/事件日志流页看进度）。
设置存放在注册表根目录 `settings.json` 的 `publishSchedule` 字段（控制台 02 页「定时发布」行、
后台管理 API 均写它，保存即生效无需重启）。Python GUI 单机版无此功能。

### publishSchedule 字段表（settings.json）

| 字段 | 类型 / 默认 | 说明 |
| --- | --- | --- |
| `enabled` | 布尔，默认 `false` | 总开关；严格布尔化——`"yes"`、`1` 等真值一律按 `false` 处理 |
| `dailyCount` | 整数 1..50，默认 `1` | 每日额度（篇）；越界钳回边界、非数字回默认 1 |
| `dailyTime` | `HH:MM`（24 小时制），默认 `"09:00"` | 每日触发时刻，按**服务器本地时区**判定；非法（如 `25:00`）回默认 |
| `startDate` | `YYYY-MM-DD` 或空串，默认空 | 起始日期（从这天起算调度）；空串 = 立即生效；真日历校验，`2026-13-40`、平年 `02-29` 这类脏值回空串 |
| `lastRunDate` | `YYYY-MM-DD` 或空串，默认空 | 调度器内部记账（最近一次触发日期），**API POST 一律忽略该字段**；手改非法值回空串 |

手改 `settings.json` 的脏值不会流入调度器：读取（`loadSettingsStore`）与保存都过
`applySettingsStore` 逐字段钳制（`src/220-auth.mjs:735-750`）。

### 管理 API：GET / POST /api/publish/schedule

闸门与 `POST /api/publish` 同款：仅 admin/owner 放行（免鉴权模式——纯回环零配置或 `--insecure-no-auth`——
下无身份视为放行），普通用户与未知角色一律 403「定时发布设置仅限管理员（发布目标为共享博客）」
（`src/240-serve-route.mjs:111-154`）。

`GET` 返回当前设置与下次计划时刻：

```json
{ "ok": true,
  "schedule": { "enabled": false, "dailyCount": 1, "dailyTime": "09:00", "startDate": "", "lastRunDate": "" },
  "nextRunAt": null }
```

`POST` 为**合并式更新**：只改请求体里出现的字段，未传字段保持原值；`lastRunDate` 一律忽略。
逐字段校验，任一非法值整个请求 400 并带原因（`enabled` 须布尔、`dailyCount` 须 1..50 整数、
`dailyTime` 须 HH:MM、`startDate` 须合法日期或空串）。成功则合并写回 `settings.json` 落盘、
记审计（`action=settings.publish_schedule`）与系统日志，返回合并后的 schedule 与 nextRunAt：

```json
// 请求（只改 enabled 与 dailyCount，其余字段保持原值）
{ "enabled": true, "dailyCount": 3 }
// 响应
{ "ok": true,
  "schedule": { "enabled": true, "dailyCount": 3, "dailyTime": "09:00", "startDate": "", "lastRunDate": "" },
  "nextRunAt": "2026-11-11T01:00:00.000Z" }
// nextRunAt 示例值按 UTC+8 服务器换算（本地 09:00 = UTC 01:00）；当日 09:00 未到则是当天时刻，
// 已过或已触发则如上顺延到明天。
```

`nextRunAt`：未启用 → `null`；否则为 `max(今天, startDate)` 当天 `dailyTime` 的 UTC ISO 串
（本地时区解析）；当天时刻已过、或 `lastRunDate` 已是今天，则顺延到明天同一时刻
（`serveScheduleNextRunAt`，`src/240-serve-route.mjs:710-726`）。

### 调度行为（`servePublishSchedulerTick`，每 30 秒）

- **触发五道闸**（按序全过才触发）：`enabled` → 今天 ≥ `startDate`（未设视为已开始）→
  当前时刻 ≥ `dailyTime` → `lastRunDate` < 今天（**当日去重，每天最多触发一次**）→
  默认账号没有排队/运行中的 publish 任务（其它类型任务不挡，同账号队列自然串行）。
- 时刻判断用**服务器本地时区**；tick 每 30 秒一次，实际触发最多比 `dailyTime` 晚约 30 秒。
- 命中后**先写 `lastRunDate = 今天` 并落盘，再入队任务**（先记账后干活）：
  执行 `taskExecPublish(默认账号, { all:true, limit:dailyCount })`，审计
  `action=publish.schedule.fire`（user=system / ip=scheduler）。
- **停机补发**：错过当日时刻（进程没在跑）后重启，首个满足「当前时刻 ≥ `dailyTime` 且
  `lastRunDate` < 今天」的 tick 即补发当天额度（serve 启动日志与控制台说明文案均有明示）。
- **占用跳过**：默认账号已有 publish 任务在排队/运行 → 本次 tick 跳过且**不写** `lastRunDate`，
  下个 tick 重试，不丢额度。
- 每日额度与 `publish --all --limit N` 同一套定额池语义：只花在未发布文档上（已发布、待重试
  文档不占配额），按导出顺序最早者优先——见上文「定额发布」。

## 栏目自动刷新（WordPress categories 缓存）

### 发布时自动拉取

`cmdPublish` 只要本轮任务非空（`--all`/`--id`/`--file` 均算，`--dry-run` 同样拉取）就在发布前
拉一次 WordPress 栏目（只读 `GET /wp-json/wp/v2/categories?per_page=100&_fields=id,slug,name,count`，
复用 publish.json 的同一套站点与认证）：成功 → **原子写**工作区缓存
`<工作区>/publish_categories.json`（`{"fetchedAt": "<时间>", "categories": [{"id":…,"slug":…,"name":…,"count":…}, …]}`，
`count` 为该栏目现有文章数、统一归一为数字）并挂进结果（`result.categories`）；失败仅告警
（「栏目拉取失败（不影响发布）」）不阻断发布（`src/170-publish.mjs:110-120`）。
`per_page=100` 单页，栏目超过 100 个截断（与 `wpResolveTerms` 同边界，`wordpress_publish.mjs:1426-1428`）。

### GET /api/wp/categories（serve 控制台）

仅管理员/owner（普通用户 403，且其视角固定解析到自己绑定账号的工作区，各账号读写各自的缓存文件）。
行为是**现场拉取一次并回写同一份缓存**，失败时按是否有旧缓存分级回退
（`src/240-serve-route.mjs:157-181`）：

| 场景 | 无缓存 | 有旧缓存 |
| --- | --- | --- |
| 发布配置缺失（publish.json / .enc 都没有） | `400`（提示先写 publish.json） | `200` + `stale:true` + `error`「发布配置缺失（publish.json），返回过期缓存」 |
| 现场拉取失败（WP 不可达 / 反代维护页 / 登录跳转页等） | `502`（`error` 带原因） | `200` + `stale:true` + `error`「现场拉取失败，返回过期缓存: <原因>」 |
| 现场拉取成功 | `200` + `stale:false` + `accountId` + `fetchedAt` + `categories`，并覆盖刷新缓存 | 同左 |

缓存文件缺失、损坏或形状不对（`categories` 非数组）一律按「无缓存」处理——`serveReadCategoriesCache`
只认 `{fetchedAt, categories: [...]}` 形状（`src/240-serve-route.mjs:729-735`）。
控制台 02 页「WP 栏目」行的「拉取 WP 栏目」按钮即此 API（表格列：ID / 名称 / slug / 文章数；
非 200 时把服务端 `error` 原文落进表格面板），发布任务完成后前端也会自动刷一次。

### 与 frontmatter categories / publish.json wpCategories 的关系（本次不改变）

发布时的分类/标签关联**仍按 slug 关联既有词**：取 frontmatter 的 `categories`/`tags`
（未设时回退 publish.json 的 `wpCategories`/`wpTags`），经 `wpResolveTerms` 只匹配 WP 里已存在的词
（slug 或名称命中），词不存在或无创建权限 → 告警跳过、绝不创建新词（`src/170-publish.mjs:253-261`）。
`publish_categories.json` 缓存与 `GET /api/wp/categories` 只是**栏目清单的缓存与展示**（核对栏目
ID / 名称 / 文章数），不参与发布时的分类关联，也不会写入或创建任何 WP 分类/标签。

## Docker 部署

镜像需同时打入两个模块（引擎已拆为独立文件、仍零第三方依赖），Dockerfile 已含：

```dockerfile
COPY doubao_session_tool.mjs /app/doubao_session_tool.mjs
COPY wordpress_publish.mjs /app/wordpress_publish.mjs
```

服务器（172.16.15.83，/opt/doubao-session-tool）已于 2026-10-25 部署 v1.1.0（发布功能正式版）并验证：
容器内 CLI 全流水线发布 3 篇成功；控制台 `POST /api/publish` 登录→任务受理→执行全链路通过。
若工作区没有已导出文档，任务会以「无可发布目标」结束——属正常现象。

## 已知边界

- 表格/嵌套列表按 CommonMark 子集解析；极端嵌套（>4 层）拍平。
- 未知块 JSON 片段的图片救援是启发式（只认 `*image*` 键与图片扩展名 URL），豆包改版可能漏提——漏提的图
  会以原始 JSON 片段出现在「未支持块」里，不会丢数据。
- MinIO 上传走单对象 PUT（图片均小于分片阈值），SigV4 为 path-style、region `us-east-1`。
- `--file` 模式不经清单，因此没有幂等记录，重跑会新建文章（需要覆盖式更新请走清单文档 + `--force`）。
