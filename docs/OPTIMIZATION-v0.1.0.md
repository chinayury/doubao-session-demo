# OPTIMIZATION-v0.1.0.md —— 功能优化与新增日志（v0.1.0）

> **v0.1.0 基线注记（2026-11-18）**：① 本文为 2026-11-08 定稿的周期记录，文中引用的 v1.0.0 / v1.1.0 系列
> 历史文档已随 v0.1.0 基线清理移除（结论性内容已并入本文与 BUGFIX-v0.1.0 / SECURITY.md）；
> ② §8.1 的 src/ 拆分与 `build_concat` 构建链**位于上游开发仓，本仓库不含**——本仓库以
> `doubao_session_tool.mjs` 主文件为唯一源码事实源（直改主文件并重过门禁），该节「编辑入口变化」
> 指引仅适用于上游仓。

- **文档版本**：v0.1.0（与源码版本事实一致：本轮实测 `doubao_session_tool.mjs` 与 `doubao_gui/setting.py` 的 `TOOL_VERSION` 常量均为 `"0.1.0"`，且 `node scripts/docs_truth_check.mjs` 输出 tool_version_mjs / tool_version_py 均 0.1.0）
- **日期**：2026-11-08
- **性质**：本优化周期（计划评审 → 分模块实施 → 门禁反馈修复 → 补完轮 → 安全加固轮）落地事项的功能优化与新增日志
- **组织方式**：按模块组织；每个模块下分**新增功能 / 功能增强 / 重构与质量**三类，借鉴来源单列「借鉴落地」条目并在第 9 节给总表；第 10 节为**明确不做的（负清单摘要）**；第 11 节为遗留与诚实边界。

> **口径声明（引用前必读）**
> - 文中 `:NNNN` 行号为 **2026-11-08 文档定稿时点实测**，此后随代码演进会漂移；检索请以条目内的函数名/常量名/路由字符串定位，不要按行号找。
> - 标注「**本轮实测**」= 撰写本文档的会话内实跑（命令与结果原文引用，见第 0 节及各条目）；标注「**实施记录实测**」= 各实施轮报告的实跑结论，本文档未复跑。
> - 来源材料：本周期计划事项（P0/P1/P2 计划清单）、各模块实施记录、`docs/同类项目可借鉴要点清单-*.md`（借鉴点 B1–B8 × browserless / feapder / DrissionPage / PicList / moondownloader / steel-browser / elog / ArchiveBox）。

---

## 0. 门禁实测基线（2026-11-08，本轮实跑）

| 检查 | 命令 | 结果 |
|---|---|---|
| 主文件语法 | `node --check doubao_session_tool.mjs` | NODE_CHECK_OK |
| 文档数字门禁 | `node scripts/docs_truth_check.mjs` | DOCS TRUTH OK —— tool_version 0.1.0 / 0.1.0；mjs 691,949 B / 11,703 行；CONSOLE_HTML 102,228 字符 / 1,767 行；路由 serve 32 + auth 8 = **40**（口径「路径判定分支去重」，与「唯一路径串」39 不得混用）；Node selftest 静态计数 339 断言 / 19 个 step 横幅；Python selftest 静态计数 256 断言（口径＝`\bcheck(` 出现次数，**含 selftest.py:35 的 `def check(` 定义行**；「调用点」口径 255，见 docs/ACCEPTANCE-v0.1.0.md 1.2）；scripts 19 个文件（mjs 17 个）；doubao_gui 15 个 .py（**口径＝顶层枚举**，另有 buffer/db/dedup/network/utils 五个分包 `__init__.py`，递归合计 20）；docs **23** 个 .md（2026-11-08 修订会话复跑 docs_truth_check 实测；撰写时点为 16，套件文档全部落位后增长）；release_include_files 13（**口径＝INCLUDE_FILES 中带子目录前缀的收录件数**：docker/ 1 + scripts/ 12；根级收录另 15 项，与 DEPLOY §3.4 列表一致）；DEPLOY 文件列表 ⊆ make_release INCLUDE_FILES 无缺失（口径＝根级文件，对 DEPLOY-v1.0.0 / DEPLOY-v0.1.0 两份的 `for f in` 列表核对） |
| 前端语法 | `node check_fe.mjs` | FRONTEND_SYNTAX_OK 62998 chars（数组 1767 行） |
| 前端 id 一致性 | `node scripts/fe_idcheck.mjs` | html ids 141 / el refs 130 / IDS 141 全解析（ALL_EL_REFS_RESOLVE + ALL_IDS_RESOLVE） |
| 前端页签结构 | `node scripts/fe_tabcheck.mjs` | TABCHECK_OK（20 项全 OK） |
| 路径穿越守卫 | `node scripts/test_traversal_guard.mjs` | TRAVERSAL TEST PASS（工作区引用与 cwd=秘密目录引用均拒、无上传、死链图片块已丢弃） |
| 发布引擎单测 | `node scripts/test_publish_unit.mjs` | PUBLISH UNIT PASS —— 123 项全部通过（离线 fake，不触网） |
| Node 端到端自测 | `node doubao_session_tool.mjs selftest` | SELFTEST PASS —— 全部断言通过（输出 `[OK]` 计 357、`FAIL` 计 0） |
| Python 端到端自测 | `py -X utf8 -I doubao_gui/selftest.py` | SELFTEST PASS —— 全部断言通过（步骤 1–23；`[OK]` 计 267，文本统计） |

> 本轮**未实跑**（按实施记录口径引用或如实标注未跑）：`scripts/smoke_serve.mjs`、`scripts/smoke_tenant.mjs`（需起真实 serve）；`scripts/test_publish_e2e.mjs` / `smoke_publish_serve.mjs` 真网联调（需真实 WP/MinIO 外网；Python 侧实施记录曾跑过 E2E PASS）；Docker 容器实跑（本机无 docker）；`doubao_gui/smoke_gui.py` / `dl_smoke.py`（需桌面会话/下载隔离环境，实施记录实测 22 项 / 9 项全绿）。
>
> **实跑口径说明（2026-11-08 修订轮补）**：上段「未实跑」是**本文档撰写会话**的口径；同日 RELEASE /
> SECURITY 撰写会话在具备局域网 WP/MinIO 的环境实跑过 smoke_serve / smoke_tenant / smoke_publish_serve /
> dl_smoke 并记 PASS（见 docs/RELEASE-v0.1.0.md 门禁表、docs/SECURITY-v0.1.0.md §4.2）——两类记载并存系
> **同日不同会话的环境差异**，非同一会话自相矛盾（其中 dl_smoke 本周期已离线化，`dl_smoke.py` 打桩只走
> 本地 file:// 源，无需下载隔离环境即可跑）。2026-11-08 **文档修订会话**已复核：smoke_serve / smoke_tenant
> （运行时 [OK] 35）/ smoke_gui / dl_smoke 实跑 PASS，双端 selftest 357/0 与 267/0 PASS；test_publish_e2e /
> smoke_publish_serve / Docker 修订会话仍未复跑。

---

## 1. 采集流水线与状态管理（Node pipeline + Python pipeline/core/db）

### 1.1 新增功能

**① 双 ID 空间打通（分享 token ≠ 真实会话 ID，双端同构，P0）**
- 改了什么：`cmdVerify` 按 `rec.id` 未命中再按 `conversation_id` 兜底查云端；`cmdDelete` 批量分支改 `all.filter` 收全匹配（原来 `all.find` 只取第一条命中）、单目标分支补 conversation_id 匹配，并移植 Python 的「N9 兄弟记录扩展」（同 conversation_id 的其余 token 记录并入候选**统一过闸**）；`cmdCollect` 给以真实会话 ID 为键名的记录打 `collect_only` 标记（符号实测首现 `doubao_session_tool.mjs:624`），仅从状态机统计 / buildReport / `--all-verified` 候选中排除，**断点续采豁免**（collect 自身的 `syncedTo` 跳过与逐条水位线仍消费该记录，豁免语义在代码注释写明）；`buildReport` 的 manifestIds 并入各记录 conversation_id。Python 侧 `cmd_verify` / `build_report` 同构修复（`delete_guard_reason` 的 cid 白名单判据补进 build_report deletable）。
- 为什么：mock 模式两个 ID 空间重合所以旧自测全绿；真实 cdp 模式下分享链接 stem 是 token、云端清单键是真实会话 ID —— verify 全挂、删除漏删同会话第二条 token 记录（滞留 verified 被反复当候选）、报告「剩余未爬」误列。
- 回归：token≠id 全链用例（假 cdp 驱动：listSessions 返回真实 ID、分享链接 stem=tok123，collect→crawl→export→verify→delete）+ N9 双 token 一并终结 + collect_only 断点续采不回退三组断言，修复前红、修复后绿（实施记录实测）；本轮 `node doubao_session_tool.mjs selftest` 357 OK / 0 FAIL（本轮实测）。

**② 显式三态账本（pending→in_flight→done/failed）+ 旧账本迁移 + fail-closed 记账**
- 改了什么：`batch_state.json` 从「水位线一次性跳过」改为显式三态；认领只改状态不动水位线，in_flight 超时（TTL `BATCH_CLAIM_TTL_MS`，`:3692`）或同主机死进程回收重排队；旧 `{completed,attempts,failUpd}` 文件经 `migrateBatchState`（`:3689`）迁移（failUpd/attempts 透传、幂等不覆盖、未知键透传）；`updateBatchState`（`:3821`）带 `_version` 乐观并发（冲突重读重放）；`saveBatchState` 单一写入边界 + 延迟删除（`_del` 与本期新增取差集）；批量记账 fail-closed —— deleted/unshareable/达上限显式跳过才记 confirmed，其余一律 failed 永不进 completed；`--skip-failed` 重放开关（`:3842`）。Python 侧 `doubao_gui/db/__init__.py` 同契约：`batch_entry_state` :558、`batch_claim_expired` :592、`migrate_batch_state` :603、`ledger_del`/`ledger_set` :644/:654、`update_batch_state` :705（`_version` :13）；`pipeline.py` `replay_failed` :438。旧账本迁移回填断言双端同构（x1→confirmed 保留原 at/note、未终结→failed）。
- 为什么：B-28 类「failUpd 被抹除」与「采集失败会话被水位线永久跳过」的病根是「失败被当已处理」。
- 回归：selftest 三态组（认领后 pending 排除 / 租约失效回收 / 延迟删除差集 / 版本冲突重读重放 / 重放开关）+ 首轮 selftest 曾抓出真 bug（记账时未统一释放本批认领，失败会话被 in_flight 卡死）→ 修复后全绿（实施记录实测）；本轮双端 selftest PASS。

**③ 账号级文件锁与租约（双端同格式，「勿两头同时跑同一账号」变机制）**
- 改了什么：锁文件 `<工作区>/.account-lock.json`（`ACCOUNT_LOCK_FILE` :383），字段 `{version,host,pid,startedAt,startedAtMs,ttlSec,command}`、TTL 900s；`acquireAccountLease` :427 用 O_EXCL（`openSync "wx"`）创建，`pidAlive`（`process.kill(pid,0)`，EPERM 保守视为健在）+ `lockTakeoverable` 判定接管；`releaseAccountLease` :489 带 host+pid 归属校验；EEXIST 时对不可读/可接管锁清掉重试一次（半截锁不再永久楔死）；进程内重入计数使 cmdBatch→cmdCollect/cmdDelete 嵌套不自杀（cmdCollect 拆出 cmdCollectImpl，driver=null 的模拟删除不持锁）。Python `core.acquire_account_lease` / `release_account_lease`（re-export 实测 :38）同格式；Windows 侧 O_EXCL + 进程存活检测（含 WaitForSingleObject 终止态，修孤儿锁接管被句柄滞留误阻）。
- 回归：Node selftest 11 条租约断言（用 Python 文档化字段集构造锁文件证明 Node 能读 Python 锁、拒绝不误摘、过期/死 pid/半截锁接管、重入放行、归属校验、被占用时 fail-closed 返 1）+ Python 步骤 19 租约组（实施记录实测；本轮双端 selftest PASS）。

**④ 会话持久化 export_session / import_session（双端同契约）**
- 改了什么：账号工作区根 `session_state.json`（`SESSION_STATE_FILE` :2533），十字段 cookie 白名单与 Python 逐字一致；`cdpExportSession` :2537 走 Storage.getCookies（浏览器级，含 HttpOnly）+ 页面 evaluate 读 localStorage/sessionStorage（带 origin），`atomicWriteJson` 落盘；`cdpImportSession` :2552 走 Network.setCookies 回放（白名单字段映射、无 domain 补导出 url 定域、脏条目跳过）+ `Page.addScriptToEvaluateOnNewDocument` origin 守卫注入；驱动 ensure() 建连后自动注入一次（失败仅 warn 不阻断）、close() 退出前尽力导出一次。Python `cdp.export_session` :1585 / `import_session` :1203 / `write_session_state` :86 / `read_session_state` :104（DPE1 加密容器 / 明文兼容 / 无口令报错）。
- 借鉴落地：B1·steel-browser（可序列化会话状态 + 稳定 profile 目录），并补足其「pastSessions 仅内存、compose 不挂 user-data-dir 卷」的诚实边界。
- 回归：假 CDP 往返断言（导出字段与 Python 契约逐字一致 / 从落盘文件 import / 注入脚本带 origin 守卫 / 无 storage 不下发脚本）（实施记录实测）；本轮双端 selftest PASS。

**⑤ Python 端增量水位线移植（含 B-02 钳制）**
- 改了什么：core `load_sync_state` / `save_sync_state`（re-export 实测 :36/:37；只增不减、随业务数据一起清空、原子写）；`cdp.recent_conv_enum_src` :990 接 watermark 整页早停（stoppedEarly）与游标防环；`list_sessions_api` 分列表 meta 防归档抬水位线；`cmd_collect` 全量对齐 Node（`syncedTo` :148 会话级跳过、`collect_only` :242、--only 命中日志、B-02 钳制「水位线不得越过尚未采到链接的会话」、水位线推进）；sync_state 随清空删除。README 原载「Python 端当前不写此文件」的已知缺口补齐。
- 回归：移植 Node selftest A1/A2/A3 组断言 + 步骤 23 水位线静态镜像断言（本轮 Python selftest PASS）。

### 1.2 功能增强（修复类）

