# USAGE-v0.1.0.md —— 功能使用说明（v0.1.0）

> 2026-11-08。按真实用户旅程组织。权威版本号是 `TOOL_VERSION` 常量（Node `doubao_session_tool.mjs:55`、
> Python `doubao_gui/setting.py:34`，本版均为 **0.1.0**；实测 `node scripts/docs_truth_check.mjs`
> 输出 tool_version_mjs / tool_version_py = 0.1.0）。每条命令/参数都以 `node doubao_session_tool.mjs help`
> 的 usage 文本（`doubao_session_tool.mjs:11744-11836`，2026-11-09 收尾轮实测；撰写时点 :11387-11480）
> 与 `main()` 的参数解析（`:11847` 起）、CLI_OPTIONS（`:11673` 起）为准；控制台界面以 CONSOLE_HTML
> （`:7187-8956`）为准。src 同步重建后行号会整体漂移，符号名为准。

---

## 1. 三种形态与帮助行为

| 形态 | 入口 | 说明 |
|---|---|---|
| CLI | `node doubao_session_tool.mjs <命令> [参数]` | 18 个业务命令（`KNOWN_COMMANDS`）+ `help` |
| Web 控制台 | `node doubao_session_tool.mjs serve` | 浏览器里点按钮完成全部流程（§4） |
| Python GUI | `py -X utf8 doubao_gui/doubao_gui.py` | 与 Node 版同一工作区互通（`doubao_gui.py:1446`），六页（§5） |

帮助行为（本版实测）：

- `node doubao_session_tool.mjs help`（或不带命令）→ 打印全局 usage，退出码 **0**（`:11504-11507`）。
- `node doubao_session_tool.mjs --help` 与任何未知命令 → 打印 `[ERROR] 未知命令: …` + 同一份 usage，
  退出码 **2**（`:11509-11513`；实测 `--help`/`nosuchcmd` 均 exit 2）。
- **子命令没有各自的 `--help`**：给任意子命令传 `--help`（login/probe/scan/run/batch/serve/account/reset/
  init/collect/crawl/export/verify/report/delete/selftest/publish/help 全部实测）一律报
  `[ERROR] Unknown option '--help'…` 后打印同一份全局 usage，退出码 2（`main()` 的 parseArgs 错误分支，
  `:11489-11499`）。查某个命令的用法看 §9 一览表或 usage 文本。
- 退出码：0 正常；1 失败/取消（如 `login --check` 未登录 `:3402`、删除确认被取消 `:4023`）；
  2 参数或命令错误。未预期异常由顶层兜底捕获（`:11690-11701`），ENOSPC/EACCES 打印可操作提示后以 1 退出。

---

## 2. 离线演示（mock，不碰网络）

验证工具本身，全程不访问网络、不登录：

```bat
node doubao_session_tool.mjs selftest                 :: 端到端自测（19 步；静态 `check(` 365 项 = docs_truth_check 口径、运行时 384 项 OK / 0 FAIL = 2026-11-10 重钉复核实测；2026-11-09 收尾轮时点为 351 项）
node doubao_session_tool.mjs init                     :: 生成示例数据
node doubao_session_tool.mjs run --auto               :: 全自动（mock 采集 + 模拟云端删除）
node doubao_session_tool.mjs run --auto --dry-run     :: 预演：只列「将删除清单」，不执行
node doubao_session_tool.mjs report                   :: 统计报告
```

- `init` 写 4 个模拟 thread 页（`sample_data/`，自检 `:4335`；样例页构造 `:2239-2305`）+
  `cloud_sessions.json`（5 个会话，`:4336`、`:2308-2323`，含白名单当前会话 `:2312-2313`）+
  `links.txt`（4 条，注释注明 d004 故意不在清单、用于演示「剩余未爬」，`:246-255`）。
- mock 驱动模拟两个平台行为：会话 a001 首次剪贴板空读返回 `clipboard-empty`（`:338`，采集循环重试，
  `:585`）；消息数 >500 的会话拿不到分享链接 → 登记 `unshareable` 终态（`:325`、`:645`，d004）。
- `run --auto`（不带 `--collector cdp`）的删除只改本地 `cloud_sessions.json`（模拟云端），**本地导出
  归档永不触碰**（`:2117`）；白名单（当前活跃会话）、未过验证、导出文件缺失/为空的会话一律拒绝删除
  （`deleteGuardReason`，`:1916-1941`）。
- 防污染守卫：工作区已有真实痕迹（cloud/manifest 文件存在、raw/export/download 任一非空）时 `init`
  跳过样例注入，只补空清单（`:3590-3612`）；GUI「离线演示」同款守卫（`doubao_gui.py:1118-1126`）。
- `init --force` 只清本账号业务路径并带容器校验，绝不整删注册表根（`:11549-11558`）。

---

## 3. 真实网页模式全流程（CDP 驱动）

```bat
:: ① 登录：弹出专属 Chrome（独立 profile），登录一次 Cookie 永久保存
node doubao_session_tool.mjs login
node doubao_session_tool.mjs login --check            :: 无头检查登录态（未登录退出码 1，:3394-3406）
node doubao_session_tool.mjs login --manual           :: 人工兜底：窗口内登录后回控制台按回车（需 TTY，:3408-3413）

:: ② 校准：巡检页面结构，导出 probe_report.json / probe.png / probe_dom.html（:3471-3479）
node doubao_session_tool.mjs probe                    :: 平台改版后必做

:: ③ 扫描：滚动加载侧边栏，同步全部会话到本地缓存（只读）
node doubao_session_tool.mjs scan                     :: 未登录直接报错提醒先 login（:3499-3502）

:: ④ 采集：逐个会话生成分享链接 → links.txt
node doubao_session_tool.mjs collect --auto --collector cdp
node doubao_session_tool.mjs collect --auto --collector cdp --force   :: 重新采集

:: ⑤⑥⑦ 爬取 → 解析渲染 → 验证（可单层跑，也可 run 一键）
node doubao_session_tool.mjs crawl
node doubao_session_tool.mjs export
node doubao_session_tool.mjs verify
node doubao_session_tool.mjs run --auto --collector cdp               :: 一键到验证为止（不删除）

:: ⑧ 清理：预演 → 正式
node doubao_session_tool.mjs run --auto --collector cdp --auto-delete --dry-run   :: 只列将删除清单
node doubao_session_tool.mjs run --auto --collector cdp --auto-delete --yes        :: 正式（网页端真实删除）
node doubao_session_tool.mjs delete <会话ID|标题> --live --yes        :: 单条网页端删除（安全网仍强制）
node doubao_session_tool.mjs report
```

关键语义：

- **安全默认**：模拟云端（`--auto` 不带 `--collector cdp`）才自动删除；真实网页模式必须显式
  `--auto-delete` 才动云端（`effAutoDelete = autoDelete || (auto && !live)`，`:4007`）。`--dry-run`
  只在删除层生效，需与 `--auto-delete` 同用才会产出「将删除清单」，否则明确提示是死参数（`:4008-4013`）。
- **真实删除闸门**：`run`/`batch` 的 live 删除在非预演时要求交互键入 DELETE，非交互环境必须显式 `--yes`
  （fail-closed，`:4018-4024`、`:3863-3867`、非 TTY 直接拒绝 `:1945-1947`）。
- **断点续跑**：`crawl/export/verify` 重跑自动跳过已完成项，失败记录进重试队列（幂等）。
- `--only <ID|标题关键词>`：自动采集只处理指定会话，先拿一条试跑整条链路；`--force` 忽略断点续采
  全部重新采集（`:11563-11571`）。
- **scan 不推进水位线**（推进只由 collect 做），但复用水位线做整页早停（`:3505-3509`）。
- 删除安全网：当前活跃会话永不删、白名单（id/conversation_id/标题/安全标题任一命中）拦截、
  仅 `verified` 可删、导出文件缺失或为空阻止（`:1916-1941`）；同一会话的多次分享记录按
  `conversation_id` 合并去重，只删一次（`:2072-2093`）；删除后本地 `exports/` 归档保留（`:2117`）。
- 登录判定防误报：轮询中出现首次阳性后等 5 秒复核、再强校验一次，任一阴性回到轮询（`:3440-3455`）。

---

## 4. Web 控制台：两区域八页

`node doubao_session_tool.mjs serve` → `http://127.0.0.1:8787`（默认端口 8787，`:6521`；非法端口 warn
回退 `:11031-11037`）。同一时刻显示一页（`PAGE_ORDER` `:7404`）；每页底部有「下一步」引导条，操作反馈
面板里还会追加可点击的下一步提示。数据台账每 5 秒自动刷新（`:8615`）；事件日志流为 SSE，15 秒心跳保活、
断线自动按 `Last-Event-ID` 补发（`:6583`、`:8443`、`:10455-10456`）。

顶栏（所有登录用户）：账号下拉切换 · 新账号名输入 +「新建账号」（`POST /api/accounts`，须填名字，
`:8486-8503`）·「移除当前账号」（两次点击确认；仅从列表移除、工作区数据保留，`POST /api/accounts/remove`
不带 purge，`:8504-8527`）·「导出数据包」/「修改密码」/「退出登录」（登录态下显示，`:7489-7491`）。

### 作业台（01-05，所有登录用户）

| 页 | 界面元素 → 后端接口 | 做什么 / 下一步 |
|---|---|---|
| **01 账号接入** | 「打开专属浏览器」`POST /api/login/open` ·「检测登录状态」`/api/login/check` ·「二次复核（约 10 秒）」`/api/login/confirm` ·「probe 校准」`POST /api/probe` + 「probe 使用无头模式」勾选 | 拉起/附着专属 Chrome 完成扫码登录；确认登录要「首查阳性 + 间隔 5 秒两次阳性复核」（`:9870-9882`）；账号有任务在跑时 probe 返回 409（`:10943-10946`）。容器部署（`DISPLAY` 存在）点登录会自动弹 noVNC 观看页 `http://<host>:6080/vnc.html`（`:7924-7946`）。→ 02 |
| **02 流水线作业** | STEP1 扫描「扫描云端会话」`POST /api/scan` · STEP2 采集「批量生成分享链接」`/api/collect`（可填 only、勾 force）· STEP3 爬取「抓取分享页并落地」`/api/crawl` · STEP4 验证「完整性校验」`/api/verify` · 发布「发布到 WordPress」`/api/publish`（勾「已发布过的更新原文」=force；仅管理员）· 定时发布「保存定时设置」`GET/POST /api/publish/schedule`（启用/每日篇数/时刻/起始日期，schedStatus 显示下次发布时刻；仅管理员）· WP 栏目「拉取 WP 栏目」`GET /api/wp/categories`（四列表格 ID/名称/slug/文章数，发布完成后自动刷新；仅管理员）· 打包「打包下载档案」`/api/package` · STEP5 清理：「勾选全部已验证」「清空选择」+ 会话清单勾选 + 勾「网页端真实删除（live）」+ 键入 DELETE →「删除所选会话」`/api/delete` · 批量：每批数量（默认 200）+「预演」勾选 + 键入 DELETE →「分批全自动清理」`/api/batch` · 一键模式：半自动（links.txt）`/api/run mode=semi`、演示全自动（mock）`mode=auto-mock`、真实全自动（含删除）`mode=cdp-full` | 六层流水线的图形化入口；扫描与采集不删任何数据，只有清理步骤（勾 live 且键入 DELETE）才真实删云端；`cdp-dry`（真实全自动预演）也是合法 mode（`:6584`、`:10063`）但前端没有按钮，可用 API 调用。→ 03 |
| **03 数据台账** | 状态统计表 +「生成状态报告」`GET /api/report`（无 report.md 时现生成，`:10474-10486`）· 云端会话表（关键词过滤，ID/标题/消息数/状态）· exports 导出产物列表 | 每 5 秒自动刷新；看各状态计数、云端会话与导出文件。→ 04 |
| **04 事件日志流** | SSE 日志流（连接状态签）·「只看所选任务」过滤（任务下拉）·「自动滚动」·「清空画布」· 操作审计：「仅我的操作/全部用户（管理员）」下拉 +「调取审计记录」`GET /api/audit` | 日志先回放历史（环形缓冲）再实时追加；普通用户日志流强制锁在本账号（`:10452-10454`）；审计普通用户只能看自己（`:10722-10729`）。→ 05 |
| **05 执行队列** | 任务表（状态/账号/任务/入队时间/排队等待/执行时长/进度/操作）· 最近 60 分钟吞吐与积压清空 ETA（无样本显示“样本不足”）· 键入 DELETE +「清空任务历史」`POST /api/tasks/clear` | 同一账号串行排队、跨账号并行；仍有任务在跑/排队时清空被 409 拒绝（`:10836-10839`）；普通用户只能清自己账号的（`:10834`）。管理员多出「前往管理区 06」按钮 |

### 后台管理（06-08，仅系统管理员；登录后页签才开闸）

| 页 | 界面元素 → 后端接口 | 做什么 |
|---|---|---|
| **06 危险操作** | 勾选：「连登录态一起重置（深度）」（默认勾）·「作用于所有账号」·「重置后重新注入样例数据」· 键入 DELETE ·「清空业务数据（保留登录态）」→ `POST /api/reset scope=data` ·「重置（按上方选项，默认含登录态）」→ `scope=deep` · 深度+所有账号时追加**当前登录口令复核**（`POST /api/auth/verify-password` 签发一次性票据，服务端强校验，`:10877-10898`） | 数据重置与登录态清除，不可撤销；深度重置所有账号会抹掉每个租户的登录态，故有第二道口令闸。服务端还会审计失败的复核尝试（`:10881-10890`） |
| **07 成员与租户** | 创建用户表单：用户名（3-32 位字母/数字/下划线）、初始密码（留空自动生成临时密码）、角色（普通用户/管理员）、绑定账号（新建工作区账号或未绑定账号）+「创建用户」`POST /api/users` ·「刷新列表」`GET /api/users` · 行内按钮：重置密码 `/api/users/reset`、禁用/启用 `/api/users/status`、换绑工作区 `/api/users/bind`（弹窗输入账号 ID） | 租户 = 一个用户绑定一个工作区账号；临时密码只显示一次并强制首次改密（`mustChangePassword`）；重置密码与禁用都会踢掉全部会话（`:10675-10697`）；不能禁用自己与管理员（`:10689-10694`）；换绑后要求重新登录（`:10712`）；账号仍被用户绑定时移除账号被 409 拒绝（`:10577-10579`） |
| **08 系统管理** | 系统状态 + 数据文件清单 `GET /api/admin/settings` · 系统配置表单（允许自助注册 / 全局并发上限 / 登录失败锁定阈值 / 锁定时长 / 每小时注册上限 / 会话有效期 / 密码最小长度）+「保存配置」`POST /api/admin/settings` · 租户数据总览「刷新统计」`GET /api/admin/overview` · 全局任务「刷新」`/api/tasks?account=all` · 审计检索（按用户名/动作）`/api/audit?scope=all` | 配置保存即生效无需重启，越界值自动钳制（`:9359-9372`）；总览按需统计不自动轮询；`/api/admin/*` 未知子路径明确 404（`:10810-10811`） |

> 普通用户即使手改地址栏 hash 也进不到管理区三页（前端硬闸落回作业台，`:7484-7505`）；服务端
> `/api/admin/*` 与 `/api/users*` 另有白名单式管理员闸（fail-closed，`:10753-10755`、`:10603-10607`）。

### 登录与租户注册（登录遮罩）

- 登录遮罩由 `GET /api/auth/status` 决定显示（`:7546-7562`）；`/api/health` 免鉴权只说明工具名与是否需登录
  （`:9002-9006`）。仅回环监听且未提供口令时保持无鉴权（本机零配置）；**已存在 users.json 的租户部署必须
  提供口令，否则拒绝启动**（`:11118-11126`）。
- 注册（自助注册开关打开时显示「没有账号？注册 →」）：用户名 3-32 位字母/数字/下划线（`:9327`）、
  密码长度 ≥ `passwordMinLength`（**可配置项**：settings.json 6..128、默认 8，见 §8.2；校验实现在
  `src/220-auth.mjs:784-791`——长度阈值取配置值，字母+数字与不得包含用户名为固定规则）→ 注册即登录，
  自动创建并绑定独立工作区（`:7585-7596`）；同 IP 每小时最多 5 个（`:9331-9332`）。
- 登录防枚举：用户不存在与密码错误返回同一文案与状态码（`:9043-9055`）；IP 连错 5 次锁 15 分钟（指数退避，
  `:6531-6532`、`:8911-8918`），用户级锁定并行生效（`:9474-9495`）；登录成功也限速每分钟 20 个新会话
  （`:8705`、`:9072-9077`）；会话有效期默认 12 小时（`:9345`、`:9363`）。
- 强制/自助改密浮层：管理员重置密码后、改密前除改密/登出外所有接口被 403 拦截（`:7513`、浮层注释
  `:7235`）；新密码需输入两次，规则与注册一致（长度 ≥ `passwordMinLength` 可配置默认 8 + 字母数字 +
  不得包含用户名；同一校验函数 `userPasswordPolicyOk` 同时用于注册/改密/管理员重置临时密码，
  `src/220-auth.mjs:782-788`）。
- **首次引导**：非回环监听或显式给过口令的部署，首次启动自动创建 `admin` 用户（绑定 default 账号，口令与
  控制台口令一致；自动生成口令只在日志显前 3 位 + ***，完整口令落盘 0600 文件，`:11129-11153`、`:9296-9306`）。

### serve 启动参数要点

- 口令取值顺序：`--auth-password` > 环境变量 `DOUBAO_CONSOLE_PASSWORD` > `--auth-password-file` >
  已保存哈希 > 自动随机生成（`:9261-9270`）。⚠ 命令行口令可被同机用户经进程列表读到，多用户主机改用
  `--auth-password-file` 或环境变量。
- `--bind 0.0.0.0` 放开监听后强制启用口令鉴权，绝不出现无鉴权的非回环监听（`:11104-11112`）；
  `--allow-host` 声明允许的 Host（不声明则只有被绑定 IP 能访问）；`--trust-proxy` 采信反代头（限流按
  不可伪造的直连 IP 计数，`:9036-9037`）；`--insecure-no-auth` 显式放弃鉴权（危险）。
- `--crawl-allow-host <域名>`（可重复）：控制台模式爬取目标白名单，默认仅 doubao.com，file:// 与
  本地/相对路径一律拒绝（`:11066-11070`）；CLI 单机模式不受影响。
- 并发语义：账号级并行、同账号串行排队，全局默认最多 4 个任务（`--max-concurrent` 钳制 1..64，
  `:11666-11669`、`:11223`）。端口被占时先识别是否本工具控制台已在运行（`/api/health`，`:11187-11200`）。

---

## 5. Python GUI（Session Atelier，六页）

启动：`py -X utf8 doubao_gui/doubao_gui.py [--workspace <目录>]`（唯一 CLI 参数 `--workspace`，支持
`--workspace=` 形式，漏值报错退出 2，`:94-116`）；打包 exe 另有 `--version` / `--selftest`
（`--selftest` 输出落盘 selftest_result.txt，`:1383-1428`）。默认工作区 = 项目目录 `doubao_workspace`
（冻结 exe 时取 exe 同目录，`:40-49`）；目录建不出来回退 `%LOCALAPPDATA%\DoubaoSessionTool\workspace`
（`:1430-1443`）。无租户/登录遮罩概念，任务串行执行（同一时间一个，`TaskRunner`，`:119-170`），
任务历史保留最近 200 条（`:135`）。侧栏：账号卡（当前账号下拉 + 新账号名 +「＋ 新建账号」+
「移除当前账号」——默认账号不能移除、仅移除列表数据保留，`:891-908`）+ 六页导航 + 安全网脚注。

| 页 | 界面元素 → 动作 | 做什么 |
|---|---|---|
| **① 账号接入** | 「打开专属浏览器」（窗口常驻，只断开调试连接）·「检测登录状态」（无头单次评估）·「二次复核（约 10 秒）」（无头三次复核：2.5s+5s+5s 全阳性才通过，`:987-1006`）·「probe 校准巡检」+「probe 使用无头模式」勾选（产物 probe_report.json/probe.png/probe_dom.html，结束回收 Chrome）·「下载/修复浏览器运行时」（弹下载对话框） | 登录操作与浏览器运行环境管理；启动时后台清理 .staging-* 残留并按保留策略修剪运行时（`:205-219`）。运行时布局见 §10 `runtime/` |
| **② 流水线作业** | 01 扫描「扫描云端会话（全量枚举）」· 02 采集「批量生成分享链接」（只处理该会话输入框 + 「重新采集」勾选）· 「后台无头模式」勾选（作用于扫描/采集/一键/分批；无头下剪贴板通道自动降级为弹窗/网络通道）· 03 爬取「抓取分享页并落地」+ 04 验证「完整性校验」· 05 发布「发布到 WordPress」（勾「已发布过的更新原文」/「预演（不写 WP/MinIO）」）· 06 工具：「打包下载档案 (zip)」「生成状态报告」「离线演示 (mock 全自动)」· 危险卡：一键模式「全自动（不删除）」「全自动 + 网页端删除」「半自动（links.txt 驱动）」；分批清理「每批 N 个」（默认 200）+「预演」勾选（默认勾）+ 确认词 DELETE +「分批全自动清理」 | 与 Node 版控制台 02 页同构；「全自动 + 网页端删除」须先在分批清理确认框键入 DELETE 再确认弹窗（`:1171-1176`）；危险操作按提交时刻选中的账号执行（快照防切号误删，`:921-929`） |
| **③ 数据台账** | 状态统计（一行文本）· 云端清单表（筛选框实时过滤；列 ID/标题/消息数/状态；最多渲染前 500 条）· exports 导出产物列表 | 打开页/切账号/任务完成后自动刷新（`:1251-1288`） |
| **④ 事件日志流** | 「自动滚动」勾选 +「清空画布」；错误/警告/步骤行分色 | 实时日志流，与各页操作输出同步 |
| **⑤ 执行队列** | 任务表（ID/任务/状态/开始/错误） | 已提交任务，串行执行（同一时间一个） |
| **⑥ 危险操作** | 「连登录态一起重置（深度）」勾选 + 确认词 DELETE +「清空业务数据（保留登录态）」「重置（深度时含登录态）」 | 只作用于当前选中账号；清 会话清单/链接/原始页/导出/下载包/报告/batch_state/sync_state（`:1201-1211`）；深度重置先经 CDP 通知浏览器退出再删 profile，删除失败显式报错绝不静默（`:1212-1244`）。无 `--account/--all-accounts/--seed` 等价项 |

GUI 无各自的浏览器窗口管理命令；登录态与账号、清单数据与 Node 版完全互通（同一 `doubao_workspace`，
`:1446`）。

---

## 6. 发布功能（采集文档 → WordPress，图片自动转存 MinIO）

完整说明见 [docs/PUBLISH.md](./PUBLISH.md)。要点（全部对齐 `wordpress_publish.mjs` 与 `cmdPublish`
`doubao_session_tool.mjs:4119-4320`）：

```bat
node doubao_session_tool.mjs publish --all                    :: 发布全部已导出/已验证文档（幂等跳过已发布；候选口径= manifest 状态 exported 或 verified，src/170-publish.mjs:46-48）
node doubao_session_tool.mjs publish --id <会话ID|标题关键词>   :: 发布指定文档
node doubao_session_tool.mjs publish --file <路径.md>          :: 发布单个 md（不经清单；无幂等记录）
node doubao_session_tool.mjs publish --all --dry-run          :: 只转换预览（块数/图片清单/前 600 字符），不发布不上传
node doubao_session_tool.mjs publish --all --force            :: 已发布的改为 PUT 更新原文
node doubao_session_tool.mjs publish --all --post-title <标题> :: 覆盖文章标题（缺省用 frontmatter/文档标题）
node doubao_session_tool.mjs publish --all --limit N          :: 定额发布：未发布池按导出顺序最早的前 N 篇（已发布/待重试文档不占配额；1..10000，低值告警回退=全量；2026-11-10 新增）
```

- 流程：导出 Markdown → Gutenberg 原生块（段落/标题/嵌套列表/表格/代码/引用/图片/分隔线；`wpEditorType:
  classic` 时渲染经典 HTML）→ 图片转存 → WP REST 发布（应用密码 Basic 认证）→ manifest 回写
  `publish: { post_id, link, status, images[] }`（`:4303-4308`）。
- 图片：按内容哈希前 16 位命名、同图只存一份、绝不覆盖既有对象；SVG/可执行标记拒绝转存保留原 URL；
  单图失败不阻断发布。图片落点路由 `imageTarget: auto|wp-media|minio`——私密文档（status=private）默认走
  WP 媒体库；MinIO 私有桶（`minioPrivateBucket: true`）改发短时效预签名 URL（`minioPresignExpiresSec`
  默认 3600）；私密文档图片转存失败带 `needRetry`（引擎契约 `wordpress_publish.mjs:1004-1022`）。
  「该文档进待重试不发布」**双端均已接线**（Python `publish_wp.py:1195-1206` 闸门；Node 端于
  2026-11-08 收尾轮接线，本段 2026-11-10 按现行代码修正——此前「Node 端尚未消费」表述已过时）：
  Node `cmdPublish` 透传 docStatus（frontmatter `status` → 转存层，`src/170-publish.mjs:135-136,191`）、
  失败项带回 `needRetry` 标记（`:198-202`）、发布前 `imagesNeedRetry` 闸门拦截（私密文档图片转存
  失败 → 不发布、manifest 标 `publish.needRetry`、进 failed，`src/170-publish.mjs:212-226`），
  修复后重跑自动重试（无 post_id 不会命中幂等跳过）；`--limit` 定额发布时待重试文档不占配额
  （2026-11-10 起，见 docs/PUBLISH.md「定额发布」）。
- 幂等：已发布过自动跳过（`:4173-4176`）；另有 WP 侧同题检测（manifest 丢失也不重复发同题文章，
  `:4264-4280`）。`--dry-run` 判定提前到转存之前——远程图只做 HEAD 大小探测，不整图下载、不落桶
  （`:4200-4244`）。
- 配置：工作区 `publish.json`（缺配置打印模板，`:4130-4134`；**含密钥，已列入 .gitignore**）。同名环境变量
  可逐项覆盖（`wordpress_publish.mjs:66-83`）：`DOUBAO_WP_URL / DOUBAO_WP_USER / DOUBAO_WP_APP_PASSWORD /
  DOUBAO_WP_STATUS / DOUBAO_WP_EDITOR_TYPE / DOUBAO_WP_CATEGORIES / DOUBAO_WP_TAGS /
  DOUBAO_MINIO_ENDPOINT / DOUBAO_MINIO_BUCKET / DOUBAO_MINIO_AK / DOUBAO_MINIO_SK / DOUBAO_MINIO_PREFIX /
  DOUBAO_MINIO_PUBLIC_BASE / DOUBAO_ALLOW_PRIVATE_IMAGES / DOUBAO_IMAGE_TARGET /
  DOUBAO_MINIO_PRIVATE_BUCKET / DOUBAO_MINIO_PRESIGN_EXPIRES_SEC`。设置 `DOUBAO_PUBLISH_MASTER_KEY`
  后运行一次发布即自动把明文 publish.json 迁移为加密的 `publish.json.enc`（AES-256-GCM + PBKDF2，明文
  删除；主口令丢失则加密配置无法恢复）——**双端同实现**：Node `wordpress_publish.mjs:183-220`（cmdPublish
  与 serve 发布任务共用 `loadPublishConfig`）、Python `publish_wp.py:112-154`。`imageMaxBytes` 默认 20MB、
  下限 1024（`:249`）。
- 控制台：02 页「发布」按钮 / `POST /api/publish`（仅管理员，进同账号任务队列；body `{all:true}` 或
  `{id:"…"}`，可选 `force`；`:10490-10504`）。管理员另可设定时发布（`GET/POST /api/publish/schedule`，
  30 秒轮询调度器每日自动给默认账号发 `--limit` 额度篇，见 docs/PUBLISH.md「定时发布」）与拉取 WP 栏目
  （`GET /api/wp/categories`，写 `publish_categories.json` 缓存，见 docs/PUBLISH.md「栏目自动刷新」，
  均 2026-11-10 新增）。Python GUI：② 页「05 · 发布」。
- publish 命令于 CHANGELOG [1.1.0]（2026-10-25）引入；PUBLISH.md 原文的「v1.0.0 之后引入」为版本
  事实漂移，已随本版修正。

---

## 7. 分批全自动 batch

```bat
node doubao_session_tool.mjs batch --collector cdp --batch-size 200 --dry-run   :: 预演
node doubao_session_tool.mjs batch --collector cdp --batch-size 200 --yes       :: 正式
node doubao_session_tool.mjs batch --collector cdp --once                       :: 只跑一批
node doubao_session_tool.mjs batch --collector cdp --skip-failed                :: 本轮不重放失败项
```

- 每批 N 个（默认 200，钳制 1..10000，`:11622`）：采集 → 爬取 → 导出 → 验证 → 网页端删除 → 下一批，
  自动循环到清单清空（兜底轮数上限 500 轮 `maxLoops`，`:3870`）。
  ⚠ **批量全自动模式中没有人工程序性环节**（serve 的 `cdp-full` 一键模式同理）——README「删除红线」里
  「删除前需人工核对消息数」在工具内**没有对应的强制闸门**，其落点是流程性的：正式跑前先 `--dry-run`
  预演并人工审阅「将删除清单」，或用 `--once` 逐批推进、每批核对后再放行；属已知流程性缺口
  （真机核对 `message_count_per_conv` 排期中，docs/RELEASE-v0.1.0.md「遗留事项」第 5 条）。
- **显式三态账本** `batch_state.json`：`completed`（已终结：deleted/unshareable 有 manifest 终态背书）、
  `attempts`（连续轮数）、`failUpd`（上次失败时会话的 update_time 快照）、`results`（confirmed/failed 记账）、
  `in_flight`（认领租约：claimedAt/host/pid/command；进程中断残留按 TTL/死进程自动回收重排队，
  `:3889-3897`）；写盘走 `_version` 乐观并发，冲突重读重放绝不盲写覆盖（`:3810-3832`）。
- **连续 3 轮跳过与恢复**：连续 3 轮未终结的会话登记跳过；但若该会话自上次失败后 `update_time` 有新高
  （用户又聊了几句），自动**重置重试预算**继续处理（`:3951-3970`）。
- **`--skip-failed`**：failed 独立记账，本轮不重放失败项（`replayFailed`，`:11629`）。
- **`--yes` 是真闸门**：`live` 且非预演时不带 `--yes` 走交互确认（键入 DELETE），非交互环境直接拒绝并
  提示（`:3860-3867`）。
- 不带 `--collector`（即非 live）时只导出验证、不删除（`:3910-3912`）；live 由 `--collector cdp` 决定。
- serve 控制台的 `/api/batch` 非预演请求必须带 `confirm:"DELETE"`（后端强校验，`:10971-10980`）。

---

## 8. 多账号与多租户

### 8.1 多账号（CLI / GUI）

```bat
node doubao_session_tool.mjs account list
node doubao_session_tool.mjs account add --name 账号B          :: 自动分配 CDP 端口与独立工作区（id 形如 acc-2）
node doubao_session_tool.mjs account rename acc-2 新名称
node doubao_session_tool.mjs account remove acc-2 --purge --yes :: 连工作区与登录态一起删（需键入 DELETE 或 --yes）
```

- 每个账号：独立工作区（`accounts/<id>/workspace`）+ 独立 Chrome profile + 独立 CDP 端口
  （= 现有最大端口 + 1，从 9223 起自动分配，`allocCdpPort`，`:1412-1414`；默认端口 9222）。
- default 账号工作区 = `<root>` 本身（零迁移）；**默认账号不可移除**（`:11261`）。
- `--cdp-port`/`--profile-dir` 只对 default 账号生效；其它账号强制用注册表里的隔离值（防 Cookie 串号，
  `:1423-1428`）。
- `--purge` 有路径收容器校验：待删路径必须是注册表根的严格子路径，否则拒绝并提示修 `accounts.json`
  （`:1475-1482`）；账号仍被用户绑定或有任务在跑时，控制台移除被 409 拒绝（`:10577-10583`）。
- `accounts.json` 损坏时改名留档、绝不静默重建（`:1320-1344`）；工作区 JSON 损坏同款先留档再回退
  （`:1248-1263`）。

### 8.2 多租户（控制台，users.json 存在即租户模式）

- **隔离**：普通用户的任务视图（`:10817-10819`）、账号列表（`:10507-10514`）、日志流（`:10452-10454`）、
  审计（`:10722-10729`）全部按身份收窄；「新建/移除账号」按钮对普通用户隐藏（`:7510-7512`，账号在注册时
  自动创建并绑定）。
- **打包带走**：顶栏「导出数据包」→ `POST /api/workspace/package` →
  `doubao_workspace_<账号>_<时间戳>_<序号>.zip`，只含业务数据（manifest/cloud/links/report/raw/exports/
  sample_data/downloads/batch_state），**绝不含 chrome-profile 登录态**，也绝不含注册表/用户库/审计
  （`:9629-9634`，自检断言 `:5294-5295`）。ZIP 内额外包含 `portable-manifest.json`，用于独立核对文件集合与 SHA-256；它不替换工作区根状态账本 `manifest.json`。
- **管理员**：创建用户（临时密码一次性返回，强制首次改密）、重置密码（踢全部会话 + 强制改密）、
  启用/禁用（禁用即踢下线）、换绑账号（换绑后要求重新登录）——见 §4 页 07。
- **系统配置**（settings.json，页 08 保存即生效）：maxConcurrent 1..64（默认 4）、loginMaxFails 1..100
  （默认 5）、lockMinutes 1..1440（默认 15）、registerRatePerHour 1..1000（默认 5）、sessionHours 1..720
  （默认 12）、passwordMinLength 6..128（默认 8）；2026-11-10 新增定时发布 `publishSchedule`
  （enabled / dailyCount 1..50 / dailyTime HH:MM / startDate / lastRunDate，逐字段钳制、保存即生效，
  经 `GET/POST /api/publish/schedule` 或控制台 02 页「定时发布」行管理）；allowSelfRegister 随 users
  库保存（`:9359-9372`、`:10778-10792`）。

---

## 9. CLI 命令一览表（以 usage 文本与实际解析为准）

| 命令 | 参数 | 说明 |
|---|---|---|
| `help` | — | 打印 usage（exit 0）；`--help` 与未知命令打印 usage 并返回 2；**子命令不支持 `--help`**（报 Unknown option 后打印全局 usage） |
| `init` | `[--force]` | 生成示例数据；`--force` 重建（只清本账号业务路径，带容器校验） |
| `collect` | `--auto` `[--force]` `[--only <ID\|关键词>]` `--text "…"` `--file <路径>` `--clipboard` `--collector mock\|cdp` | 自动/半自动采集；`--collector cdp` 即自动采集 |
| `crawl` | `[--retries N]`（默认 5，钳制 1..20） | 抓 thread 页 → `raw/`；失败入队，重跑自动重试 |
| `export` | `[--retries N]` | 解析+渲染 → `exports/<安全标题>[-<会话ID>]/`（HTML+MD） |
| `verify` | — | 文件完整性 + 消息数与云端比对；跑完即自动打包（`:1544`） |
| `verify-package` | `<zip路径> [--deep]` | 校验成员集合、CRC、SHA-256、大小与路径安全；`--deep` 在隔离临时目录恢复验证并写 `verification.json` |
| `report` | — | 生成 `report.md` |
| `delete` | `<ID\|标题>` `[--yes]` `[--live]` `[--dry-run]` `[--whitelist <串> …]`；或 `--all-verified [--yes]` | 手动删除；`--live` 走网页端；白名单/完整性安全网强制生效；按 conversation_id 合并去重 |
| `run` | `[--auto] [--collector cdp] [--auto-delete] [--dry-run] [--only] [--force] [--retries N] [--yes]` | 流水线入口；`--auto-delete` 才进删除层 |
| `batch` | `--collector cdp [--batch-size 200] [--yes] [--dry-run] [--once] [--skip-failed]` | 分批全自动；三态账本断点续跑 |
| `login` | `[--check] [--manual] [--headless] [--timeout 600]` | 专属 Chrome 登录态管理；`--timeout` 下限 30s（`:11590`） |
| `probe` | `[--headless]` | 页面结构巡检，导出校准留档 |
| `scan` | `[--headless]` | 扫描网页会话列表 → `cloud_sessions.json` |
| `serve` | `[--port 8787] [--max-concurrent 4] [--no-open] [--bind 0.0.0.0 --allow-host …] [--auth-password …\|--auth-password-file …] [--insecure-no-auth] [--trust-proxy] [--crawl-allow-host <域名>]` | 本地 Web 控制台（详见 §4） |
| `account` | `list` \| `add --name <名> [--cdp-port N]` \| `rename <id> <名>` \| `remove <id> [--purge] [--yes]` | 多账号管理；remove/rename 缺 id 时打印用法行（`:11989-11992`，2026-11-09 收尾轮实测；撰写时点 :11633-11635） |
| `reset` | `[--data] [--deep] [--account <id>\|--all-accounts] [--yes] [--seed]` | 清空/重置；`--data` 与 `--deep` 同时给出报错（`:12006-12008`；撰写时点 :11649-11651）；深度重置连登录 profile 一起删 |
| `publish` | `--all` \| `--id <会话ID\|标题>` \| `--file <md路径>`，`[--dry-run]` `[--force]` `[--post-title <标题>]` `[--limit N]` | 发布到 WordPress 区块编辑器（详见 §6 与 docs/PUBLISH.md）；`--limit` 定额发布（未发布池按导出顺序前 N 篇，1..10000，2026-11-10 新增） |
| `selftest` | — | 端到端自测（临时目录 + 全量断言；2026-12-09 实跑 Node 459 项、Python 313 项 OK / 0 FAIL） |

全局参数：`--workspace <目录>`（默认 `doubao_workspace`，多账号场景下它是**注册表根目录**）·
`--account <id>`（默认 default）· `--dry-run` · `--retries N` · `--only <ID|关键词>` · `--force`。
网页模式参数：`--chrome-path` · `--cdp-port 9222` · `--profile-dir` · `--doubao-url` · `--headless` ·
`--timeout 600`（`--cdp-port`/`--profile-dir` 只对 default 账号生效；`--headless`/`--timeout` 对
login/probe/scan 与 run/batch/collect 的 cdp 驱动同样生效，`:1423-1437`；`--timeout`（秒）为 CDP 单次
调用超时上限，usage 注明钳制 30..1800）。

---

## 10. 数据文件说明表

| 文件/目录 | 作用与要点 |
|---|---|
| `manifest.json` | 状态机账本：`pending→crawled→exported→verified→deleted`，另有 `failed`（重试队列）/`unshareable`；不在账本的云端会话由状态接口/GUI 补显为 `cloud_only`（`doubao_session_tool.mjs:9743`、`doubao_gui.py:1270`）；键是分享链接 token，记录带 `conversation_id`（真实会话 ID）与 `syncedTo`；发布回写 `publish: {post_id, link, status, images[]}`（`:4303-4308`） |
| `cloud_sessions.json` | 云端清单缓存（scan 写入）；删除层只改它；含 `whitelist` 与 `current_session_id` |
| `links.txt` | 采集层产物：自动采集填充 / 半自动手动追加；按会话 ID 去重 |
| `batch_state.json` | 分批账本：`completed`/`attempts`/`failUpd`/`results`/`in_flight` + `_version` 乐观并发；清空业务数据时一并删除（`:1823-1833`） |
| `sync_state.json` | 采集增量水位线（**双端均写**：Node collect/scan；Python `doubao_gui/db/__init__.py:320` `save_sync_state`、`pipeline.py:309` 调用——本周期已同构移植，旧表述「Python 端当前不写此文件」已过时）：`{version, syncedTo, at, sessions}`；只增不减，**随业务数据一起清空** |
| `raw/` | 爬取层原文（thread 页 HTML） |
| `exports/<安全标题>[-<会话ID>]/` | 每会话一夹：`<标题>.html` + `<标题>.md` + `.session_id`（属主标记，目录重名或无标记时加 ID 后缀防串目录，`:4078-4086`） |
| `downloads/` | `doubao_exports_<YYYYMMDD>_<HHMMSS>_<三位序号>.zip`（导出打包，`:1796`）与 `doubao_workspace_<账号>_<同式 stamp>.zip`（整包带走，`:9634`）；序号防同一秒内互相覆盖 |
| `sample_data/` | 离线演示样例页（mock 专用） |
| `chrome-profile/` | 专属 Chrome profile（含豆包登录 Cookie，**等同凭据**，已入 .gitignore） |
| `probe_report.json` / `probe.png` / `probe_dom.html` / `calib_*.*` | 校准留档（probe 与采集失败时的 dumpForCalibration 产出；随业务数据一起清空，`:1823-1831`） |
| `accounts.json` | 多账号注册表（id/name/workspaceRoot/profileDir/cdpPort）；损坏时改名留档绝不静默重建（`:1320-1344`） |
| `tasks.json` | 任务历史（上限 200 条，`TASKS_MAX`，queued/running 永不淘汰，`:6587`、`:6704-6710`） |
| `users.json` | 租户用户库（0600 原子写 `:9422-9423`；损坏拒绝启动 `:11099-11102`） |
| `audit.jsonl` | 操作审计（追加式 JSONL；>5MB 轮转为 `audit-<YYYYMMDD>_<HHMMSS>[-n].jsonl`，保留一代，`:9326`、`:9522-9538`） |
| `settings.json` | 系统配置（并发/锁定/注册上限/会话有效期/密码最小长度/定时发布 `publishSchedule`），保存即生效 |
| `publish_categories.json` | WP 栏目缓存（发布任务非空时由 `cmdPublish` 拉取落盘；`GET /api/wp/categories` 现场拉取回写同一份；`{fetchedAt, categories:[{id,slug,name,count}]}`，2026-11-10 新增，见 docs/PUBLISH.md「栏目自动刷新」） |
| `.console_auth.json`（+`.plain`） | 控制台口令哈希（scrypt，0600）/ 自动生成口令的明文（0600，只落盘不进日志，日志仅显前 3 位 + ***，`:9296-9306`、`:11131-11139`） |
| `publish.json`（+`.enc`） | 发布配置（WP 应用密码 + MinIO 密钥，已入 .gitignore；设 `DOUBAO_PUBLISH_MASTER_KEY` 后自动迁移为 AES-256-GCM 加密的 publish.json.enc） |
| `runtime/`（Python 端） | 浏览器运行时版本键布局：`runtime/chrome-<版本号>/`（内含 `chrome.exe` 与 `.runtime_version` 完成标记）+ `active.json`（当前生效指针）+ `.runtime_links`（在册清单，可回滚）；不在册的旧版本会被回收；查找顺序 应用目录/runtime/ → %LOCALAPPDATA%/DoubaoSessionTool/runtime/（`doubao_gui/browser.py:31-44,86-91`）；不在册僵尸条目与 .staging-* 暂存启动时清理 |

容器部署（`DISPLAY` 存在）时的浏览器窗口画在 Xvfb 虚拟桌面上，控制台点「打开专属浏览器」自动打开
noVNC 观看页 `http://<host>:6080/vnc.html?autoconnect=true`（`:7924-7946`、`:9849`）。

状态速查：`待爬 pending` / `已抓取 crawled` / `已导出(待验证) exported` / `已验证 verified` /
`失败(重试队列) failed` / `云端已删 deleted` / `不可分享 unshareable` / `仅云端 cloud_only`
（`doubao_gui/setting.py:18-27`）。