- **水位线只按主列表计算，排除归档会话（Node，采纳方案 b）**：`listSessionsApi` 分列表各自计算最大 update_time 并以 `.meta` 附着返回，`cmdCollect` 只消费主列表值（无 meta 回退旧逻辑）。此前归档会话 update_time 会把水位线抬到主列表最大值之上，下一轮主列表第 1 页即整页早停、第 2 页以后永远翻不到。selftest：syncedTo===1000 且该水位线下翻满 2 页翻到第 2 页 update_time=5000 的新会话（修复前 syncedTo===99999 且第 2 页永不到达，红→绿，实施记录实测）。
- **cmdInit / cmd_init 真实痕迹守卫（样例注入只进全新工作区，双端同构）**：cloud 文件存在（含空 sessions / 读不出）或 manifest 非空或 raw/export/download 任一非空 → 只补空清单/空 manifest，绝不注入样例；仅全新 root 注入并打醒目 WARN（本轮 selftest 输出可见该 WARN 文案）。Python `pipeline._ws_has_real_traces` :41。selftest：`cloud={"sessions":[]}` 且无 links/manifest → init 后不注入（红→绿，实施记录实测）；全新注入行为不回退。
- **「损坏 ≠ 不存在」：状态文件读取三修**：① Node `loadBatchState` 区分 ENOENT（静默空账本）与解析失败（rename 留档 `.corrupt-<ts>` + log.error，非法结构同样留档）——已登记的「连续 3 轮跳过」决定不再丢失；② Python `db/__init__.py` `load_json` :235 统一策略：FileNotFound 静默默认、JSON/编码损坏先 `_archive_corrupt_json` 改名留档（撞名递增；留档失败 raise RuntimeError 阻止空状态覆盖，实读 :229-233）、PermissionError 短退避重试；③ Python `load_registry` 补齐循环最前加 `ACCOUNT_ID_RE` 校验（:39，非法 ID 抛错、不生成默认注册表、原文件不覆写）。
- **delete_guard_reason 第三道闸（删除前导出文件复检，Python）**：return None 前遍历 rec.files 逐个 getsize，失败或 ≤0 返回「删除前复检失败：导出文件缺失或为空」（实测文案 :682）；「本地归档保留」日志仅 export_dir 确实存在时打印。selftest：删空 verified 记录的 html/md → cmd_delete 拒绝且状态仍 verified、云端保留；恢复文件 → 放行（实施记录实测）。
- **produce_share_link 返回 None 不击穿整轮（Python）**：改 `or {"ok": False, "reason": "驱动未返回结果（produce_share_link 返回了空值）"}`（实测文案 :199）并包 try/except，单会话失败不中断整轮，其余会话照常采集、manifest/links.txt 落盘。
- **cloud_sessions.json 的 sessions 为 null 崩溃防御（Python）**：`core.load_cloud` :528 统一归一化（非 dict → `{sessions:[]}`、sessions 非 list → []），`cmd_batch` / `cmd_scan` 不再 TypeError / AttributeError；cmd_scan 失败提示补工作区路径与「sessions 不是数组」。
- **cmd_init force 重建清理清单补 batch_state.json + probe 三件套（Python）**（probe.png 实测 :38）：旧账本 completed 残留不再导致重建后 batch 把会话当已终结直接跳过。
- **live 删除闸门（Python cmd_batch）**：`live && !dry_run && !yes` → log.error + return 1（实测文案「网页端真实删除」:445），非交互 fail-closed，不引入 input()（GUI 工作线程安全）。
- **remove_account --purge 容器双重校验（Python）**：待删路径 ≠ 注册表根 / 文件系统根且必须是 `<root>` 严格子路径，校验先于注册表变更；`../../evil` 逃逸被拒（实施记录实测 victim 目录幸存；与 Node `removeAccount` 判据一致，①②互为纵深：ID 校验堵注入源头、容器校验兜住已入库越界值）。

### 1.3 重构与质量

- **Python 分包重构**：doubao_gui/ 拆出 `setting.py`（Settings 类级覆写；`TOOL_VERSION` :34 = "0.1.0"）、`buffer/`（LinksBuffer 队列 + flush，清单追加不再逐条直写）、`db/`（状态文件存取抽象 + 锁 + 账本）、`dedup/`、`network/`（safe_href 统一出口）、`utils/`；core.py 瘦身为解析/渲染/调度编排并 re-export 统一入口（`safe_href` :12、`acquire/release_account_lease` :38、`load/save_sync_state` :36-37 等均为 re-export）；cdp/pipeline/publish_wp/mock 改走分包；重复定义清除（publish_wp 重复 html_escape 删除）。零第三方依赖不变（唯一依赖 websocket-client）。静态分包图断言进 Python selftest（叶子不依赖编排 + 禁止重复定义 + AST 级写收敛）。
- **跨进程状态锁**：Python `db.with_state_lock` :7（进程内 RLock 重入判重 + msvcrt 跨进程侧车锁 + 多路径排序防 ABBA），`state_write` 收敛全部 save_*；cmd_collect 落盘段与 cmd_batch 记账段整段持锁；8×25 并发读改写无丢失断言（实施记录实测）。
- **Node sync_state 原子写 + ensureChrome 收尸**：`saveSyncState` 改 `atomicWriteJson`（:145；tmp+rename，rename 失败路径自清理 .tmp-* 不再留半截文件）；ensureChrome 端口就绪后的 connect/getTargets/attach/enable 整段 try/catch 收尸（先 `client.close()` 再 `closeChrome(spawnedPid)` 后 rethrow，防泄漏带登录态 Chrome 并占住 user-data-dir）、删不可达 createTarget 死代码、`CdpClient.connect` 的 /json/version 探测加 AbortSignal.timeout(1500)；「端口假活」场景（/json/version 可回、WebSocket 立即失败）connect <5s 快速抛错不挂死（实施记录实测）。
- **消息数比对红线文档化（选项②先行）**：README「删除红线」补「真实 cdp 模式下 recent_conv 按
  `message_count_per_conv:0` 枚举、云端计数恒为 null，因此真实模式此红线**从不触发**，删除前需人工核对
  消息数」（修订轮复核：README「删除红线」节实际表述即此；撰写时点笔记里的「仅 mock 模式生效」为语义
  转述、非 README 原文，如实更正）；selftest 加显式断言把隐式行为钉住；选项①（真机核对
  message_count_per_conv）排期 —— 见第 11 节遗留。

---

## 2. CLI 入口与命令行

### 2.1 功能增强

- **reset/init 待删路径容器校验（--profile-dir 外部目录 carve-out）**：新增 `resetPathGuardReason` :1385 + `outsideBusinessPaths` :1400（复用 removeAccount 判据）接入 cmdReset（确认前拒绝返 2）、clearBusinessData belt（apiReset 同受保护）与 main 的 init --force；`defaultRegistry` 对 `--profile-dir` 落在 root 外的显式外部目录登记 `profileDirExternal:true`（:1295），reset --deep 对带标记的外部 profileDir 照删（文档化行为不回退）；对无标记却在 root 外的 profileDir（手改/旧版/外部工具写入）按同款判据拒绝并提示手工修正。selftest：越界拒绝 + 外部目录内容完整保留 + 带标记照删 + 正常注册表不回退 + 与 account remove --purge 一致拒绝语义（实施记录实测）。
- **run --auto --collector cdp --auto-delete 删除确认闸门**：cmdRun 新增 yes 参数与 `live && !dryRun && !yes` 闸门（confirm("DELETE")，实测 `doubao_session_tool.mjs:4020`，注释标 cli-F2 :4015；非交互 fail-closed 返 1）；main 透传 values.yes；serve cdp-full 因 HTTP 层已强校验显式带 yes；与 cmdBatch 同款闸门（:3865）互为镜像。selftest 打桩 deleteSession 断言三态（无 yes：0 次删除/返 1/输出取消提示；yes=true 与 dryRun=true 行为不变）（实施记录实测）。
- **--headless/--timeout 下发 run/batch/collect 驱动**：`--timeout` 语义定为 **CDP 单次调用超时上限**，`resolveCdpConfig` 新增 `sendTimeoutMs` :2348（钳 30..1800，未传维持 60s 默认），CdpClient 实例级超时；headless/timeoutSec 经 cdpOpts → `cdpOptsForAccount` :1428 下发 run/batch/collect 驱动（仅显式给出时带键）并暴露 driver.config；`run --auto --collector cdp --headless` 不再弹可见 Chrome 窗口。selftest 断言注入值与默认不变（实施记录实测）。
- **usage 与 parseArgs 双向对齐**：usage 抽 `usageText()` :6256、parseArgs options 抽 `CLI_OPTIONS` :6257 单一事实源（正则双向差集断言为空）；补 `--doubao-url` / `--whitelist`（可重复）/ `--post-title` 三个已实现未文档化选项；`--data` 显式读取并与 `--deep` 同给时报「二选一」冲突（usage 文案实测 `:11442`「--data 与 --deep 二选一，同时给出报错」；冲突检查放 reset 命令分支而非 parseArgs 层）。
- **CLI 边角批**：help/undefined/未知命令提前到 loadRegistry 之前（纯查询命令不再对损坏 accounts.json 产生 rename 留档的破坏性副作用；写型命令留档行为不回退）；`parseNumOpt` :6282（undefined 静默默认 / 非法值 warn 回退 / 越界钳制）接入 --retries / --batch-size / --max-concurrent / --timeout（对照 serveParsePort 的 warn 回退范式）；account remove/rename 缺 id 输出用法行返 2。
- **口令来源安全提示（安全轮）**：usage 在口令来源说明处补「--auth-password 会把口令暴露在进程命令行，多用户主机改用 --auth-password-file 或 DOUBAO_CONSOLE_PASSWORD」（实施记录实测）。

---

## 3. Serve 控制台与访问控制

### 3.1 功能增强

- **租户模式强制控制台鉴权（契约变更）**：loadUsersStore 探测提前到闸门决策之前（原用户库加载晚于闸门决策，「回环+无口令」的本机零配置路径在已有 users.json 的部署上鉴权被静默关闭——实测无 Cookie 可读全部账号/审计、错误口令登录 200 且口令根本不校验）；新增纯函数 `serveTenantAuthError`（`doubao_session_tool.mjs:6550`：有用户库强制 password 模式，否则拒绝启动返 2），cmdServe 接线 :11120；`/api/auth/login` 免鉴权分支加 TENANT_MODE 双保险。**升级提示**：已有 users.json 的回环部署升级后须带 `--auth-password` 重启一次（或明确删除 users.json 放弃租户模式）。selftest 断言有用户库+无口令计划拒绝、password 计划放行（:5370-5373，本轮实测在位）。
- **/api/logs taskId 归属校验**：入口校验——任务不存在（含已被 TASKS_MAX 淘汰）→ **404**，存在但不属于本人 → **403**（admin 不豁免淘汰口径）；实时推送 sink 复用同一 match。selftest：本人 200 回放 500 帧 / 他人 403 且响应体不含任何 data: 帧 / 伪造 taskId 404（实施记录实测）。
- **用户/账号管理路由黑名单改白名单**：/api/users、/api/users/reset、/api/users/status、/api/users/bind、/api/accounts/update、/api/accounts/remove 统一过 `serveRequireAdmin`（:8978；白名单 fail-closed，与 /api/admin/* 同范式）——新增角色（auditor/readOnly）不再被 `role === "user"` 反向拦截静默放行。selftest：auditor 六端点全 403（曾复现 auditor 可重置 admin 口令并拿到临时密码/禁用任意用户/改名移除账号）+ admin 六端点实跑全 200（:5386-5400，本轮实测断言在位）。
- **登录耗时对齐（禁用/锁定用户也跑 dummy scrypt）**：早退分支条件改 `!user || userLoginBlocked`（重复调用幂等安全）。实测修复前禁用用户 ~2ms vs 其它路径 ~70ms（约 40 倍，响应时间宣告「用户名存在且已被禁用」）；断言口径后修正为「丢弃首个预热样本 + 不存在/已禁用/正常三类**中位数比值 <3**」（对 scryptSync 的 GC/磁盘单点离群稳健），连续两轮 selftest 通过（实施记录实测；本轮 selftest PASS 含该组）。
- **统一安全响应头 + CSP**：serveRoute 入口统一 `X-Content-Type-Options: nosniff` / `X-Frame-Options: DENY` / `Referrer-Policy: no-referrer`（实测 :6297）+ 控制台 CSP 含 `frame-ancestors 'none'`（实测 :6299）—— 控制台不再可被第三方站点 iframe 嵌套（点击劫持），JSON 接口补 nosniff 兜底；SSE 同样带头。
- **serve 账号注册表写路径改 read-modify-write（防双写覆盖）**：新增 `registryWrite` :6629 —— 写盘前 `loadRegistry(root)` 重读磁盘最新、账号集与内存不一致即视为冲突（**不用 mtime**，两 serve 交替写 mtime 恒不同会互相锁死）以磁盘为准合并并 log.warn、原地替换 serveState.registry；接入 /api/accounts POST/update/remove 与 /api/users 建号四处写路径。两个 serve 或 serve 与 CLI account add 交替写不再「后写者整段抹掉先写者账号且双方 ok:true」。
- **高危重置审计补 scope 与失败留痕**：/api/reset 审计挪入 try/catch/finally（apiReset 的 400/404/409/500 全是 throw，此前失败重置完全不落审计）；scope 取解析后 `body.scope` 专门字段（此前前端传 scope:"deep"/"data" 而 body.deep 恒 undefined，deep 与 data 在审计里长得一模一样）；target 记解析后实际账号；verify-ticket 403 预检拒绝同样落审计。selftest：deep 失败与 data 成功两条记录可区分（实施记录实测）。
- **打包接口健壮化（zip 自嵌套 / 事件循环 / 并发双闸）**：① collectWorkspaceEntries 的 putDir 跳过 *.zip——反复点「打包我的数据」体积逐次翻倍（实测连打三次 497B→1040B→1886B）不再发生；② zip 构建拆 zipEncodeEntry/zipFinish 单一格式真相并新增 `buildZipAsync` :1603（zlib 异步线程池 + 每 4 条 setImmediate 让出事件循环；200×64KB 期间 30ms 探针抖动 <800ms，实施记录实测）——全量读盘+deflate 不再阻塞事件循环；③ 新增 `admitPackage` Limiter :5976（并发+队列双上限、hasCapacity=length<concurrency+queued、同账号互斥 409、bypass 谓词抛错时 fail-closed 拒绝+告警而非放行）接入 /api/package 与 /api/workspace/package；容量满返回 429 且错误信息带上限数值，前端 post() 按 data.error 原文提示。
- **任务日志回放读每任务独立环**：`taskLogRings` :5528（每任务独立保留 500 行）从「只写不读」改为 handleServeLogs 回放优先读任务独立环（空环回退全局环）——任务一多单任务历史不再被全局 1000 条挤掉；SSE 断线补发修「resumed 帧」口径：连接**首次建立**无 resumed 帧、带最新 Last-Event-ID 重连 lost=0/replayed=0（实施记录实测）。
- **serve 段小修批（P2，逐条定位核实后落地）**：limit 解析钳 1..1000、非正数回退 50（listTasks「limit<=0 即全量」不再被滥用）；count 改过滤后长度；serveDownload 每段 decodeURIComponent 独立 try/catch → 400「下载路径含非法百分号转义」（坏 `/download/default/%` 不再走兜底变 500+回显原始错误）；前端 post() 401 只有 /api/auth/* 与 /api/status 弹登录遮罩（其它端点按 data.error 原文提示不断会话）；resetting 判断复用 `serveSubmitBlocked` :10312（/api/accounts、/api/users、/api/scan 三端点 409 一致）；renderPackage 查证已是 pkg.file||pkg.name（无需改，核实结论如实记录）；selftest 租户断言块补自己的 step 号（步骤 11.5，实测 :5088）并把未预期异常 push 进 fails——异常路径保证落 SELFTEST FAIL 汇总与 exit 2；文件头注释改「访问控制（五层 L0–L4）」并补 L4 条目（实测「L0–L4」:6455），更正「L3 本轮恒放行」的注释与实际收窄逻辑矛盾。
- **serve 边界加固三件套（改造既有 catch，不另包一层）**：① createServer 兜底 catch 的错误类→状态码映射抽成纯函数 `serveErrorStatus` :6025（Timeout/Abort→408、ECONNREFUSED/ECONNRESET/EPIPE→502、ENOSPC→507、statusCode 优先、未知 500；修复 name 恒为 "Error" 遮蔽 code/errno 的 bug），500 不再回显 e.message，`server.on('clientError')` 兜底 + req/res error 监听（客户端握手中途重置不杀进程）；② 新增 `redactSensitiveBodyFields`（:122）/ `redactSensitiveText` 接入 emitLog 与 auditRecord 出口（authenticate/authorization/cookies/headers/password/token 及 publish 凭据字段 wpAppPassword/minioSk/minioAk 命中替换 [redacted]，对象浅拷贝、非对象原样返回）；③ 入参归一化最小等价物：`serveTruthyBool` :10323 严格布尔口径收敛（purge/live/dry_run 三处口径统一）、limit clamp、mode 枚举、confirm 服务端强校验；越权值断言（purge:"yes" 归一 false 不删目录 / purge:true 缺 confirm 400 / /api/delete account=all 404 / 缺 confirm 400）。【完整 apply_cfg 统一表未建——见第 11 节遗留】
- **安全加固轮（渗透修复，serve 侧）**：会话配额按用户淘汰 `authPruneUserSessions` :8728（每用户 8 条，超限淘汰**该用户自己**最早会话，不再全局最旧淘汰）；成功登录限速 `authLoginSuccessAllowed` :6192（同 IP 每分钟 20 次成功登录即 429，租户与遗留两条登录路径均接入）；登录失败锁定指数退避（每轮翻倍封顶 32×，IP 维度计数、用户名维度 lockEpoch，成功登录清零；触发锁定落 `login.ip_lock` 审计 :6221）；路径脱敏 `sanitizeFsMessage` :779（工作区根+realpath→`<workspace>`、homedir→`~`、8.3 短名残留→`<path>`，接入 crawl 的 onEvent/失败日志、export 失败 last_error、Chrome 路径回显）；采集出站域白名单 `crawlPolicy` :757 / `setCrawlPolicy` :759（cmdServe 启动即 strict=true，白名单默认 doubao.com/www.doubao.com，新 CLI 选项 --crawl-allow-host 可扩展，实测「白名单默认 doubao.com」:11068；strict 拒绝 file:// 与本地/相对路径且**返回固定文案无路径回显**；CLI 默认保持 http(s)/file:// 支持——离线演示不回退，selftest 断言双模式行为）；publish dry-run 远程图 HEAD 探测改走 fetchPublicUrl（获得与真实发布路径相同的 DNS 落点复核与逐跳重定向复核——「公网域名解析到私网」攻击形态用 localtest.me（A 记录→127.0.0.1）实测被拦，断言 :6161 在位并常驻 selftest，DNS 不可用时 fail-closed 同样拒绝）。
- **scrypt 口令哈希加 pepper（v2 格式，先加版本位再迁移）**：存储格式从 `salt:hash` 升级为 `v2:salt:hash`（`AUTH_PEPPER` :4948 编译期静态 pepper 拼入 scrypt 输入，cost 与 v1 一致并在注释说明威胁模型）；`authIsLegacyHash` :5416 识别 v1 并兼容验证，租户与控制台登录成功后一次性升级重写为 v2；selftest 断言 v2 对 peppered 输入验证通过、未拼 pepper 的同盐同口令哈希验证失败（老算法离线候选无效）、`.console_auth.json` 只存 v2:salt:hash 且不含 pepper 本身。

### 3.2 重构与质量

- **CONSOLE_HTML 拆独立模板文件（借鉴 B7·steel-browser）**：新建 `templates/console.html`（编辑源）+ `scripts/build_console_inline.mjs`（fail-closed 构建器：ASCII 单引号逐行拦截 / 前端 JS 独立 node --check / el 引用可解析 / 八分区与静态隐藏契约 / 往返一致性校验，实测含 CHECK_OK）；主文件 CONSOLE_HTML 改为构建产物（`renderConsoleHtml` :5037 统一注入 `__VNC_FLAG__` / `__TOOL_VERSION__` / `__BUILD_STAMP__` :5039；数组收尾界标 `//__CONSOLE_HTML_END__` :6850）；前端 `var IDS` 由构建器按模板全部 `id="..."` 自动生成（141 键）——「HTML id 与 JS 键两处手写不一致」的结构性成因消除（sec-users/sec-admin 坑不再依赖 fe_idcheck 兜底）；单引号/行首 `].join(` 禁则随模板化失去存在土壤；单文件交付形态保持（构建产物仍内联在 mjs，模板仅编辑期需要）。顺带修复视觉重构遗留的 CSS 无 `<style>` 包裹致整页样式失效的真实缺陷（selftest 加 `<style>` 守卫）。本轮实测：check_fe FRONTEND_SYNTAX_OK 62998/1767、fe_idcheck 141/130/141、fe_tabcheck 20 项全 OK。
- **控制台前端视觉重构**：八个页面（作业台 01–05 + 管理区 06–08）整体重排——左侧粘性侧边栏导航 + 顶部粘性状态条 + 流程胶囊步进条 + 卡片式页面；配色米黄纸感+青绿+赭红 → 冷灰白底+钴蓝主色（玫瑰红/琥珀/翠绿语义色），标题去衬线改无衬线重字重+等宽 eyebrow；八页标题/副标题/页脚/流程条/页签文案全部换新；10 个手写几何内联 SVG（1.8 描边圆角风格）替换全部旧图标，零 CDN/零外部资源。前端 JS 逻辑逐字节未动（仅显示文案），`nav.tabs a[data-page]` 等选择器契约、data-go/data-next、静态 display:none 闸门、恰好两条 flowwrap 等硬约束全部保留（实施记录实测四项门禁通过；后随模板化收口，本轮 fe 三检全绿为最终态）。

---

## 4. 发布链路（wordpress_publish.mjs + publish_wp.py + cmdPublish）

### 4.1 新增功能

- **图片落点按文档可见性路由（借鉴 B2·elog / B2·PicList）**：`resolveImageTarget`（wordpress_publish.mjs:971）—— `imageTarget: auto|wp-media|minio` 配置（frontmatter/配置/环境变量 `DOUBAO_IMAGE_TARGET`），status=private 默认走 WP 媒体库（`wpUploadMedia` :980，零依赖 FormData/Blob）而非匿名桶直链；MinIO 私有桶走短时效预签名 URL（`s3PresignedUrl` :583；确定性/防篡改断言在位——固定参数两次签名逐字一致、改过期时间/key/密钥任一项签名随之改变，本轮实测）；compose/.env 透传 `DOUBAO_MINIO_PRIVATE_BUCKET` / `DOUBAO_MINIO_PRESIGN_EXPIRES_SEC`（Python 侧 `resolve_image_target`/`wp_upload_media`/`s3_presigned_url` 同构，实测 publish_wp.py:385 起）。
- **失败图片 needRetry 语义（借鉴 B5·elog）**：`imagesNeedRetry`（:1004）—— 私密文档图片转存失败带 needRetry 标记 → 待重试不发布；公开文章至少显式告警并列出保留原 URL 的图片清单（复用 manifest images.error 不新建结构）。Python 侧 `cmd_publish` needRetry 闸门（私密文档不发布进 failed、manifest 标记，实测 publish_wp.py doc_status :385 / needRetry :401）。**Node cmdPublish 侧对 needRetry/docStatus 的消费接线未闭合**——引擎契约与单测就绪，但 cmdPublish 调用点未透传 docStatus、未消费 imagesNeedRetry（本轮实测 mjs 全文 MISS needRetry/docStatus；见第 11 节遗留）。
- **publish.json 凭据加密落盘（借鉴 B6·PicList，修正其两处弱点）**：`DPE1` 字节格式（:92，AES-256-GCM + PBKDF2-SHA512 21 万次迭代、每次写入随机盐+IV、头部迭代次数互认供双端互通）；`encryptPublishConfig` :106 / `decryptPublishConfig` :125；主口令通道 `DOUBAO_PUBLISH_MASTER_KEY` 环境变量优先（不做交互输入，双端行为一致）；**解密失败 → 按「发布配置缺失」fail0 并提示主口令错误，绝不回退读明文**（不抄 PicList 解密失败软退化 '{}'）；设主口令后自动迁移（往返校验一致才删明文），迁移提示每进程只打一次；迁移期兼容读取旧明文并提示。Python 侧 `pure_crypto.py` 纯 Python AES-256-GCM（零第三方依赖约束下的唯一途径）——FIPS C.1/C.2/C.3 三向量 + Node↔Python 双向互加解密实测互通（含中文/空格值；错口令双端都拒，实施记录实测）。本轮实测：同明文同口令两次密文不同（随机盐/IV）、错口令解密抛错（GCM tag）、迁移后磁盘 grep 不到明文密钥、未设主口令但有 .enc → 返回 null 并提示。
- **远程图临时目录卫生（借鉴 B1·PicList）**：`createImageTempStore` :839 —— 每 URL mkdtemp 独立目录 + 文件名字符白名单替换（`[\\/:*?"<>|]`→_）+ 引用计数保活 + dispose 兜底；任务结束零残留（本轮实测断言过）。

### 4.2 功能增强（修复类）

- **SSRF 加固（双端，渗透修复收口）**：`isPrivateHost` :358 重写（严格点分 v4 + CGNAT 100.64/10 + 完整 IPv6：`::`/`::1`/fc00::/7/fe80::/10/IPv4-mapped·compatible 内嵌 v4 含点分尾折叠——过程中发现并修正内嵌 v4 的 hex 解码错误）；`assertPublicHttpUrl` :356（DNS 落点逐 IP fail-closed，可注入 resolver；解析失败/解析为空均拒绝）；`fetchPublicUrl` :466 + `fetchT` :254 改 `redirect:"manual"` 自行逐跳重跑 isPrivateHost（公网 URL 302 → 127.0.0.1 **第二跳前拒绝**，本轮实测）；`pinnedRequest` :378 / `resolvePublicHost` :381 —— DNS rebinding 收口：每跳「解析→校验→用**校验通过的同一 IP** 建连」（自定义 lookup，Host/SNI/证书校验仍按原域名），undici 的独立二次解析被绕开、TTL=0 翻转无时间窗（本轮实测：resolver 恰 1 次 / 回环 server 零命中 / 不可达 IP fail-closed）。Python 侧 `is_private_host` :246（ipaddress 全段判定，越界点分保守拒绝）+ `assert_public_host` getaddrinfo 逐 IP 复核 + `_NoRedirect` :526 自行逐跳。**如实口径**：IPv4 非标准字面量（2130706433/0x7f.0.0.1/127.1/0177.0.0.1）在 `new URL()` 归一化后被出站校验拒绝——修复不宣称字面量层带来新的安全增益（本轮实测输出如实区分「字面量层不识别」与「归一化后拒绝」）。
- **存储型 XSS / 图片魔数防线**：`looksLikeExecutableMarkup` :730（头 512 字节标记黑名单：`<!DOCTYPE html`/`<html`/`<body`/`<script`/`<iframe`/`<object`/`<embed`，跳 BOM/空白不分大小写）+ `imageMagicType` :739 正向白名单（PNG/JPEG/GIF/WebP/AVIF/BMP，白名单不命中即拒），contentType/扩展名以魔数为准（真 JPEG 声称 octet-stream → 按 jpg 命名）；SVG 本地/远程统一「一律拒传」（Python `_sniff_reject` :514 同构，`_ext_from_url` :507 补 svg 分支使原死代码判定可达）。本轮实测：HTML payload 谎称 image/png 拒收、`<script>`/`<html>`/`<body>`/`<iframe>`/BOM+DOCTYPE 各形态拒收、MZ 假 PNG 拒收、五种真魔数无扩展名无 CT 放行且按魔数命名。
- **流式大小上限**：远程响应体改 ReadableStream 分块读取（`readBodyWithCap` :788），累计超 imageMaxBytes 立即中止返回「图片超过大小上限」；响应体读取阶段单独计时（不再与传输共用同一预算）；本轮实测：真实 64MB 回环响应体、imageMaxBytes=1024 → 超限报错且不产出 bytes、进程峰值 RSS 增长 <32MB（≪64MB 线性预期）。
- **MinIO SigV4 双重编码修复**：签名与请求路径共用同一份严格编码（`minioObjectUrl` :531 导出 `canonicalUri` :538 供单测断言、`pathAlreadyEncoded` :530）；prefix 含中文/空格/`!'()*` 时 `new URL(url).pathname === canonicalUri` 且路径以 `/${bucket}/` 开头（本轮实测 4 组断言过）。此前 prefix=dev/202610/博客 时 MinIO 返回 SignatureDoesNotMatch(403)、所有图片转存失败并降级「保留原 URL 发布」。
- **wpApiRequest 强校验**：POST/PUT 路径 200 非 JSON 对象（反代维护页/WAF 拦截页/登录跳转页）抛错走 failed 分支——此前 `res.json().catch(()=>({}))` 吞成空对象，把 `publish:{post_id:undefined}` 写进 manifest 并打印「发布成功 → undefined」，下次发布重复建文章；GET 列表端点合法返回数组不受影响；统一 UA `PUBLISH_UA` :269（doubao-session-tool-publish/1.0，与 Python 同值——对 UA 拦截的 WAF/CDN 规则下双端行为不再不一致）。
- **loadPublishConfig 友好回退**：坏 JSON/BOM/尾逗号/写一半/读失败（含 EACCES/ENOSPC）→ 打印文件路径与原因返回 null，走「发布配置缺失 + 模板」指引，不再把裸 SyntaxError 连堆栈抛给顶层（serve 路径任务只剩堆栈）；本轮实测三形态（notjson/trail/bom）断言过。
- **frontmatter 逗号标量不拆数组（显式行为变化）**：只有显式 `[a, b]` 形式或键名属 categories/tags 才拆数组，其余键保留字符串——此前除 excerpt 外任何含逗号的值被一刀切拆列表，title/slug 被污染成数组后 `doubao_session_tool.mjs` 抛 `.trim is not a function`（整篇发布失败）、status 数组使 includes 恒 false 静默丢状态、slug 数组直发 REST。**已有文档里 `title: a, b` 这类原本被切列表的写法，修复后发布标题将变为整串字符串** —— CHANGELOG `[Unreleased]` 行为变化条目在位（2026-11-08 修订轮复核：该节现按 Keep-a-Changelog 惯例位于文件最前、`## [0.1.0]` 之前；引用请以节名定位，勿按行号）；本轮实测 title/slug/status/excerpt 各形态断言过。Python 同步（split_md_title_and_body 对齐 `^#\s+` 等）。
- **renderWpBlocks 列表缩进/跳级崩溃修复**：`renderList` :1225 改「本组最小 level 为门槛」的分组递归 + 无前项可挂的深层条目提升为本层节点不丢项——levels [0,2]/[1,1]/[0,1,2]/乱序 [0,2,1] 全部不崩且嵌套正确（本轮实测 4 组断言过）；此前首项带缩进或跳级时递归层取 `nodes[length-1]` 为 undefined 抛 TypeError，整篇在转换阶段中断。
- **本地图片允许根去掉 cwd（堵 cwd 绕过，双端）**：roots 只取显式 baseDirs + 新增 `allowExtraImageRoots` :262 白名单（需要时显式配置，而非隐式信任 cwd）；`scripts/test_traversal_guard.mjs` 增「cwd=秘密文件所在目录」用例（修复前 `../secret.txt` 不再报越界、文件被读出并上传 MinIO——必然放行；修复后拒绝，红→绿，本轮实测 PASS）。Python 同构（resolve_image_bytes 允许根去 os.getcwd()）。
- **cmdPublish 编排三修 + 可注入客户端（可测化）**：finalTitle 取值加 Array.isArray 兜底（frontmatter 标量被逗号污染时不再抛 TypeError，与引擎侧修复配套）；`--file` 分支也 loadManifest 并按 realpath(files.md) 反查记录挂 t.rec（key 优先 rec.id，查不到退回 basename）使 manifest 回写分支可达；manifest 的 publish.images **保持双端互通数组**（Node 与 Python 都写数组，改对象会让对方读到新格式无防御），成功项加 `uploaded:true` 字段计数；cmdPublish 增 clients 注入参数使 selftest 离线覆盖编排层：首跑 published 且 manifest 出现 publish.post_id / 二跑 skipped 且 reason 含「已发布过」（不是「同题」）/ --force 走 PUT 且 updated=true / dry-run 零建文零转存 / --file 反查 rec.id / 一成一败 uploaded===1 且 images.length===2（实施记录实测）。
- **publish_wp.py 四修**：表格 align 越界长度兜底（`align_at` :887；`| a | b |\n| --- |\n| 1 | 2 |` 与单列形态不抛且 HTML 与 Node 输出一致）；imageMaxBytes 宽松解析（"20MB" 不再 ValueError，warn 回落默认且 load_publish_config 调用包 try 走 fail0）；PUT status 兜底下沉新建分支（updating 为真时仅 frontmatter 给了 status 才写——不再把 WP 里 draft/pending/private 静默改发布态，与 Node wpUpdatePost 对齐）；frontmatter 逗号切列表只对 categories/tags 或 `[...]` 生效。
- **publish --dry-run 提前到图片转存之前（双端同批落地）**：dry-run 判定提前——本地图仍走 resolveImageBytes（保留「本地图片越界」错误上报与 traversal 回归依赖），远程图仅 HEAD 探测不全量下载落桶，打印「本将上传 `<key>`（`<n>` 字节）」；不再真实上传 MinIO（违反 usage「不发布、不上传图片」契约的缺陷修复）。Python `transfer_images_to_minio` 增 dry_run 参数同构；本轮实测 traversal PASS（含 dry-run 预览死链图片块丢弃）。
- **工程与幂等批**：minioPrefix 分段校验（每段非空、不等于 ./..、不含反斜杠与控制字符——"../other-bucket" 不再被 new URL 规范化后写进配置桶之外；"/etc/" 归一为 etc、空段报错、空值回退默认，本轮实测）；超时拆档（GET 60s / PUT 180s / 响应体读取单独 60s，publish.json 可覆盖，本轮实测；`fetchT` 修复无条件用第三参覆盖 opts.signal 导致逐跳 signal 形同虚设的真实缺陷——400ms 预算对 2s 延迟 server 提前 abort，elapsed=405ms，本轮实测）；图片 key 用完整 64 位 sha256（此前 `slice(0,16)` 截断到 64bit，攻击者可影响文档内容场景下可构造撞 key 静默错图，本轮实测「公开直链仍为 encodeURIComponent 形式」口径保留）；collectImageRefs 排除紧跟 `](` 的链接上下文（`[文档](https://e.com/manual.png)` 不再被兜底正则当图片引用白费流量与上传，本轮实测；md 图片语法与裸 URL 兜底语义保留）；`wpFindPostByTitle` per_page=100 + orderby=date&order=asc + 按 X-WP-TotalPages 翻页直到命中精确标题或页空（25 条第 23 条第 3 页命中，本轮实测；修前 per_page=20 不翻页——同题文章排第 20 条之后时漏检致重复发文）；幂等 key 复用（同内容两次 key 一致且第二次 existed=true 探测命中复用不重传、改 1 字节 key 不同不覆盖，本轮实测）。

### 4.3 重构与质量

- 发布引擎与编排分离的既有形态保持（wordpress_publish.mjs 独立引擎 + cmdPublish CLI 胶水）；「wp-sdk/deploy/adapter/config 四件套」细粒度拆分未做（与模块化拆分第二期一并遗留，见第 11 节）。

---

## 5. CDP 与浏览器运行时（cdp.py + Node cdpCollector/ensureChrome + browser.py）

### 5.1 功能增强

- **CDP 调试端口默认绑回环（借结构不借默认值）**：ensureChrome spawn 参数补 `--remote-debugging-address=127.0.0.1`（Node 实测 :2452；Python spawn 同步补齐）——host 网络下 CDP 9222 不再可被宿主机本地用户连接（CDP 无鉴权而 profile 里是已登录豆包账号）；`CdpClient.connect` 硬编码 127.0.0.1 单一附着入口；不引入 `?token=` 查询参数传令牌（会落访问日志），沿用现有 Cookie 会话体系。**归属口径（修订轮更正）**：本条缓解对应 v1.0.0 轮次的遗留风险 R-2（「CDP 9222 在 host 网络下可被宿主机本地用户连接」，历史版 docs/SECURITY-v1.0.0.md §5/§6 载有该风险与缓解，实测其 :116 一带命中）；本轮把 v1.0.0 的「部署侧缓解建议」升级为**代码内默认强制**。本套件的 docs/SECURITY-v0.1.0.md（21 条发现清单）**不含**此条目——它不是本轮渗透新发现，而是旧遗留的加固落地，故不在「20 修复 / 1 部分修复」计数口径内，检索请到历史版 SECURITY-v1.0.0.md §5 R-2。
- **cdp.py 连接生命周期三修**：① 读线程退出路径改 try/finally——先回写 `client.closed` 再唤醒并清空 pending（此前不回写 closed，ensure() 复用死连接后 send 抛原生 WebSocketConnectionClosedException）；② send() 入口 closed 检查抛约定 RuntimeError + `ws.send(...)` 包 try（异常时 pop pending 再抛——修「ws.send 抛异常路径每次泄漏一条 fut」）；③ ensure_chrome except 先关已建连 client（防未赋值）再按 spawned_pid 决定 close_chrome（修「端口本就活着时附着后任一步失败 → ws fd+守护读线程+client 在 GUI 进程生命周期内泄漏、反复重试持续累积」）。断线即炸写成共同约束（实施记录实测 stub 探针：closed/pending/send×3/附着失败 close_calls==1 且无线程泄漏）。
- **附着归属校验**：`_find_target` 正则改锚定 `^https?://([^/?#]+\.)?doubao\.com/`（`https://evil.example/?u=doubao.com` 不再误命中，实施记录实测）+ `delete_session` 前增 `_assert_doubao_page` :1521（删除类操作前校验页面主机）；对非本次拉起的浏览器打「附着到已在运行的外部浏览器」告警。
- **Driver 内核升级（借鉴 B1/B7·DrissionPage）**：CdpClient 只做四件事——回环地址建连 / 按 id 关联响应 / 按 sessionId 分派事件（`on_event(fn, session_id)` :342）/ 断线回调（清空队列 + owner._on_disconnect，失效状态显式炸）；`send(..., ignore=())` 逐点声明忽略（DrissionPage _ignore 语义，单一出口不变）；`CDPError` + `raise_cdp_error` 错误串→领域异常映射单一出口（14 类映射，RuntimeError 子类兼容）。
- **接管已运行浏览器 + auto_port（借鉴 B3·DrissionPage connect_browser / B8·PortFinder）**：`probe_debug_endpoint` :184 一次性探测（ProxyHandler({})=trust_env=False + Connection:close=keep_alive=False）；ensure_chrome 三分支——CDP 通→复用不 spawn / 端口被非 CDP 占用→明确报错 / 非 127.0.0.1 无监听→拒绝 spawn（只接管）；`auto_port` :29（9600-59600 随机取空闲端口 + tmp 目录占位 + 60s TTL + 孤儿清理）；cfg 支持 host:port；existing_only 无监听报错不拉起。
- **抓包四段式 DataPacket/NetworkListener（借鉴 B4·DrissionPage）**：请求/响应/包体/失败信息四段式 + 失败包入队（is_failed，loadingFailed 不丢包）+ `wait_silent` :490 网络静默等待（_running 计数）+ ExtraInfo 合并；DataPacket to_dict 快照即双端契约（与 Node 端抓包的字段级核对依赖 Node 侧抓包实现落地，见遗留）。
- **会话状态容器安全（安全轮）**：`_cookie_domain_injectable` :76 注入域白名单（无 domain 兜底 url 固定 DOUBAO_URL 不再采用 state.url，跨域条目丢弃并告警计数）；`write_session_state` / `read_session_state` :86/:104（DPE1 加密容器 / 明文兼容 / 无口令报错），export/import 与 ensure 自动注入、close 自动导出全部走该出入口（此前明文落盘）。
- **浏览器运行时管理（doubao_gui/browser.py）**：保留策略 `_prune_registered_versions` :190（active + 最近 N 个在册保留，僵尸条目清理，mtime 同键裁决；装第 4 版回收最旧——探针实测清单目录一一对应）；解压前 `shutil.disk_usage` 预检 :501 + `.staging-*` 启动清理；幂等复用遍历 `iter_runtime_roots` :83（双安装根同版本仅 1 份，reused=True 且兜底根零拷贝，探针实测）；`_runtime_version_key` 先剥 `+build` 元数据再分段；`_env_float` :33 宽容解析环境变量（`DOUBAO_CDP_TIMEOUT='60s'` 打 WARN 回落 60s 退出码 0，import 期不再炸）；download_runtime source_name 匹配不上显式报错（BOGUS → ok=False 且 error 含该名字）；bundled_browser_path 死代码删除（留理由注释）；GUI 侧配套启动轻量清理 `_startup_runtime_sweep`（doubao_gui.py:203，后台线程清 .staging-* 与修剪清单）。

---

## 6. Python GUI（doubao_gui.py）

### 6.1 功能增强

- **任务提交主线程快照（破坏性操作归因修复，P0）**：全部 act_* 的 fn() 闭包改 `submit_task` 之前在主线程 `snapshot_ctx()` :921 快照账号 dict/id、工作区、headless、collect_force/only、batch size/dry/confirm，以参数形式传进 fn()——此前 16 处 `self.ws()` 与 7 处直接读 Tk 变量在 TaskRunner 线程执行，任务按**提交后被改动后的值**执行（实测：300ms 提交探测任务、500ms 主线程切到 acc-2 → 任务实际作用于 acc-2；深度重置会删另一个账号的 profile、全自动+删除会删另一个账号的云端会话），且主线程不在 mainloop 时后台读 Tk 变量抛 RuntimeError 致任务失败。fn() 内禁止再调用任何 Tk `.get()` 与 self.ws()/_cdp_for()（findstr 扫描确认零残留）。
- **App 生命周期收口**：root.destroy()/WM_DELETE_WINDOW 走 shutdown——摘除 log.subscribers + 向 TaskRunner 投停止哨兵让 _loop 退出 + 销毁（此前 lambda 闭包持 self 强引用 + subscribers 持有该 lambda → 清理恒不生效，App 永不回收、每条日志灌进死实例 ui_q 且永不消费；实测实例化 2 个 App 后 subscribers 0→1→2、线程数递增）；`main()` 改 `sys.exit(main())` :1454（--selftest 失败不再假成功退 0，--version 退 0，本轮实测）。
- **引导定时器可取消（冒烟污染修复）**：`self._guide_jobs` :200 保存 after(250)/after(900) 返回值 + `cancel_guide_jobs()` :221 取消入口；smoke_gui 在 update() 前调用并把 `_ensure_browser`/`_first_run_hint` 打 no-op、ask* 桩返回 False——冒烟期不再弹 grab_set 模态下载框污染输出。
- **GUI/浏览器小修批（19 子项，逐条探针验证）**：账号占位符改「新账号名（可选）」+ FocusIn 清空守卫；队列页 task_tree 挂 ttk.Scrollbar；act_publish/打包 ok=False 时显式 raise（状态条「✗ 失败」+ C_DANGER 圆点，不再假「✓ 完成」，探针实测）；删 8 个未用导入并顺手修复 cmd_verify 未导入的既有 NameError（pyflakes 本机不可用，AST 未用名等价扫描零未用）；--workspace 漏值/等号形式报错 exit 2；probe f.write 兜底；下载对话框关闭=取消（cancel_flag + winfo_exists 守卫 + 完成通知走 root.after）；_log_to 300 行裁剪；每批非整数 messagebox 警告；发布 dry-run 勾选并透传；makedirs 失败回退 %LOCALAPPDATA% + 可读报错；acquire_share_url dialog 通道补 stale 过滤与 /thread|/share/ 路径限定。

### 6.2 重构与质量

- **GUI 视觉重构（仅视觉层，零行为变化）**：布局由「紫罗兰渐变横幅头 + 短导航条」改为全高左侧栏（深松绿品牌块 / 当前账号卡——下拉与新名输入与按钮从顶栏迁入 / 编号导航 / 安全网注脚卡）+ 顶部上下文条（图标章 + 页题 + 一句话说明随页切换）+ 底部双行状态区；主色 `#6A4DFC` → 深松绿 `#0E7C66` 系（19 个语义色令牌）；字体 Segoe UI → Microsoft YaHei UI 层级体系；六页题标与说明重写（接入页①②③步骤引导、流水线三卡各带题注、危险区改题）；emoji 导航换经 GetGlyphIndicesW 验证存在于 Segoe UI Symbol 的单色几何字符族；流水线阶段统一 01–06 编号章。全部控件/事件绑定/业务调用/控件 id 原样保留（smoke_gui 22 项平铺与 -m 两方式全绿证未回退，实施记录实测）。

---

## 7. 测试与验收支撑

### 7.1 新增功能

- **feature manifest 驱动的功能覆盖验证（Node 侧，借鉴 B5·DrissionPage）**：`scripts/feature_manifest.mjs`（README 每条宣称→一个可机检断言映射；stable/known/local 三态套件 + EXCLUDED 显式写明不覆盖原因）+ `scripts/feature_runner.mjs`（JSON+MD 双报告含 features_covered_by_run / feature_coverage_percent，**失败不计入覆盖、skipped 不进分母**；--meta 元测试守住该语义；--artifact 交付物复检模式——concat 构建产物与 release zip 解压后复检 stable，对症 v0.1.0 早期「把 src/ 当交付物导致 selftest 大面积回归」）。README 门禁数字改由报告生成。**Python 侧 `doubao_gui/feature_manifest.py` / `test_runner.py` 已由 Python 范围落地（收尾轮，stable 26 条三态套件 + 同构 runner，见第 11 节）**。
- **双端自测体系两轮扩充**：Node selftest 12 大步（含 11.5/12 子步，静态计数 19 个 step 横幅、339 个 check 调用——docs_truth_check 口径），本轮实跑 **357 [OK] / 0 FAIL**；Python selftest 扩到 23 步骤（新增步骤横幅标题本轮逐条实测：19「水位线 / 账号租约 / 凭据加密 / 同题翻页 / 会话持久化」selftest.py:1014、20「CDP 内核（假 CDP 服务器: attach→eval→事件分派→断线回调全链 + 单一出口/_ignore/wait_silent）」:1247、21「分包静态断言（import 关系/禁止重复定义/写收敛）+ withLock 并发写 + fail-closed 账本」:1473、22「发布路由（④）: 图片落点矩阵 / 预签名 / needRetry 发布闸 / 凭据加密落盘 grep」:1659、23「水位线静态镜像断言（A1/A2: 整页早停/归档隔离——JS 本体由 Node selftest 同源守护）」:1752），本轮实跑 SELFTEST PASS（[OK] 计 267）。

### 7.2 功能增强

- **验收脚本批**：verify_real.py 重写（ok 纳入 loggedIn + recent_conv 结果，末尾 `VERIFY:PASS/FAIL` + `sys.exit(0/2)`——未登录/hasChatInput=False/wait_ready 超时不再与真正通过无法区分；finally 先 drv.close() 再 close_chrome，符合 cdp.py 收尸顺序契约）；test_publish_e2e.py 配置缺失早退（publish.json 缺项时打印可读清单 + rmtree + return 2，不再 TypeError 穿出）与富文档段前置闸门（前置断言未过跳过富文档段）+ 三脚本 atexit 清理临时目录 + published 项带 imageKeys 供 finally 清理；dl_smoke.py 离线化（iter_sources 打桩只返回本地 file:// 源，断网 <20s——修「带 version 使官方 https 源排第一被真实请求，最坏 3 轮×2 源×60s≈360s」的秒级冒烟退化）；smoke_gui.py 平铺与 `-m` 两种运行方式行为一致（importlib 路径加载兜底）。
- **发布门禁脚本群**：`test_publish_unit.mjs`（本轮实测 123 项全过，含 §18 DNS rebinding/§19 魔数白名单等安全断言）；`test_traversal_guard.mjs`（本轮实测 PASS）；smoke_publish_serve.mjs / test_publish_e2e.mjs 增 publish.json 存在守卫（缺失 exit 2 + 指引文案，无 ENOENT 崩栈）；fe_debug.mjs 界标改 `//__CONSOLE_HTML_END__`（与 fe_idcheck 一致，前端脚本内部出现同名样不再误判截短；毒化数据对比检查通过，实施记录实测）；test_publish_e2e 三处直链前缀断言改由 cfg 拼接（修「硬编码 /developer/dev/ 前缀，换前缀即假阴性」）。

---

## 8. 工程与交付（构建 / 打包 / 容器 / 文档 / 仓库卫生）

### 8.1 重构与质量

- **Node 模块化拆分第一期（借鉴 B7·feapder / B6·steel-browser / B1·moondownloader）**：`src/` 30 个源文件（按主文件既有顶层区块边界做**连续区间等价切分**——30 个切点经脚本验证 SAFE、顶层声明无重名（拆分时点 274 个，实施记录实测；2026-11-09 收尾轮按断言 A 同式复测 **317** 个、仍无重名——数字随 src 演进由构建断言持续把关）；本轮实测 src 恰 30 个 .mjs）+ 零依赖 `scripts/build_concat.mjs`（SECTIONS 锚定清单；构建期 src 级静态断言：顶层声明跨文件唯一 / CLI 与前端禁止直连采集内核私有实现 / 内核私有符号清单只许经由 cmd* 与 REST 入口 / SECTIONS 固定 / import 只许在 00-header；**主文件被直接改而 src 未同步时 fail-closed**，--split 反向同步绝不静默覆盖——收尾轮起依 `.concat_state.json` 构建落款做方向感知：仅 src 前移正常放行构建、主文件直改仍红灯要求 --split、两边同改红灯、无落款退回旧语义逐字比对；构建时 README/ARCHITECTURE 存在 `<!--@scale-->` 标记才回写规模事实行——标记已被首次回写消费，现行规模行系按 docs_truth_check 实测钉定，见该两文件行内注）。构建产物除声明头注外与切分前主文件逐字节等价（v0.1.0 早期「src/ 直出交付物」回退事故的直接防复发设计）；交付契约不变（单文件 + 零第三方依赖，Dockerfile/make_release 不改收包逻辑；src/ 与 templates/ 不入 zip）。**编辑入口变化**：改 src/ 后跑 `node scripts/build_concat.mjs` 重新生成主文件（README/ARCHITECTURE/CHANGELOG 四处声明）。
- **make_release 收口**：INCLUDE_FILES 收全发布门禁产物（本轮 docs_truth_check 实测 `release_include_files`
  13、缺失无——**口径：该键只统计 INCLUDE_FILES 中带子目录前缀的收录件数（docker/ 1 + scripts/ 12）**；
  根级收录另有 15 项（doubao_session_tool.mjs/wordpress_publish.mjs/check_fe.mjs/README/CHANGELOG/
  ARCHITECTURE/SECURITY/HANDOVER/requirements.txt/Dockerfile/docker-compose.yml/.env.sample/.gitignore/
  .gitattributes/.dockerignore），与 docs/DEPLOY-v0.1.0.md §3.4「替换源文件」的 15 文件列表一一对应
  （`deploy_files_missing_from_include` 实测无缺失）；13 与 15 统计的是两个不同集合，非矛盾）；DIR_EXCLUDE
  增 `selftest_result\.txt`（源码方式跑 doubao_gui.py --selftest 会把自测输出写进包目录——该文件名规则
  照加防泄漏；植入同名文件验证打包零泄漏后删除，实施记录实测）；zip 内主文件与磁盘构建产物 md5 一致断言。
- **文档数字门禁 + 全量订正（借鉴 B2·moondownloader）**：新建 `scripts/docs_truth_check.mjs`（零依赖）——版本号从源码常量读、行数字节从文件实测、CONSOLE_HTML 尺寸实测、路由数从 serveRouteInner/authHandleRouteInner 按「路径判定分支去重」口径计数（声明与「唯一路径串」39 不得混用）、断言数从 selftest 源码计数、文件数从目录枚举、release 覆盖范围实测、DEPLOY ⊆ INCLUDE_FILES 静态断言；`--assert` 键值对做门禁。README/ARCHITECTURE/USAGE/DEPLOY/SECURITY/RELEASE/BUGFIX/OPTIMIZATION(v1.0.0)/HANDOVER 全量订正（版本事实行改符号定位避免再次漂移、:NNNN 引用加「实测时点」口径、目录树/索引表/命令清单与实测对齐）。本轮实跑输出见第 0 节。
- **CHANGELOG 行为变化显式化**：`[Unreleased]` 节在位（2026-11-08 修订轮复核：位于 CHANGELOG.md 文件最前、已发布条目 `[0.1.0]` 之前，符合 Keep-a-Changelog 惯例；引用以节名定位勿按行号）载明 frontmatter 逗号行为变化、发布引擎修复清单、图片管线新增、容器非 root 运行。
- **Python selftest 测试代码自愈**：门禁暴露的两处测试代码缺陷修复——minio_upload_if_absent 打桩 lambda 补 `*a/**kw`（4 参 lambda TypeError 曾被 except 吞成 error 结果导致「非 dry-run 照常转存」误报 FAIL）；水位线前置样例页夹具先写 tok_a001/tok_b002 替身再断言在位；租约组补「释放后读锁文件」前置断言；_SessDrv 改实例化传参（类直传 self.ensure() 不绑定）。

### 8.2 功能增强（容器与仓库卫生）

- **容器非 root 运行 Chromium（分期落地）**：entrypoint root 阶段仅 chown /data 卷属主（chown node:node 实测 docker/entrypoint.sh:30）+ 清 X 锁，随后 setpriv 整体降权到 node(UID 1000)（实测 :10）再 exec 真正命令——Xvfb/x11vnc/websockify/Chromium/node 全部以 node 运行，浏览器渲染进程逃逸不再直接是 root+无沙箱（/data 卷含全部凭据：chrome-profile Cookie、.console_auth.json、导出结果）；chrome-wrapper 增 `CHROME_SANDBOX=1` 显式启用真实沙箱路径（setuid 助手 chmod 4755；默认仍 --no-sandbox 并注明 Docker seccomp 禁 userns 的原因）；Dockerfile apt 层 `dpkg -l > /app/bom.txt` 构建留痕（实测 :80，2026-11-09 收尾轮复测——E2 收尾轮 Dockerfile 重写后行号自 :33 漂移至 :80，现文件 128 行）。**容器内实跑（id/ps/login→scan→delete 冒烟）本机无 docker 未执行，需有 docker 环境补测**（verify 项自注）。
- **compose/.env 一致性**：INSECURE_NO_AUTH/TRUST_PROXY 改 `${VAR:-0}` 插值（实测 docker-compose.yml:47）——此前硬编码字面量 "0"，.env 设 1 不生效；补 DOUBAO_WP_*/DOUBAO_MINIO_*（含 `DOUBAO_IMAGE_TARGET` :83 / PRIVATE_BUCKET / PRESIGN_EXPIRES_SEC）透传条目——compose 只替换自己引用过的变量，「.env 里写了但 compose 没引用的变量根本进不了容器」陷阱消除（entrypoint 的两个透传分支从此可达）；HEALTHCHECK 探测地址运行期跟随 BIND_HOST（0.0.0.0/localhost→回环，具体 IP→该 IP——修「填具体网卡 IP 时进程只绑该地址、健康检查连回环被拒、容器长期 unhealthy、下游 service_healthy 永远起不来」）。
- **VNC 口令落盘失败强制只读兜底**：显式口令分支在 x11vnc -storepasswd 失败时强制 `VNC_VIEWONLY="-viewonly"` + 安全闸日志（实测 entrypoint.sh VNC_VIEWONLY :94）——NOVNC_BIND=0.0.0.0 时不再暴露「无口令、可交互」桌面（保持 VNC_PASSWORD 非空防自动生成分支绕闸）。
- **ignore 三件套补齐（凭据与调研残留）**：.gitignore 补 `release/`（实测 :52——8 文件 222MB 含 205MB chrome-win64 zip 不再随一次 `git add -A` 进库）、凭据与留痕文件（users.json :18 / audit.jsonl :19 / .console_auth.json(.plain) / settings.json / tasks.json / publish.json(.enc) 等裸名任意层级）、154MB 调研残留；.dockerignore 同步 **/ 通配（修「不带 ** 仅匹配根级」缺陷）；.zcodeignore 同步段按 .gitignore 重写（规则集 parity diff 为空）+ `!/requirements.txt` 豁免（/*.txt 会吞掉依赖声明）；实测被排除的调研/发布残留 ≈359.5MB 不进构建上下文（du 替代口径，无 docker build 实测）。
- **样例情报消毒（渗透修复）**：.env.sample 的 MinIO 端点/桶名/前缀换 example 占位符；wordpress_publish.mjs 的 publishConfigTemplate 同源泄露一并消毒（无真实端点残留，实施记录实测）。
- **供应链钉版与留痕（E2 收尾轮落地，详见 docs/SECURITY-v0.1.0.md E2 条目与 §5 R-1）**：Dockerfile `FROM node:22-bookworm-slim@sha256:5ec23b7c…` digest 钉死（:20，Hub API 2026-11-08 实取、双端点复取一致）+ apt 按 Debian snapshot TS=20261108T000000Z 快照源与 9 包 `=版本串` 钉死（:67-79，版本串实取自该 TS 的 bookworm / bookworm-security Packages 索引、索引 SHA256 与 Release 校验和比对通过），`dpkg -l > /app/bom.txt` 构建留痕进镜像（:80）；**动态构建验证仍无 docker 未跑**（Dockerfile 注释已留 http 首跳备忘与限流缓解配置）；release zip 重打包断言 7 个发布门禁产物入包、无 selftest_result/users.json/audit.jsonl/.console_auth 泄漏（实施记录实测）。

---

## 9. 借鉴落地总表（对应借鉴清单编号）

> **口径更正（2026-11-08 修订轮）**：本轮对标对象是《docs/同类项目可借鉴要点清单-v0.1.0.md》，共 **64 条
> 要点：P0 adopt 直接采纳 22 / P1 adapt 改造采纳 38 / P2 observe 后续观察 2 / 负清单 reject 明确不借鉴 2**
> （修订会话按清单 §3.1–§3.4 实读核对；早前笔记里的「45 条 / B1–B8 编号 / 全部 adopt/adapt、无整条 reject」
> 与该清单不符——B1–B8 是 v1.1.0 发布链路专题清单的编号，两清单并存勿混用，本清单短板编号为 ①–⑨）。
> 下表列**有落地证据**的条目，共 **36 行**（表内「B<n>·项目」是行内简称、**非唯一编号**，同一项目可出现
> 多行）；另有第 11 节「未落地的采纳条目」15 项。36 + 15 = 51 个编号点 ≠ 64 条：部分落地行覆盖清单多条
> 要点、P2/负清单 4 条不进落地表、少数 adopt 条目被落地项部分覆盖——本表与清单条目**无一一映射**，
> 交叉总数对不上的部分如实存疑，未强行调和。证据=本轮符号实测（:NNNN）或实施记录实测。
> 未列出的采纳条目见第 11 节遗留（如实标注未落地，不伪装）。

| 借鉴点（编号·来源项目） | 采纳方式 | 本项目落地（2026-11-08 实测锚点） |
|---|---|---|
| B1·browserless 请求处理器崩溃防护与错误类→状态码映射 | adopt | `serveErrorStatus`（mjs:6025）+ clientError 兜底 + 500 不回显内部细节 |
| B7·browserless 日志脱敏（敏感字段→[redacted]） | adopt | `redactSensitiveBodyFields`/`redactSensitiveText`（mjs:122）接入 emitLog 与 auditRecord 出口 |
| B1·browserless 并发+队列双闸 Limiter | adapt | `admitPackage`（mjs:5976）接入两个打包路由；429 带上限数值；bypass fail-closed |
| B3·browserless TOKEN 默认开放实证（借结构不借默认值） | adapt | CDP 端口强制 127.0.0.1（mjs:2452）；serve 单一鉴权门 + L0 绑定闸 + 租户强制鉴权；不引 `?token=` |
| B1·ArchiveBox 四态队列 + retry_at 租约 CAS 认领 | adapt | 三态账本认领时间戳 + `batch_claim_expired`（db:592）/ `BATCH_CLAIM_TTL_MS`（mjs:3692）失效回收 |
| B2·ArchiveBox safe_update 守卫条件更新 | adopt | `updateBatchState`（mjs:3821）/ `update_batch_state`（db:705）`_version` 乐观并发，冲突重读重放 |
| B3·ArchiveBox per-key 生命周期锁（进程内重入 + OS 排他） | adapt | 账号锁 `.account-lock.json`（mjs:383 / core re-export :38）+ 重入计数；Windows 用 O_EXCL + 存活检测替代 fcntl |
| B1·feapder 任务三态状态机 + 丢失任务回收 | adopt | `batchEntryState`（mjs:3696）/ `batch_entry_state`（db:558）+ `migrateBatchState` / `migrate_batch_state` 旧账本迁移 |
| B2·feapder 心跳+租约把「勿双跑」变机制 | adapt | 账号租约 TTL 900s + 死进程接管（双端同格式互读断言） |
| B4·feapder 单一写入边界 + 先加后删差集 | adopt | `saveBatchState` 延迟删除（`_del` 与本期新增取差集）/ `ledger_del`/`ledger_set`（db:644/:654）+ `with_state_lock`（db:7） |
| B5·feapder 失败专表 + 重启重放 + 显式告警 | adopt | failed 独立计数永不进 completed；`--skip-failed`（mjs:3842）/ `replay_failed`（pipeline:438）重放开关；失败列表告警日志 |
| B8·feapder 优雅停机排空检查 | 未落地 | 见第 11 节遗留（无落地证据） |
| B1·DrissionPage Driver 内核（单连接多会话复用） | adapt | CdpClient 升级：回环建连 / 按 id 关联 / 按 sessionId 分派 `on_event`（cdp.py:342）/ 断线回调失效即炸 |
| B7·DrissionPage raise_error 单一出口 | adopt | `CDPError`/`raise_cdp_error`（cdp.py:29）14 类映射；`send ignore` 逐点声明 |
| B3·DrissionPage connect_browser 接管 + 回环 + 一次性探测 | adapt | `probe_debug_endpoint`（cdp.py:184）existing_only 复用；非回环拒绝 spawn；附着归属校验 |
| B8·DrissionPage PortFinder 占位+TTL+孤儿清理 | adapt | `auto_port`（cdp.py:29） |
| B4·DrissionPage DataPacket 四段式抓包 | adapt | `DataPacket`/`NetworkListener`（cdp.py:30）：失败包入队 / `wait_silent`（:490）/ ExtraInfo 合并 |
| B5·DrissionPage feature manifest 测试体系 | adapt | Node 侧 `scripts/feature_manifest.mjs` + `feature_runner.mjs`（三态套件 / 覆盖率% / --meta 元测试 / --artifact 复检）；Python 侧未建 |
| B1·PicList mkdtemp 临时目录卫生 + 引用计数 | adopt | `createImageTempStore`（mjs:839）每 URL 独立目录 + 文件名白名单 + dispose 兜底 |
| B3·PicList 损坏隔离 + blocked + 原子写 | adopt | `_archive_corrupt_json` 留档（db:229-249 实读）+ `atomicWriteJson`（mjs:145，失败自清 .tmp）；「permission/IO 失败绝不覆写」语义同源 |
| B5·PicList 批量 fail-closed 逐 key 结果 | adopt | 批量记账 deleted/unshareable/显式跳过才 confirmed，缺失结果一律 failed（双端） |
| B6·PicList 凭据静态加密（修正其硬编码盐与缺省口令两处弱点） | adapt | `DPE1`/`encryptPublishConfig`/`decryptPublishConfig`（mjs:92/:106/:125）AES-256-GCM；盐/IV 每次随机、无缺省口令；解密失败 fail0 不软退化 |
| B2·PicList 私有桶预签名 URL | adopt | `s3PresignedUrl`（mjs:583）确定性/防篡改断言在位 |
| B1·moondownloader 架构边界静态断言（禁止重复定义、强制统一入口） | adopt | `build_concat.mjs` src 级断言（声明唯一 / 禁止直连内核私有符号 / fail-closed）；Python 侧 AST 分包图断言进 selftest 步骤 22 |
| B2·moondownloader docs-truth 一致性 CI 闸（.md 变更也触发） | adopt | `scripts/docs_truth_check.mjs`（--assert 门禁；口径声明；文档全量订正） |
| B3·moondownloader apply_cfg 入参单一边界（钳制表+强转+白名单） | adapt（部分） | `serveTruthyBool`（mjs:10323）/ limit clamp / mode 枚举 / confirm 服务端强校验落地；统一 spec 表未建（遗留） |
| B4·moondownloader 原子发布链（全程 .tmp→replace） | adopt | `atomicWriteJson`（mjs:145）+ Python `state_write` os.replace；并补足其未做的读取侧（损坏≠不存在，留档区分） |
| B5·moondownloader 锁内只拷贝 / 事件循环纪律 / 拉模型日志环 | adapt | `buildZipAsync`（mjs:1603）分片让出事件循环；`taskLogRings`（mjs:5528）独立环 + Last-Event-ID 游标回放（完整拉模型改造遗留） |
| B1·steel 会话持久化（可导出/导入会话状态 + 稳定 profile） | adapt | 双端 `session_state.json`（mjs:2533 / cdp.py:86）：Storage.getCookies + 本地存储深合并导出、setCookies + addScriptToEvaluateOnNewDocument 注入、自动注入/退出导出 |
| B3·steel Profile 单例锁（PID 存活/命令行校验拒绝双开） | adapt | 账号锁含 PID 存活检测与占用者报备（EPERM 保守健在 / WaitForSingleObject 终止态，防 PID 复用误判） |
| B7·steel 内嵌前端拆独立模板文件 | adapt | `templates/console.html` + `build_console_inline.mjs`；IDS 构建期自动生成；单引号/`].join(` 禁则失去存在土壤 |
| B1·elog 发布适配器三层分层 | adapt（部分） | 发布引擎与编排已分离（wordpress_publish.mjs 独立）；wp-sdk 式四件套细拆未做（遗留） |
| B2·elog 图片落点可插拔（wp-media vs 外部图床） | adapt | `resolveImageTarget`（mjs:971）imageTarget auto\|wp-media\|minio；status=private 默认走 WP 媒体库 |
| B3·elog 发布前全量预取 + 同题幂等 | adopt（增量部分） | `wpFindPostByTitle`（mjs:1401）per_page=100 + X-WP-TotalPages 翻页；同轮同题幂等 skipped「已发布过」 |
| B5·elog 图片失败→needUpdate 待重试 | adopt | `imagesNeedRetry`（mjs:1004）needRetry 标记；私密文档待重试不发布（引擎侧；cmdPublish 接线遗留） |
| B6·elog 共享 types 契约单一事实源 | adapt（最小形态） | 独立 schema 包未建；以「格式注释钉死 + 双端 selftest 交叉断言」替代（session_state / batch_state / 锁文件 / 加密容器 / 导出渲染均双端逐字断言） |

---

## 10. 明确不做的（负清单摘要）

> **口径更正（2026-11-08 修订轮）**：《同类项目可借鉴要点清单-v0.1.0.md》**含 2 条整条 reject**
> （清单 §3.4：browserless `getAESKey` 低熵派生反模式不采纳；steel「端口可达即可信」的无鉴权/裸 CDP
> 透传不照抄）——早前「无整条 `verdict=reject`」的说法不准确，如实更正。上表已含这 2 条的对治
> （③ 的 KDF 方向与 L0 绑定闸/CDP 回环）。以下负清单摘自各采纳条目内明确标注「不照抄 / 反面教材 /
> 借结构不借默认值 / 诚实边界」的段落，并延续 v1.0.0 文档已定的不做项（理由不变，维持不做）。

| 项 | 不做/不照抄的理由 |
|---|---|
| DrissionPage `exec` 拼赋值语句写 Preferences | 其 tools.py 用 exec 拼 `_set_value_to_dict` 注入面大且不可审计（清单原文标注「明确不借鉴」）——本项目不引入任何 exec 拼写路径，Preferences/manifest 类落盘统一 read-existing→merge→write |
| PicList 硬编码盐 + 缺省口令 'aesPassword' | 照抄即踩坑（清单原文标注）——本项目盐/IV 每次随机生成、主口令必由环境变量提供、无缺省口令 |
| PicList 解密失败软退化 `'{}'` | 损坏/错口令继续跑等于绕过加密——本项目解密失败一律按「发布配置缺失」fail0 并提示主口令错误，绝不回退读明文 |
| browserless 默认开放 token（无 token 即放行） | 其 README 快速入门与 `Token.isAuthorized` 源码实证 OSS 版默认不鉴权，属行业共性缺口——借「单一鉴权门 + 默认拒绝总开关」结构不借默认值：本项目 L0 绑定闸 + 租户模式强制鉴权（`serveTenantAuthError`）+ CDP 端口强制回环 |
| `?token=` 查询参数传令牌 | 令牌会落访问日志——沿用现有 Cookie 会话体系，不引入 |
| moondownloader `load_settings` 损坏返回 `{}` | 「损坏当不存在」正是本项目 manifest/cloud 踩过的坑——只借其写入侧原子发布，读取侧显式区分不存在与损坏并留档（在其方案上补足它没做的读取侧） |
| steel pastSessions 仅内存 + compose 不挂 user-data-dir 卷 | 其自身不解决「重启后会话记录还在」（清单诚实边界）——只借「可序列化状态 + 稳定 profile」两件原料并补足落盘（双端 session_state.json + 自动导出/注入） |
| steel 旧 Preferences 解析失败静默按 `{}` 合并 | 同款「损坏当不存在」——merge 前损坏显式报错/留档 |
| DrissionPage 代码拷贝 | 其 LICENSE 限学习/非盈利——全部借鉴为结构/语义层面，零代码拷贝 |
| elog/steel 式框架依赖（Fastify/zod/npm workspaces/ejs/tsup/axios） | 交付契约是「单文件 + 零第三方依赖」（Node 零依赖 concat 构建、Python 唯一依赖 websocket-client）——借目录/职责边界不借构建方式与依赖 |
| 软删/真删分离（purge 语义）、已删清单本地过滤、VNC 口令走 URL fragment | v1.0.0 文档已定不做且理由不变（本地归档本就永不删除；删除成功已在 cloud.sessions/audit/manifest 三处留痕；fragment 方案会放大共享 Xvfb 跨租户登录画面泄漏面），本轮维持不做 |

---

## 11. 遗留与边界（诚实边界）

- **统一 apply_cfg 入参表未建（状态钉住: 语义满足、字面表未建）**：归一化能力已在各路由落地并有 selftest（布尔严格化 / limit 钳制 / mode 枚举 / confirm 强校验 / 越权值拒绝断言），但把全部路由入参改写进一张 spec 表属高风险大重构，只挂部分路由反而造成两套口径——如实报告为「语义满足验证、字面表未建」。清零轮已把该状态做成持续可见的三件事：① 既有最小等价物盘点成清单并建 spec 空表骨架（src/230-serve-helpers.mjs `APPLY_CFG_SPEC`，空表+注释不接线，不构成第二套口径）；② `scripts/feature_manifest.mjs` 新增 stable 项 `apply-cfg-semantics`（14 个字面标记钉住四处归一化面，任一被重构删除即红灯）；③ 字面表接线排期钉进 ARCHITECTURE §7 二期计划（P2-4，覆盖全部 40 条路由）。
- **SSE「有界环 + 单调游标」拉模型根因改造未完成**：resumed 首连判定 + Last-Event-ID 游标回放 + taskLogRings 每任务独立环已落地；「游标回退给最旧行、绝不静默跳空」的完整拉模型仍在遗留。清零轮已把既有行为用 selftest 钉住防重构回退：重连 lost=0/replayed=0（全局视图原有断言 + 本轮新增任务视图断言）、回放优先读任务独立环（600 行灌环断言原有）、**任务环清空后回退全局环按 taskId 过滤、不静默跳空（本轮新增）**。
- **✅ Python 侧 feature manifest 已落地（收尾轮消项）**：`doubao_gui/feature_manifest.py`（stable 26 条三态套件——23 个 selftest 步骤逐条映射 README 宣称 + `py-selftest-pass` + `py-selftest-23-steps`/`py-deps-pin` 2 条静态 file probe；KNOWN/LOCAL 显式留空标注——Python local 冒烟 smoke_gui/dl_smoke/test_publish_e2e 现由 Node 清单 gui-smoke/dl-smoke/publish-e2e-python 覆盖，避免两份报告口径漂移；EXCLUDED 2 条带原因；suites() 与 Node 同构，头注写明与 scripts/feature_manifest.mjs 的拆分）+ `doubao_gui/test_runner.py`（JSON/MD 双报告 + 覆盖率语义 --meta 元测试，与 scripts/feature_runner.mjs 同构）均已落地。
- **模块化拆分第二期未做（计划已钉细）**：一期为「区块级连续等价切分」（src/ 30 文件，产物逐字节等价）；「一功能域一目录 + routes/controller/schema 三件套 + services/utils/types 分层」的域目录细化需在序号文件内部进行且每步重跑全部门禁。清零轮不动结构（--split 红灯刚收口，立即开二期会重新拉高回归面），已把二期计划写入 ARCHITECTURE §7（P2-0～P2-5 步骤表 + 每步 8 道闸门的固定顺序 + 五条红线）；src 30 文件与 SECTIONS 锚的一致性由 build_concat 静态断言 C 持续把关。
- **cmdPublish 对 needRetry/docStatus 的消费未接线（清零轮已接线）**：引擎侧契约与单测就绪（`resolveImageTarget`/`imagesNeedRetry`），Python 侧 `cmd_publish` 闸门已接线（publish_wp.py:385/:401）。本轮 Node `cmdPublish` 已对齐：转存调用透传 `docStatus`（事实源=文档 frontmatter status，publish_wp.py:1167-1176 同源；manifest 记录的 status 是 pending/crawled/exported/verified 等生命周期态、不可能是 "private"，故可见性只能以 frontmatter 为事实源）、转存结果透传 `needRetry` 标记、发布前消费 `imagesNeedRetry`——私密/待重试文档不发布、进 failed（带 needRetry 标记）并在 manifest 留 `publish.needRetry` 标记（无 post_id，修复后重跑可自动重试）。selftest 离线断言 4 项钉住（私密 dry-run 零转存零建文 / docStatus 透传 / needRetry 不建文进 failed + manifest 标记 / 公开文档带 needRetry 同样不发布）。
- **✅ batch_state 迁移「双端同一迁移函数」字面同构已确认（收尾轮消项）**：互操作已闭环（Node 迁移回填 results/_version，Python load_batch_state 未知键透传不抹 Node 写入的 in_flight 等键）。Python 范围负责人已在 `doubao_gui/db/__init__.py` `migrate_batch_state` 文档串落同构权威记录（2026-11-08 确认）：与 Node `migrateBatchState` 逐字段 diff **六点同构**（非 dict 输入归零 / 五键浅拷贝补齐 / 未知键透传 / completed→confirmed 回填且已有 confirmed 不覆盖、at/note 无损 / attempts∪failUpd→failed 回填、completed 已终结跳过、note 同串 / 遍历序与去重语义），selftest 步骤 21 batch-state-parity 组与 Node selftest S4 互为交叉断言；**两点显式差异如实存档**（均为垃圾输入边界、合法账本无感）：① `_version` 非整数标量 Node Number() 保留浮点 / Python as_int 截断——显式不对齐（peek/update 同用 as_int 保同一归一口径，双端 save 只写整数）；② completed/results 值为非 dict 真值，Python 原 AttributeError 已对齐 Node `(rec && rec.at)` 降级语义。旧断语「Python 读取侧不做 results 回填」与现码不符：`load_batch_state` → `migrate_batch_state` 会回填 results（selftest「旧 batch_state 迁移」组在钉），「读取侧」的真实承诺是纯读不写盘。
- **消息数比对红线真机核对（选项①）**：`message_count_per_conv` 置 1 后豆包接口是否返回计数，需豆包登录环境（本机无，**保持排期，未做任何真机核对**）；选项②（文档明示仅 mock 生效 + selftest 钉住）已落地。清零轮补齐成因链钉住：selftest 新增断言钉死「真实 cdp 枚举按 `message_count_per_conv:0`（recentConvEnumSrc 页内脚本）+ 解析侧计数硬编码 null」（130-cdp.mjs `recentConvEnumSrc` 内两个字面量），未经选项①真机核对就置 1 会立即红灯；README「删除红线」表述不变（真实模式红线从不触发、删除前人工核对）。
- **需要特定环境的补测项**：Docker 容器实跑（非 root id/ps、login→scan→delete 冒烟、compose config 插值）——本机无 docker，静态断言/插值模拟/du 替代口径已做并如实标注未跑；真网 E2E（test_publish_e2e / smoke_publish_serve 需真实 WP/MinIO）——Python 侧实施记录曾在真实环境跑过 E2E PASS，本轮未复跑；「端口假活」后真实 Chrome 进程树残留计数——需本机 Chrome + 豆包登录环境（同机制的 CdpClient 级假活实测已覆盖「不挂死」半边）。
- **A8 打包移出事件循环的实现取舍**：采用 zlib 异步（libuv 线程池）+ 每 4 条 setImmediate 让出，而非 worker 池——单条超大文件的压缩片段仍可能短暂阻塞（代码注释已说明）。
- **DataPacket 与 Node 端抓包的字段级核对（离线契约级已核对；真机流量级仍排期）**：Node 侧抓包最小实现已落地——`CdpPacket`/`CdpNetworkListener`（130-cdp.mjs，接 CdpClient.onEvent 分派）镜像 Python DataPacket/NetworkListener 四段式状态机（data: 丢弃 / resTypes 过滤 / ExtraInfo 合并 / 失败包入队 / inFlight+waitSilent，`toDict()` 与 `DataPacket.to_dict` 键名键序逐字一致）。字段级核对已离线完成：以**真实 Python 实现**（doubao_gui/cdp.py，同轮实测运行）对同一合成 CDP 事件序列生成 to_dict 参照快照，selftest 里 Node 输出与该快照 JSON 逐字比对（含键序）+ 行为断言（失败包入队/data: 丢弃/过滤不建包/session 过滤/detach）。**真机流量级核对仍排期**（需豆包登录环境的真实 Network 事件流），Python 侧契约本轮冻结未动；参照快照再生成方式见 selftest 该块注释（.tmp_scratch/dp_reference.py 思路）。
- **未落地的采纳条目**（借鉴清单 adopt/adapt 但本轮无落地证据，如实列出）：B8·feapder 优雅停机排空检查、B3·feapder 入队即去重指纹 + 重试 bypass、B6·feapder 告警统一出口（分级/间隔抑制/多渠道）、B5·ArchiveBox 健康计数原子累加、B4·ArchiveBox equivalent_urls 等价拼写集合匹配、B6·ArchiveBox 索引与 payload 分离、B8·ArchiveBox 调度只算「下次到期」、B2·browserless 准入前健康检查（cgroup/EMA/滞回）、B5·browserless Config 即 EventEmitter 热更新、B6·browserless /pressure 与 /sessions 观测端点、B2·steel 会话释放=进程级硬重置、B4·steel screencast 扇出观测通道、B5·steel 每会话本地正向代理、B6·DrissionPage 下载任务状态机与文件冲突三策略、B4·PicList 账号级并发调度与在途去重。

---

## 12. 增补轮三（2026-11-17，同版本 v0.1.0）· 视觉体系 v3 与双端审计修复

> 同版本增补：`TOOL_VERSION` 保持 0.1.0。本节为增补轮三（调研 → 审计 → 修复 → 重构 → 文档对齐 → 回归）的优化与新增记录；
> 修复明细归 [BUGFIX-v0.1.0.md](./BUGFIX-v0.1.0.md)「增补轮三」节（28 项），此处只列优化/新增面。

### 12.1 视觉重构（功能零变更）

- **统一视觉体系 v3「墨玉 · 暖杏」（InkJade · Session Atelier）**，覆盖 Web 控制台 8 页与 Python Tk GUI 六页：
  暖杏纸底 / 墨玉青主色 / 赭金点缀 / 衬线标题栈 / 方角 3-4px / 双线分隔 / 编号方章 / 双线表头 + 斑马纹 / 纸感面板。
  无暗色主题、无背景图；与旧版（冷蓝灰 + 大圆角胶囊 + 毛玻璃遮罩 + 字符图标）形成显著差异。
- **文案层**：页名重写（账号接入/流水线作业/数据台账/事件日志流/执行队列；管理区 06-08 保留危险语义原词）、
  眉题 STEP→PHASE、按钮与提示文案刷新并同步 USAGE/DEPLOY/PUBLISH（50+ 处）。
- **功能零变更兑现**：151 前端 id / data-* / 管理区静态隐藏 / 无 ASCII 单引号 / box-sizing 首行等全部锚点保留；
  Tk 冒烟锚点（version_label / task_tree / browser_status）不动；fe_idcheck / fe_tabcheck / smoke_gui 全绿；
  本地 serve 实测截图验收（4 页）排版对齐无溢出。

### 12.2 借鉴落地（增补轮三清单 24 条，本轮落地 6 + 复核确认 2）

| 来源 | 要点 | 落地 |
|---|---|---|
| doubao2api | C10 上游错误安全分类 | 任务记录出口 `task.error` 补 redactSensitiveText + 500 截断（日志/审计出口此前已收口） |
| chatgpt-exporter | A3 git-friendly 导出 | Python 导出物统一 LF 落盘（newline="\n" ×4），双端字节口径一致 |
| sharextract | B8 伦理边界声明 | README「使用边界（伦理与合规）」段 |
| doubao2api | C12 真实验收记录 | 门禁表标注实跑口径与日期，未实跑项如实标注 |
| doubao2api | C9 Cookie 掩码 | 复核确认全链路成立 + SECURITY §7 固化 |
| doubao2api | C13 SSE 心跳 | 复核确认已内置（SSE_HEARTBEAT_MS 15s），无代码改动 |

其余 18 条分级登记于 [同类项目可借鉴要点清单-增补-20261117.md](./同类项目可借鉴要点清单-增补-20261117.md) §6
（P0 架构项 B5/B6/E17/D15 需真实分享页 fixture 与登录态联调，登记 backlog；P2 观察项择机）。

### 12.3 门禁实测（2026-11-17 增补轮三收尾实跑）

| 检查 | 结果 |
|---|---|
| `node --check`（主文件 / wordpress_publish.mjs） | SYNTAX_OK ×2 |
| `py_compile`（doubao_gui 5 模块） | COMPILE_OK |
| `node doubao_session_tool.mjs selftest` | 396 [OK] / 0 FAIL（19 步；静态 377 项） |
| `py -X utf8 doubao_gui/selftest.py` | 292 [OK] / 0 FAIL（步骤 1-24；静态 282 项） |
| `check_fe` / `fe_idcheck` / `fe_tabcheck` | FRONTEND_SYNTAX_OK 68,264 字符 / 151 键全解析 / TABCHECK_OK |
| `test_publish_unit` | 131 项 PASS |
| `smoke_serve` / `smoke_tenant` / `smoke_gui` / `dl_smoke` | PASS ×4 |
| `docs_truth_check` | DOCS TRUTH OK（0.1.0 / 0.1.0；mjs 12,626 行 / 759,855 B；CONSOLE_HTML 1,882 行 / 109,990 字符；docs_md 26） |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve（需真实 WP/MinIO）、test_traversal_guard（需发布配置）、Docker 实跑、exe 重打包 |

---

## 13. 增补轮四（2026-11-18，同版本 v0.1.0）· 同类项目两阶段调研与通知/保留策略落地

> 调研全记录见 [docs/同类项目可借鉴要点清单-增补-20261118.md](./同类项目可借鉴要点清单-增补-20261118.md)
> （6 组新角度 / 12 候选实测 → 6 入围 → 22 条要点；入围 ntfy / restic / MiniSearch / Cronicle / Pagefind / VESTI +
> 豆包域新项目 doubao_export / kb_export / doubao-chat-exporter / doubao-batch-delete）。
> 本节仅记落地事实与门禁口径。

### 13.1 落地清单（对应清单编号 §四）

| 项 | 内容 | 落点 |
| --- | --- | --- |
| N1 任务通知 webhook（P0） | settings `notify` 段（enabled/url/format:ntfy\|json/events:failed\|all/titlePrefix，默认关）；runTask 出口 fire-and-forget POST（10s 超时、失败仅 warn）；ntfy 三头（X-Title/X-Priority/X-Tags）+ Cronicle 风格 JSON 双格式；URL 审计/日志脱敏（query→`***`）；启用但 URL 非 http(s) → 400 + fail-closed 双闸；仅 serve 生效；08 页 4 个新 id | defaultSettingsStore / applySettingsStore / redactNotifyUrlForLog / buildNotifyPayload / notifyTaskEvent / runTask 尾部 / /api/admin/settings POST |
| N2 下载包保留策略（P0） | settings `keepDownloads`（默认 10，钳 0-200，0=不限）；packageExports/packageWorkspace 出口 pruneDownloads（按账号目录独立施策、mtime 新→旧、逐文件日志、失败不中断）；仅 serve 生效 | pruneDownloads + 两个打包函数尾部 + 08 页 admSetKeepDl |
| N3 台账多词搜索（P0） | cloudFilter 升级：空格分隔多词、词序无关、每词 ID/标题任一命中（AND）；单词行为与旧版一致；CAP 200 与签名比对保留 | CONSOLE_HTML renderCloud |
| N4 豆包协议知识库（P0，文档级） | /im/chain/single 分页协议实测细节（anchor/direction 语义、bot 探测换候选、三重去重、user_type 角色口径、50ms 限速）固化主文件爬取层注释 + 清单文档 §四-D1 | doubao_session_tool.mjs 爬取层头注 |
| N5 导出物聚合统计+软告警（P1） | EXPORTS 区头部「共 N 目录 · M 文件 · X MB」；>500MB 告警色（纯前端常量） | CONSOLE_HTML exportSummary（新 id） |
| N6 定时发布倒计时（P1） | 状态行追加相对时长（剩 N 分钟/小时/天） | CONSOLE_HTML fmtCountdown + renderSchedule |

### 13.2 selftest 新增断言（16 项，全部实跑 [OK]）

notify 默认形状 / 非法值钳制 / ntfy 负载三头 / 成功事件优先级 / JSON 负载字段 / 消息截断 / URL 脱敏 /
admin POST 非法 URL 400 / admin POST 合法值落盘回读 / changed 审计脱敏；keepDownloads 默认 / 越界钳制 /
pruneDownloads keep=10 删最旧 2 个 / keep=0 不动 / 非 zip 不动。

### 13.3 门禁实测（2026-11-18 收尾）

| 门禁 | 结果 |
| --- | --- |
| `node --check` | SYNTAX_OK |
| `node doubao_session_tool.mjs selftest` | **410 [OK] / 0 FAIL**（19 步；静态 `check(` 391 项） |
| `py -X utf8 doubao_gui/selftest.py` | 292 [OK] / 0 FAIL（Python 侧零改动回归） |
| `check_fe` / `fe_idcheck` / `fe_tabcheck` | FRONTEND_SYNTAX_OK 70,423 字符 / 157 键全解析 / TABCHECK_OK（20 项） |
| `test_publish_unit` | 131 项 PASS |
| `smoke_serve` / `smoke_tenant` / `smoke_gui` / `dl_smoke` | PASS ×4 |
| `docs_truth_check` | DOCS TRUTH OK（mjs 12,890 行 / 778,957 B；CONSOLE_HTML 1,937 行 / 113,090 字符；docs_md 28） |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve（需真实 WP/MinIO）、test_traversal_guard（需发布配置）、Docker 实跑 |

---

## 14. 增补轮七（2026-11-18 晚间维护轮，同版本 v0.1.0）· 错误分类重试 + 完整性哈希账本

> 维护循环自动化轮（MAINTENANCE-CYCLE Phase A–I 全流程）：建仓推送 GitLab（yury/doubao-session-demo，id=25）→
> 第七轮调研（[同类项目可借鉴要点清单-增补-20261118-2.md](./同类项目可借鉴要点清单-增补-20261118-2.md)）→
> Issues 巡检（新仓库为空）→ P0/P1 落地 → 门禁 → 发布。来源标注与取舍理由见清单文档 §2/§3/§4。

### 14.1 新增（双端同构）

- **B1 爬取错误分类重试（P0，来源 apify/crawlee；修复 BUGFIX 遗留 N10）**：确定性错误（HTTP 403/404/410、
  strict 策略拒绝、「无法获取:」源不可用、本地文件不存在）1 次即抛不重试，异常携带真实尝试数；
  瞻态错误退避曲线不变（默认值不动，行为兼容）。`fetch_attempts` 改记真实尝试数。
- **B2 导出完整性哈希账本（P1，来源 restic `check --read-data` 语义）**：export 钉 `file_hashes`（html+md
  sha256），verify 重算比对（不符→「内容哈希不符」挡回 exported，删除红线对被篡改导出物同样生效），
  legacy 记录 verify 就地回填。
- 工程：主文件头注修正（删除上游仓「勿直接编辑」过时说明）；新增项目级 AGENTS.md（维护参数表）。

### 14.2 门禁实测（2026-11-18 晚实跑）

| 门禁 | 结果 |
| --- | --- |
| `node --check` ×2 / `py_compile` | SYNTAX_OK / OK |
| `node doubao_session_tool.mjs selftest` | **416 [OK] / 0 FAIL**（19 步；静态 `check(` 397 项——docs_truth_check 口径） |
| `py -X utf8 doubao_gui/selftest.py` | **298 [OK] / 0 FAIL**（静态 288 项） |
| `check_fe` / `fe_idcheck` / `fe_tabcheck` | FRONTEND_SYNTAX_OK 70,423 字符 / 157 键全解析 / TABCHECK_OK（20 项） |
| `test_publish_unit` | 131 项 PASS |
| `smoke_serve` / `smoke_tenant` / `smoke_gui` / `dl_smoke` | PASS ×4 |
| `docs_truth_check` | DOCS TRUTH OK（mjs 12,953 行 / 783,333 B；CONSOLE_HTML 1,937 行 / 113,090 字符；docs_md 19） |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve（需真实 WP/MinIO）、test_traversal_guard（需发布配置）、Docker 实跑、exe 重打包 |

---

## 15. 增补轮八（2026-11-19 晚间维护轮，同版本 v0.1.0）· 定时发布状态行修复 + 时区可见性 + LICENSE

> 维护循环自动化轮。调研清单：[同类项目可借鉴要点清单-增补-20261119.md](./同类项目可借鉴要点清单-增补-20261119.md)
> （调度时区 / 文件锁两轴；来源 node-cron·croniter 时区约定、proper-lockfile 印证）。

### 15.1 修复（P0）

- **定时发布状态行 nextRunAt 取值修复**：`renderSchedule` 此前误读 `sch.nextRunAt`（接口把 nextRunAt 放响应
  顶层）→「下次发布 -」、第六轮倒计时从未实际生效。修复为四参传值（`sch, nextRunAt, tzName, tzOffset`），
  GET/POST 两调用点取 `res.data` 顶层；selftest 静态回归锚点防回归。

### 15.2 新增（P1）

- **服务器时区可见性**：`serveScheduleServerTz()`（时区名 + UTC±HH:MM）；schedule GET/POST 响应附
  `serverTz`/`serverTzOffset`；控制台状态行追加「· 服务器时区 …」（Docker 默认 UTC 语义不再含混）。
  零新 id / 零依赖。

### 15.3 工程与交付

- **LICENSE（GPLv3）落位**：AGENTS.md 参数表记载 GPL 而文件自基线起缺失，本轮体检补齐；
  `make_release.mjs` INCLUDE_FILES 收录 LICENSE（发布包随附许可证，GPL 分发要求）。

### 15.4 门禁实测（2026-11-19 晚实跑）

| 门禁 | 结果 |
| --- | --- |
| `node --check` | SYNTAX_OK |
| `node doubao_session_tool.mjs selftest` | **419 [OK] / 0 FAIL**（19 步；静态 `check(` 400 项） |
| `py -X utf8 doubao_gui/selftest.py` | **298 [OK] / 0 FAIL**（Python 侧零改动回归） |
| `check_fe` / `fe_idcheck` / `fe_tabcheck` | FRONTEND_SYNTAX_OK / 157 键全解析 / TABCHECK_OK |
| `test_publish_unit` | 131 项 PASS |
| `smoke_serve` / `smoke_tenant` / `smoke_gui` / `dl_smoke` | PASS ×4 |
| `docs_truth_check` | DOCS TRUTH OK（mjs 12,983 行 / 785,976 B；docs_md 20） |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve（需真实 WP/MinIO）、test_traversal_guard（需发布配置）、Docker 实跑、exe 重打包 |

---

## 16. 增补轮九（2026-11-20）· Docker 构建修复 + selftest 环境隔离（测试机实机验证引入）

> Docker 部署测试机（docker 29.7.2 / compose v5.5.0）首次对当前代码实机构建与运行验证。
> 验证链路：镜像构建 → 容器 healthy → 容器内 selftest 全绿 → /api/health version=0.1.0 →
> /api/auth/status 正常 + 错误口令 401。策略更新：**一切改动以测试机真实落地执行成功为推送前置条件**。

### 16.1 修复

- **Dockerfile：切快照源前先装 ca-certificates**（两步分层，CA 前置层用基础镜像源；钉版清单不变）——
  node:22-bookworm-slim 实测不含 CA，原实现 https 快照 TLS 必败（此前从未实机构建，本次首建暴露）。
- **selftest：入口隔离 DOUBAO_CONSOLE_PASSWORD**（部署容器经 .env 注入会使「口令来源」组整组测偏；
  入口摘除 +1 断言；注入对抗实测仍全绿）。

### 16.2 门禁实测（2026-11-20）

| 门禁 | 结果 |
| --- | --- |
| `node doubao_session_tool.mjs selftest` | **420 [OK] / 0 FAIL**（静态 `check(` 401 项） |
| `py -X utf8 doubao_gui/selftest.py` | 298 [OK] / 0 FAIL（Python 侧零改动） |
| check_fe / fe_idcheck / fe_tabcheck / test_publish_unit / smoke×4 / docs_truth_check | 全绿 |
| **测试机** | 镜像构建 OK · 容器 healthy · 容器内 selftest 全绿 · health version=0.1.0 · auth/status + 401 正确 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

---

## 17. 增补轮十二（2026-11-23）· Python 单机版保留策略对等（跨端一致性轴）

> 落实第十一轮已知限制。清单：[同类项目可借鉴要点清单-增补-20261123.md](./同类项目可借鉴要点清单-增补-20261123.md)。

### 17.1 新增（Python GUI）

- `setting.py` 新增 `KEEP_RAW=0` / `KEEP_DOWNLOADS=0`（默认 0=不限，与 GUI 历史行为逐字节兼容）；
  `core.py` 新增 `_prune_dir`（与 Node pruneRawDir/pruneDownloads 同构），`cmd_crawl` 后治 raw/、
  `package_exports` 后治 downloads/。语义差异如实记录：Node serve keepDownloads 默认 10，GUI 默认 0。

### 17.2 门禁实测（2026-11-23）

| 门禁 | 结果 |
| --- | --- |
| `py -X utf8 doubao_gui/selftest.py` | **301 [OK] / 0 FAIL**（静态 `check(` 291 项） |
| Node 侧零改动回归 | `node doubao_session_tool.mjs selftest` **424 [OK] / 0 FAIL**（静态 405 项） |
| check_fe / fe_idcheck 158 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 测试机 | zip 部署 + 镜像重建 + 容器内 selftest 全绿 + health version=0.1.0 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

---

## 18. 增补轮十三（2026-11-24）· 任务执行超时护栏（任务悬挂治理轴）

> 清单：[同类项目可借鉴要点清单-增补-20261124.md](./同类项目可借鉴要点清单-增补-20261124.md)。

### 18.1 新增

- `taskTimeoutMinutes`（默认 120 分钟、0=不限、钳 0–1440）+ `runTaskWithTimeout`（Promise.race 包裹 exec，
  超时改判 failed + 账号队列照常推进）——消除 CDP 任务挂死导致账号队列永久阻塞且占全局并发的最坏后果。
  08 页新增「任务超时」输入（159 键）。工程经验：selftest 中 race 的测试计时器不可 unref（事件循环排空
  提前退出进程，进程 exit 0 无 FAIL——首轮踩中已修）。

### 18.2 门禁实测（2026-11-24）

| 门禁 | 结果 |
| --- | --- |
| `node doubao_session_tool.mjs selftest` | **427 [OK] / 0 FAIL**（静态 408 项） |
| py selftest（零改动回归） | 301 [OK] / 0 FAIL |
| check_fe 71,071 字符/1,946 行 / fe_idcheck 159 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 测试机 | zip 部署 + 镜像重建 + 容器内 selftest 全绿 + health version=0.1.0 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

---

## 19. 增补轮十四（2026-11-25）· SIGTERM/SIGINT 优雅停机 + health 任务水位（优雅停机轴）

> 清单：[同类项目可借鉴要点清单-增补-20261125.md](./同类项目可借鉴要点清单-增补-20261125.md)。
> 侦查修正：entrypoint trap（term→5s→kill）与 markOrphanTasks 重启自愈均已在位；本轮补 node 侧缺口。

### 19.1 新增

- **B1**：cmdServe 注册 SIGTERM/SIGINT handler——running/queued 标 failed（原因=停机）→ flush →
  server.close → 兜底 1s 自退（unref）。此前信号走默认终止、exit 事件不保证触发、账本停留 running。
- **B2**：/api/health 新增 `tasksRunning`/`tasksQueued`（无账号维度整数计数）。

### 19.2 门禁实测（2026-11-25）

| 门禁 | 结果 |
| --- | --- |
| `node doubao_session_tool.mjs selftest` | **430 [OK] / 0 FAIL**（静态 411 项） |
| py selftest（零改动回归） | 301 [OK] / 0 FAIL |
| check_fe / fe_idcheck 159 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 本机 serve 实发 SIGTERM | 退出路径实测通过 |
| 测试机 | zip 部署 + 镜像重建 + 容器内 selftest 全绿 + health version=0.1.0 + tasksRunning 字段在位 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

---

## 20. 增补轮十五（2026-11-26）· 审计日志保留策略（资源治理轴补缺）

> 清单：[同类项目可借鉴要点清单-增补-20261126.md](./同类项目可借鉴要点清单-增补-20261126.md)。
> 历史缺口：审计轮转代（audit-*.jsonl）自 v1.0.0 撞名自增起只增不删，长期部署审计目录无限增长。

### 20.1 新增

- `auditKeep`（默认 10 份、0=不限、钳 0–50）+ `pruneAuditGenerations`（mtime 新→旧保留、
  活动 audit.jsonl 不动、轮转成功后调用）。08 页新增「审计日志保留」输入（160 键）。

### 20.2 门禁实测（2026-11-26）

| 门禁 | 结果 |
| --- | --- |
| `node doubao_session_tool.mjs selftest` | **433 [OK] / 0 FAIL**（静态 414 项） |
| py selftest（零改动回归） | 301 [OK] / 0 FAIL |
| check_fe 71,239 字符/1,950 行 / fe_idcheck 160 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 测试机 | zip 部署 + 镜像重建 + 容器内 selftest 全绿 + health version=0.1.0 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

---

## 21. 增补轮十六（2026-11-27）· 队列页运行中任务「最近活动」标记（任务可观测性轴）

> 清单：[同类项目可借鉴要点清单-增补-20261127.md](./同类项目可借鉴要点清单-增补-20261127.md)。

### 21.1 新增

- FE `fmtIdle(t)`：running 且距 `progress.updatedAt || startedAt` 超 5 分钟 → 队列页步骤列追加
  「· N 分未动 / N 时未动」（卡死可见性；服务端判定已由 R13 taskTimeout 承担，本轮补展示层）。
  零新 id / 零依赖。另：侦查否决「发布配置 fail-fast」候选轴（入口 fail0+模板已在前位）。

### 21.2 门禁实测（2026-11-27）

| 门禁 | 结果 |
| --- | --- |
| `node doubao_session_tool.mjs selftest` | **435 [OK] / 0 FAIL**（静态 416 项） |
| py selftest（零改动回归） | 301 [OK] / 0 FAIL |
| check_fe 71,798 字符/1,961 行 / fe_idcheck 160 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 测试机 | zip 部署 + 镜像重建 + 容器内 selftest 全绿 + health version=0.1.0 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

---

## 22. 增补轮十七（2026-11-28）· 通知测试推送（通知可验证性轴）

> 清单：[同类项目可借鉴要点清单-增补-20261128.md](./同类项目可借鉴要点清单-增补-20261128.md)。

### 22.1 新增

- POST /api/admin/notify-test（伞闸 + submitBlocked + await 回显 + URL 脱敏审计/错误出口）；
  08 页「发条测试通知」按钮（161 键）结果回显 admSysInfo。路由 42→43（实测口径）。
- 否决候选轴：addAccount CDP 端口查重（dupPort + allocCdpPort 已在前位）。

### 22.2 门禁实测（2026-11-28）

| 门禁 | 结果 |
| --- | --- |
| `node doubao_session_tool.mjs selftest` | **439 [OK] / 0 FAIL**（静态 420 项） |
| py selftest（零改动回归） | 301 [OK] / 0 FAIL |
| check_fe 72,412 字符/1,974 行 / fe_idcheck 161 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 测试机 | zip 部署 + 镜像重建 + 容器内 selftest 全绿 + health version=0.1.0 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

---

## 23. 增补轮十八（2026-11-29）· Python GUI 台账聚合统计与超量告警（跨端一致性轴·N5 对等）

> 清单：[同类项目可借鉴要点清单-增补-20261129.md](./同类项目可借鉴要点清单-增补-20261129.md)。

### 23.1 新增（Python GUI）

- `core.py` 纯函数 `ledger_export_summary(ws)`（os.walk 计数；目录不含 exports/ 根；缺目录全零）；
  GUI 台账 exports 区首行聚合 + 超 500MB ⚠ 告警（Node N5 同口径同文案）。selftest +3。

### 23.2 门禁实测（2026-11-29）

| 门禁 | 结果 |
| --- | --- |
| `py -X utf8 doubao_gui/selftest.py` | **304 [OK] / 0 FAIL**（静态 294 项） |
| node selftest（零改动回归） | 439 [OK] / 0 FAIL |
| check_fe / fe_idcheck 161 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 测试机 | zip 部署 + 容器内 selftest 全绿 + health version=0.1.0 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

---

## 24. 增补轮十九（2026-11-30）· 采集清单去重治理（输入治理轴）

> 清单：[同类项目可借鉴要点清单-增补-20261130.md](./同类项目可借鉴要点清单-增补-20261130.md)。

### 24.1 修复（双端）

- **B1**：`readLinks` / `dedup.read_links` 源头去重（保留首次出现顺序）——手工编辑清单的整行重复
  不再导致 crawl 二次迭代。
- **B2**：`cmdCrawl`/`cmd_crawl` 循环 `seenSids` 集合，同 sid 只跑一次，汇总行「重复条目 N」——
  覆盖同一会话不同写法链接（query 变体）的整行去重盲区。

### 24.2 门禁实测（2026-11-30）

| 门禁 | 结果 |
| --- | --- |
| `node doubao_session_tool.mjs selftest` | **441 [OK] / 0 FAIL**（静态 422 项） |
| `py -X utf8 doubao_gui/selftest.py` | **306 [OK] / 0 FAIL**（静态 296 项） |
| check_fe / fe_idcheck 161 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 测试机 | zip 部署 + 容器内 selftest 全绿 + health version=0.1.0 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

---

## 25. 增补轮二十（2026-12-01）· sync_state 损坏容错对齐（状态文件容错一致性轴）

> 清单：[同类项目可借鉴要点清单-增补-20261201.md](./同类项目可借鉴要点清单-增补-20261201.md)。

### 25.1 修复

- **B1**：Node `loadSyncState` 对齐「损坏 ≠ 不存在」 doctrine——解析失败/结构不对 → 留档
  `sync_state.json.corrupt-<ts>` + warn + 回退 0（此前静默回退，游标重置无迹可寻且损坏文件被
  下次 save 覆盖）。至此五类状态文件（manifest/cloud/batch/registry/sync）容错策略完全一致。
- **B2**：Python `load_sync_state`（走 `Workspace.load_json`，早已正确）补 selftest 防回归断言。

### 25.2 门禁实测（2026-12-01）

| 门禁 | 结果 |
| --- | --- |
| `node doubao_session_tool.mjs selftest` | **444 [OK] / 0 FAIL**（静态 425 项） |
| `py -X utf8 doubao_gui/selftest.py` | **307 [OK] / 0 FAIL**（静态 297 项） |
| check_fe / fe_idcheck 161 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 测试机 | zip 部署 + 容器内 selftest 全绿 + health version=0.1.0 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

## 26. 增补轮二十一（2026-12-02）· 设置白名单漂移防护

> 清单：[同类项目可借鉴要点清单-增补-20261202.md](./同类项目可借鉴要点清单-增补-20261202.md)。

### 26.1 新增（fail-loud 断言，无产品行为变更）

- **B1**：数值型设置的新增此前要手工改三处——`defaultSettingsStore()` 缺省键、admin POST
  白名单数组、08 页 FE 保存体 `parseInt` 写入——无测试守护漏接线，漏一处即「UI 改了不生效 /
  API 400」且静默。`cmdSelftest` 新增 3 条断言把静默失败前移到测试期：
  ① `defaultSettingsStore()` 全部数值键（除钉死常量 `version`）必须都在 admin POST 白名单；
  ② 白名单每个键必须在 FE 保存体有 `<key>: parseInt` 写入；③ 跑 `help` 捕获 stdout 断言覆盖
  `KNOWN_COMMANDS` 全 17 项（usage 手写清单防漂移）。

### 26.2 门禁实测（2026-12-02）

| 门禁 | 结果 |
| --- | --- |
| `node doubao_session_tool.mjs selftest` | **447 [OK] / 0 FAIL**（静态 428 项，+3 设置白名单） |
| `py -X utf8 doubao_gui/selftest.py` | **307 [OK] / 0 FAIL**（静态 297 项；本轮无 Python 改动，全量复跑确认无回归） |
| check_fe（72,412 字符 / 1,974 行）/ fe_idcheck 161 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check | 全绿 |
| 测试机 | zip 部署 + 容器内 selftest 全绿 + health version=0.1.0 |
| 未实跑（如实） | test_publish_e2e ×2 / smoke_publish_serve / test_traversal_guard / exe 重打包 |

## 27. 增补轮22（2026-11-28）· 发布包的同名替换

写入失败和重命名失败的回归均验证旧 ZIP 摘要一致；四个并发打包进程退出后，最终包 CRC、中文文件名和全部成员内容校验通过。容器启动配置摘要在 noVNC 口令有值和空值两种情况下均只输出设置状态。

本机实跑 Node 447 项（静态 428）、Python 307 项（静态 297）、发布单测 131 项。前端脚本 72,412 字符、模板 1,974 行，161 个 ID 均能解析。页签检查输出 TABCHECK_OK 后触发已知 Windows libuv 退出断言。服务、租户、GUI、下载冒烟和文档门禁均通过。

## 28. 增补轮23（2026-11-29）· 可复现的发布 ZIP 时间戳

源文件时间和打包机时区都可能改变 ZIP 摘要。发布脚本支持从显式传入的 `SOURCE_DATE_EPOCH` 计算一组 UTC 时间，供本地头和中央目录共用。未设置时保留各文件原有的本地时间。回退到原打包方式只需取消该环境变量。

专项实测覆盖 88 个成员，核对了跨时区、跨修改时间的完整包摘要、文件字节、CRC、中文路径、奇数秒取整与 DOS 两端时间。6 类非法值均在替换前退出，旧包完整。本机 Node 447 项、Python 307 项、发布单测 131 项、租户 35 项、GUI 22 项和下载 9 项通过。前端语法、ID、页签、服务及 SSE 和文档门禁通过；Windows 页签检查在输出 TABCHECK_OK 后触发已知退出断言。

## 29. 增补轮24（2026-11-30）· 发布包内容与传输校验

独立读取器验证了两棵目录中 7 个环境配置样例均被排除，4 个合法近似名或普通文件以及根部署模板均随包交付。相同输入和固定时间下，新增摘要输出保持 ZIP 编码结果逐字节一致。落盘文件的 SHA-256 和原有两项 MD5 均与打包输出相符。

本机 Node 447 项、Python 307 项、发布单测 131 项全部通过。前端语法、161 个 ID、页签成功标记、服务与 SSE、租户 35 项、GUI 22 项、下载 9 项及文档门禁通过。Windows 页签检查输出成功标记后触发已知 libuv 退出断言。

## 30. 增补轮25（2026-12-03）· 发布 ZIP 的 CRC-32 计算

在 Windows / Node 24.16.0 上固定时间戳与输入，对含 89 个成员、2,935,415 字节的 ZIP 各预热一次，再交错运行新旧打包命令各 13 次。计时含 Node 启动、文件读写和替换。完整命令耗时中位数从 401.380 ms 降至 288.663 ms。

增加空文件、标准 CRC 样本及中文名二进制文件后，独立读取器核对了全部 92 个成员。原版、原生实现及模拟缺少原生接口时生成的 ZIP 逐字节相同。本机 Node 447 项、Python 307 项、发布单测 131 项、租户 35 项、GUI 22 项和下载 9 项通过。前端语法、161 个 ID、页签、服务与 SSE 及文档门禁通过。兼容分支在 Node 24 上模拟验证。

## 31. 增补轮28（2026-12-06）· 便携清单、第三方声明与队列时间分解

- **B1 便携清单**：Node 导出包/工作区包与 Python 导出包加入路径、大小、SHA-256、会话 ID、标题、导出时间；工作区包使用 `portable-manifest.json` 避免覆盖状态账本。清单只白名单序列化，不含分享 token、Cookie、URL 或发布配置。
- **B2 第三方声明**：新增 `third_party/manifest.json`、Debian 版权快照与 websocket-client 许可证；发布期由零依赖生成器输出 `THIRD_PARTY_NOTICES.txt` 和 SPDX 2.3 SBOM，范围如实标为直接依赖级（12 组件）。发布包同时生成覆盖全部其它条目的 `FILE-MANIFEST.json`。
- **B3 队列时间分解**：API 只派生 `queueWaitMs` / `runMs`，不迁移历史任务文件；按账号完整任务集计算最近 60 分钟吞吐与积压清空 ETA，无样本显示“样本不足”。前端拆为入队时间、排队等待、执行时长三列。

本机 Node 455 项、Python 310 项、发布单测 131 项通过；前端语法、161 个 ID、页签、服务/SSE、租户、GUI 与下载冒烟通过。发布 ZIP 构建成功，包含 106 个条目；第三方生成器与文档门禁校验通过。

## 32. 增补轮29（2026-12-09）· ZIP 隔离恢复验证与构建来源

- **B1 隔离恢复验证**：新增 `verify-package [--deep]`，Node 与 Python 对等支持 store/deflate、非加密、无 data descriptor ZIP；校验精确成员集合、CRC、SHA-256、大小、路径安全、重复/别名碰撞与资源上限。`--deep` 仅把已验证字节写入系统临时目录，复用 `cmdVerify` / `cmd_verify` 恢复导出或工作区，`finally` 清理。发布包仅支持 shallow。
- **B2 损坏 profile 恢复暂缓**：自动隔离涉及真实登录态、Windows singleton 与文件锁，现有收尸顺序先于失败分类；通用维护轮不做高风险自动改名，待专用真实 Chrome 故障注入。
- **B3 构建来源**：发布 ZIP 新增确定性 `BUILD-INFO.json`，记录工具版本、source commit/dirty、`SOURCE_DATE_EPOCH` 与固定构建命令；不引入签名框架或新依赖。

本机 Node 459 项、Python 313 项、发布单测 131 项通过；前端、HTTP、租户、GUI、下载冒烟通过。发布 ZIP 包含 108 个条目，Node/Python 对发布包 shallow 验证通过。
