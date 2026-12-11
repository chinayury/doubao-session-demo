# CHANGELOG

> 所有变更遵循 [语义化版本](https://semver.org/lang/zh-CN/)。本版本号**锁定 v0.1.0**，后续优化按「同版本增补」
> 追加条目（TOOL_VERSION 不变），门禁数字以实跑为准、不手写死数。

---

## [Unreleased]

> 同版本增补区：后续增补在此追加条目，不递增版本号。

### 增补轮30（2026-12-11）· 仓库呈现与发布资产优化

- 重写 README 顶部价值主张、30 秒体验与目录，补充控制台、流水线、队列、Python GUI 截图及动态 GIF；修正文档数量与前端 ID 数量。
- 新增 `CONTRIBUTING.md`、`ROADMAP.md`、`FAQ.md` 与 Issue/PR 模板，完善社区协作入口。
- 完善 GitHub Description 与 Topics；新增社交预览图、源码 ZIP 与校验文件，发布 ZIP 共 119 个条目。Windows EXE 因本机 PyInstaller 基础库分析阻塞暂未发布，已在 README 如实说明。
- 经用户确认新增 `v0.1.0-main` 标签指向当前 `main`，既有 `v0.1.0` 标签保持不动。

### 增补轮29（2026-12-09）· ZIP 隔离恢复验证与构建来源凭据

- 新增 `verify-package [--deep]`：严格校验 ZIP 结构、精确成员集合、CRC-32、SHA-256、大小、路径安全与资源上限；`--deep` 在隔离临时目录恢复导出/工作区并复用现有验证逻辑，结果写 `verification.json`。Python CLI 对等支持。
- 发布 ZIP 新增确定性 `BUILD-INFO.json`，记录工具版本、可获取的 source commit/dirty、`SOURCE_DATE_EPOCH` 与固定构建命令；不引入签名框架或新依赖。
- 损坏 Chrome profile 自动隔离涉及真实登录态、Windows 文件锁与误杀风险，本轮暂缓，待专用故障注入迭代。
- 本机 Node 459 项、Python 313 项、发布单测 131 项及前端/HTTP/租户/GUI/下载冒烟通过；发布 ZIP 108 个条目，Node/Python 对发布包 shallow 验证通过。

### 增补轮28（2026-12-06）· 便携清单、第三方声明与队列时间分解

- 导出 ZIP 新增根 `manifest.json`，工作区 ZIP 新增 `portable-manifest.json`，记录相对路径、大小、SHA-256、会话 ID、标题与导出时间；不改状态账本布局，不序列化分享 token、Cookie 或发布配置。Python 导出包同步对等。
- 发布 ZIP 新增 `FILE-MANIFEST.json`、`THIRD_PARTY_NOTICES.txt` 与 `sbom.spdx.json`；第三方声明为直接依赖级，覆盖 12 个组件并随包分发 Debian 版权快照与 websocket-client 许可证，不冒充完整镜像 SBOM。
- 队列页新增排队等待、执行时长与最近 60 分钟吞吐的积压清空 ETA；无样本显示“样本不足”，旧任务字段保持兼容。
- 本机 Node 455 项、Python 310 项、发布单测 131 项及前端/HTTP/租户/GUI/下载冒烟通过；发布 ZIP 构建与 SHA-256 输出通过。

### 增补轮27（2026-12-06）· README 底部新增「许可与信息」章节

- README 最底部新增「许可与信息」章节，集中列出开发者、版权、官网、许可证与 SPDX 标识，并补充 AGPL-3.0-or-later 面向网络服务（SaaS、Web、API）的源代码提供义务说明，与根目录 LICENSE 保持一致。

### 增补轮26（2026-12-03）· 迁移 GitHub 并更新为 AGPL-3.0-or-later

- 项目唯一托管仓库迁移为 `chinayury/doubao-session-demo`，原 GitLab / Gitee 不再用于项目推送、Issue 巡检与发布；定时维护调整为每天 23:00。
- 根目录 `LICENSE` 替换为 GNU Affero General Public License v3.0 or later 正式文本，README 与项目约定同步开发者、版权、官网、许可证及网络服务源代码提供义务。
- 版本号继续锁定 v0.1.0，不创建或移动 Tag；历史调研文档中的第三方平台记录作为历史事实保留。
- 本机 Node/Python 自测、前端检查、发布单测、HTTP/租户/GUI/下载冒烟及文档事实门禁均通过；发布 ZIP 构建与 SHA-256 输出通过，22 个历史提交的凭据扫描无命中。

### 增补轮25（2026-12-03）· 加快发布 ZIP 的 CRC-32 计算

- 发布打包器优先使用 Node 内置的 CRC-32，缺少该接口的运行时继续使用原算法。Windows / Node 24.16.0 的 89 文件基准中，各打包 13 次，完整命令耗时中位数减少 28.1%。
- 固定相同输入和时间后，原版、原生和兼容路径的 ZIP 逐字节相同。独立读取器核对全部 92 个测试成员。本机 Node 自测 447 项、Python 自测 307 项、发布单测 131 项通过。

### 增补轮24（2026-11-30）· 发布 ZIP 排除本地环境配置并输出 SHA-256

- 从工作目录打包时，跳过 `docs/` 和 `doubao_gui/` 任意层级名为 `.env` 或以 `.env.` 开头的文件和目录。根部署模板 `.env.sample` 继续随包交付。
- 打包成功后输出整个 ZIP 的 SHA-256。部署指南增加解压前的校验命令，原有 MD5 字段保留。
- 独立读取器核对了 7 个应排除样例和 4 个应保留对照，两个 MD5 与新增 SHA-256 均匹配。本机 Node 447、Python 307、发布单测 131 项通过。

### 增补轮23（2026-11-29）· 支持按指定时间重建相同发布包

- 发布脚本读取可选的 `SOURCE_DATE_EPOCH`。输入文件名和内容相同时，在不同时区、不同文件修改时间的检出目录中可以生成逐字节相同的 ZIP。日常打包仍保留各文件的本地修改时间。
- 独立读取器逐项核验 88 个 ZIP 成员，跨时区摘要一致，6 类非法时间输入均保留旧包。本机 Node 自测 447 项、Python 自测 307 项、发布单测 131 项通过。

### 增补轮22（2026-11-28）· 同名发布包原子替换与启动日志脱敏

- 重新打包时先写完并关闭同目录的临时文件，再替换正式 ZIP。磁盘写入或替换失败时，上一份完整包仍可用于部署。
- 容器启动配置摘要仅显示 noVNC 口令的设置状态。修正临时文件和本地配置的忽略规则，清理部署注释及自测样例中的环境标识。
- 本机自测 Node 447 项、Python 307 项、发布单测 131 项通过。两类 ZIP 故障注入均保留旧包；四个进程并发打包后，CRC、中文文件名及成员内容核验通过。

### 增补轮二十一（2026-12-02）· 设置白名单漂移防护

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261202.md](./docs/同类项目可借鉴要点清单-增补-20261202.md)。
> 门禁实测（2026-12-02）：`node doubao_session_tool.mjs selftest` **447 [OK] / 0 FAIL**（19 步；静态
> `check(` 428 项——docs_truth_check 口径，含设置白名单 3 项断言）；`py -X utf8 doubao_gui/selftest.py`
> **307 [OK] / 0 FAIL**（静态 `check(` 297 项，本轮无 Python 改动、全量复跑确认无回归）；
> `check_fe.mjs` FRONTEND_SYNTAX_OK（72,412 字符 / 1,974 行）；`fe_idcheck` 161 键 /
> `fe_tabcheck` TABCHECK_OK / `test_publish_unit` 131 项 / smoke×4 / docs_truth_check 全绿。

- **feat: 设置白名单漂移防护（服务端 + UI 双闸 + CLI usage 锁定）**：数值型设置的新增要手工改三处
  （`defaultSettingsStore()` 缺省键 / admin POST 白名单数组 / 08 页 FE 保存体 `parseInt` 写入），
  此前无任何测试守护漏接线——漏一处表现为「UI 改了不生效」或「API 400」且静默无告警。
  `cmdSelftest` 新增 3 条 fail-loud 断言：①`defaultSettingsStore()` 全部数值键（除钉死常量
  `version`）必须都在 admin POST 白名单（服务端防漏接线）；②白名单每个键必须在 FE 保存体有
  `<key>: parseInt` 写入（UI 防漏接线）；③跑 `help` 捕获 stdout 断言覆盖 `KNOWN_COMMANDS`
  全 17 项（usage 手写清单防漂移）。无产品行为变更。

### 增补轮二十（2026-12-01）· sync_state 损坏容错对齐（状态文件容错一致性轴）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261201.md](./docs/同类项目可借鉴要点清单-增补-20261201.md)。
> 门禁实测（2026-12-01）：`node doubao_session_tool.mjs selftest` **444 [OK] / 0 FAIL**（19 步；静态
> `check(` 425 项——docs_truth_check 口径，含 sync 容错 3 项断言）；`py -X utf8 doubao_gui/selftest.py`
> **307 [OK] / 0 FAIL**（静态 `check(` 297 项，含 sync 容错 1 项防回归断言）；`check_fe.mjs`
> FRONTEND_SYNTAX_OK（72,412 字符 / 1,974 行）；`fe_idcheck` 161 键 / `fe_tabcheck` TABCHECK_OK /
> `test_publish_unit` 131 项 / smoke×4 / docs_truth_check 全绿。

#### 修复（Node）

- **B1 `loadSyncState` 损坏留档对齐（P2）**：此前 sync_state.json 损坏时**静默回退 0**——游标无故
  重置且无迹可寻（用户看不到为何全量重枚举），原损坏文件还会被下一次 save 静默覆盖。现与
  `loadBatchState`/`loadJson` 同构：解析失败或结构不对（数组/标量）→ 改名
  `sync_state.json.corrupt-<ts>` + warn + 回退 0；留档失败仅 warn 不抛错（游标非业务数据，
  不阻断 collect 主路径）。至此 manifest/cloud/batch/registry/sync 五类状态文件容错策略完全一致。
- **B2 Python 防回归断言（P1）**：Python `load_sync_state` 走 `Workspace.load_json`，损坏留档
  早已正确——补 selftest 断言锁定，防未来重构回退。

### 增补轮十九（2026-11-30）· 采集清单去重治理（输入治理轴）
### 增补轮十九（2026-11-30）· 采集清单去重治理（输入治理轴）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261130.md](./docs/同类项目可借鉴要点清单-增补-20261130.md)
> （另否决两条已在前位的候选轴：Dockerfile HEALTHCHECK、publish --id 未命中提示）。
> 门禁实测（2026-11-30）：`node doubao_session_tool.mjs selftest` **441 [OK] / 0 FAIL**（19 步；静态
> `check(` 422 项——docs_truth_check 口径，含清单去重 2 项断言）；`py -X utf8 doubao_gui/selftest.py`
> **306 [OK] / 0 FAIL**（静态 `check(` 296 项，含清单去重 2 项断言）；`check_fe.mjs` FRONTEND_SYNTAX_OK
> （72,412 字符 / 1,974 行）；`fe_idcheck` 161 键 / `fe_tabcheck` TABCHECK_OK / `test_publish_unit`
> 131 项 / smoke×4 / docs_truth_check 全绿。

#### 修复（Node + Python GUI）

- **B1 清单读取源头去重（P2）**：`readLinks` / `dedup.read_links` 此前只剔空行/注释，不去整行重复——
  手工编辑的 links.txt 重复行导致 crawl 二次迭代、collect 基准虚高。现按「保留首次出现顺序」去重（双端）。
- **B2 crawl 按会话 ID 去重 + 显式计数（P2）**：整行去重去不掉「同一会话不同写法」的链接
  （如 `?from=share` 变体，`extractSessionId` 归一后同 sid）。`cmdCrawl`/`cmd_crawl` 循环内
  `seenSids` 集合，同 sid 只跑一次，汇总行追加「重复条目 N（同会话只跑一次）」——与 collect 侧
  「比对基准是会话 ID 而非链接原文」的既有口径三处一致。

### 增补轮十八（2026-11-29）· Python GUI 台账聚合统计与超量告警（跨端一致性轴·N5 对等）
### 增补轮十八（2026-11-29）· Python GUI 台账聚合统计与超量告警（跨端一致性轴·N5 对等）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261129.md](./docs/同类项目可借鉴要点清单-增补-20261129.md)。
> 门禁实测（2026-11-29）：`py -X utf8 doubao_gui/selftest.py` **304 [OK] / 0 FAIL**（静态 `check(`
> 294 项——docs_truth_check 口径，含台账聚合 3 项断言）；Node 侧零改动回归
> `node doubao_session_tool.mjs selftest` **439 [OK] / 0 FAIL**（静态 420 项）；`check_fe.mjs`
> FRONTEND_SYNTAX_OK（72,412 字符 / 1,974 行）；`fe_idcheck` 161 键 / `fe_tabcheck` TABCHECK_OK /
> `test_publish_unit` 131 项 / smoke×4 / docs_truth_check 全绿。

#### 新增（Python GUI）

- **B1 台账聚合统计 + 超 500MB 软告警（P1，N5 对等，借鉴 VESTI 存储护栏）**：`core.py` 纯函数
  `ledger_export_summary(ws)`（目录数不含 exports/ 根自身；目录不存在返回全零）；GUI ③数据台账
  exports 区首行「共 N 目录 · M 文件 · X.X MB」，超 524288000 字节追加「⚠ 导出物已超过 500MB，
  建议整包下载后清理工作区导出目录」（与 Node 控制台 N5 同口径同文案）。selftest +3 断言。

### 增补轮十七（2026-11-28）· 通知测试推送（通知可验证性轴）
### 增补轮十七（2026-11-28）· 通知测试推送（通知可验证性轴）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261128.md](./docs/同类项目可借鉴要点清单-增补-20261128.md)
> （ntfy「发测试消息」/ Healthchecks ping 验证流；另否决一条已在前位的候选轴——addAccount CDP 端口查重）。
> 门禁实测（2026-11-28）：`node doubao_session_tool.mjs selftest` **439 [OK] / 0 FAIL**（19 步；静态
> `check(` 420 项——docs_truth_check 口径，含通知测试 4 项断言）；Python 侧零改动回归 **301 [OK] / 0 FAIL**；
> `check_fe.mjs` FRONTEND_SYNTAX_OK（72,412 字符 / 1,974 行）；`fe_idcheck` **161** 键全解析（+1
> admSetNotifyTestBtn）；`fe_tabcheck` TABCHECK_OK；`test_publish_unit` 131 项；smoke×4 / docs_truth_check 全绿。
> 路由口径：`/api/admin/notify-test` 落伞路由内（自动带管理员闸），路径判定分支 34→35、**总路由 42→43**。

#### 新增（Node + FE）

- **B1 通知测试推送（P1，借鉴 ntfy「发测试消息」/ Healthchecks ping 验证流）**：POST
  `/api/admin/notify-test`（伞路由白名单闸 + serveSubmitBlocked）——合成 `manual-test` 任务构负载、
  **await 发送结果回显**（10s 超时；与任务事件 fire-and-forget 分工：测试要立刻知道成败）；URL 脱敏进
  审计与错误出口；端点非 2xx → 502 + HTTP 状态、网络失败 → 502 + 脱敏错误；enabled=false 亦允许测试
  （先测通再启用）。08 页「发条测试通知」按钮（`admSetNotifyTestBtn`），结果回显 admSysInfo。
  此前配错 URL 要等下一次真实任务失败才发现。

### 增补轮十六（2026-11-27）· 队列页运行中任务「最近活动」标记（任务可观测性轴）
### 增补轮十六（2026-11-27）· 队列页运行中任务「最近活动」标记（任务可观测性轴）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261127.md](./docs/同类项目可借鉴要点清单-增补-20261127.md)
> （BullMQ stalled / Cronicle 最近活动列语义；另否决一条已在前位的候选轴——发布配置 fail-fast）。
> 门禁实测（2026-11-27）：`node doubao_session_tool.mjs selftest` **435 [OK] / 0 FAIL**（19 步；静态
> `check(` 416 项——docs_truth_check 口径，含任务活动 2 项断言）；Python 侧零改动回归 **301 [OK] / 0 FAIL**；
> `check_fe.mjs` FRONTEND_SYNTAX_OK（71,798 字符 / 1,961 行）；`fe_idcheck` 160 键 / `fe_tabcheck`
> TABCHECK_OK / `test_publish_unit` 131 项 / smoke×4 / docs_truth_check 全绿。

#### 新增（Node FE）

- **B1 队列页「N 分未动」标记（P2，借鉴 BullMQ stalled / Cronicle 最近活动列）**：`progress.updatedAt`
  序列化链路已有，缺展示——长枚举/网络悬挂时不发 step，陈旧步骤无法区分「在跑」与「卡死」（R13 超时
  护栏 120 分钟窗口内不可见）。FE `fmtIdle(t)`：running 且距最近活动超 5 分钟 → 步骤列追加
  「· N 分未动 / N 时未动」；纯 textContent、零新 id。selftest +2 断言。

### 增补轮十五（2026-11-26）· 审计日志保留策略（资源治理轴补缺）
### 增补轮十五（2026-11-26）· 审计日志保留策略（资源治理轴补缺）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261126.md](./docs/同类项目可借鉴要点清单-增补-20261126.md)。
> 门禁实测（2026-11-26）：`node doubao_session_tool.mjs selftest` **433 [OK] / 0 FAIL**（19 步；静态
> `check(` 414 项——docs_truth_check 口径，含审计保留 4 项断言）；Python 侧零改动回归 **301 [OK] / 0 FAIL**；
> `check_fe.mjs` FRONTEND_SYNTAX_OK（71,239 字符 / 1,950 行）；`fe_idcheck` **160** 键全解析（+1 admSetAuditKeep）；
> `fe_tabcheck` TABCHECK_OK（20 项）；`test_publish_unit` 131 项；smoke×4 / docs_truth_check 全绿。

#### 新增（Node）

- **B1 审计日志保留策略 `auditKeep`（P1，与 pruneRawDir/pruneDownloads 同构）**：settings 新增
  `auditKeep`（默认 **10 份**轮转代、0=不限；钳 0–50）。历史缺口：轮转名带时分秒+撞名自增后
  只增不删（v1.0.0 修的是同日覆盖丢失，保留份数治理一直缺失），长期部署审计目录无限增长。
  `pruneAuditGenerations` 按 mtime 新→旧保留、活动 `audit.jsonl` 一律不动，轮转成功后调用；
  08 系统管理页新增「审计日志保留」输入（`admSetAuditKeep`）。

### 增补轮十四（2026-11-25）· SIGTERM/SIGINT 优雅停机 + health 任务水位（优雅停机轴）
### 增补轮十四（2026-11-25）· SIGTERM/SIGINT 优雅停机 + health 任务水位（优雅停机轴）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261125.md](./docs/同类项目可借鉴要点清单-增补-20261125.md)。
> 侦查修正（如实）：entrypoint trap 收尸与 markOrphanTasks 重启自愈均已在位，本轮补 node 侧信号记账
> 与可观测性两个小缺口。门禁实测（2026-11-25）：`node doubao_session_tool.mjs selftest`
> **430 [OK] / 0 FAIL**（19 步；静态 `check(` 411 项——docs_truth_check 口径，含优雅停机 1 项静态锚点 +
> health 水位 2 项断言）；Python 侧零改动回归 **301 [OK] / 0 FAIL**；`check_fe.mjs` FRONTEND_SYNTAX_OK
> （71,071 字符 / 1,946 行）；`fe_idcheck` 159 键 / `fe_tabcheck` TABCHECK_OK / `test_publish_unit`
> 131 项 / smoke×4 / docs_truth_check 全绿；本机 serve 实发 SIGTERM 退出路径实测通过。

#### 新增（Node）

- **B1 SIGTERM/SIGINT 优雅停机（P1）**：cmdServe 注册信号 handler——收到信号先把 running/queued 任务
  标 failed（原因=`收到 <SIG>，服务停机，任务中断`）并 flush 账本，再 `server.close` + 兜底 1s 自退
  （unref 计时器防挂着连接不退）；与 docker stop（SIGTERM→宽限后 KILL）及 entrypoint trap 5s 宽限配合。
  此前无 handler 时信号走默认终止、`process.on("exit")` 不保证触发，磁盘账本停留 running。
- **B2 health 任务水位（P2）**：`/api/health` 响应新增 `tasksRunning`/`tasksQueued` 整数计数
  （无账号维度，免鉴权端点克制原则不破）——编排/运维可观察停机前排空进度。

### 增补轮十三（2026-11-24）· 任务执行超时护栏（任务悬挂治理轴）
### 增补轮十三（2026-11-24）· 任务执行超时护栏（任务悬挂治理轴）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261124.md](./docs/同类项目可借鉴要点清单-增补-20261124.md)
> （BullMQ jobTimeout / Cronicle maxRuntime 语义模板；serve 队列 vs batch 租约护栏对照自检）。
> 门禁实测（2026-11-24）：`node doubao_session_tool.mjs selftest` **427 [OK] / 0 FAIL**（19 步；静态
> `check(` 408 项——docs_truth_check 口径，含任务超时 4 项断言）；Python 侧零改动回归 **301 [OK] / 0 FAIL**；
> `check_fe.mjs` FRONTEND_SYNTAX_OK（71,071 字符 / 1,946 行）；`fe_idcheck` **159** 键全解析（+1 admSetTaskTo）；
> `fe_tabcheck` TABCHECK_OK（20 项）；`test_publish_unit` 131 项；smoke×4 / docs_truth_check 全绿。

#### 新增（Node）

- **B1 单任务执行超时护栏 `taskTimeoutMinutes`（P1，借鉴 BullMQ/Cronicle 单任务上限语义）**：
  settings 新增 `taskTimeoutMinutes`（默认 **120 分钟**、0=不限=历史行为；钳 0–1440）；
  `runTaskWithTimeout` 以 `Promise.race` 包裹任务 exec，超时改判 failed（错误消息含护栏标识）+
  `rt.runningTaskId` 正常释放 + 账号队列照常推进 + 通知照发——消除「CDP 任务挂死 → 该账号队列
  永久阻塞且占住全局并发」的最坏后果。08 系统管理页新增「任务超时」输入（`admSetTaskTo`）。

### 增补轮十二（2026-11-23）· Python 单机版保留策略对等（跨端一致性轴）
### 增补轮十二（2026-11-23）· Python 单机版保留策略对等（跨端一致性轴）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261123.md](./docs/同类项目可借鉴要点清单-增补-20261123.md)。
> 门禁实测（2026-11-23）：`py -X utf8 doubao_gui/selftest.py` **301 [OK] / 0 FAIL**（静态 `check(` 291 项
> ——docs_truth_check 口径，含保留策略 3 项断言：默认值 / 删旧留新非 html 不动 / 0=不动）；
> Node 侧本轮零改动回归：`node doubao_session_tool.mjs selftest` **424 [OK] / 0 FAIL**（静态 405 项）；
> `fe_idcheck` 158 键 / `fe_tabcheck` TABCHECK_OK / `test_publish_unit` 131 项 / smoke×4 / docs_truth_check 全绿。

#### 新增（Python GUI）

- **B1 Python 侧目录保留策略对等（P1，与 Node pruneRawDir/pruneDownloads 同构）**：`setting.py` 新增
  `KEEP_RAW=0` / `KEEP_DOWNLOADS=0`（默认 **0=不限**，与 GUI 历史行为逐字节兼容）；`core.py` 新增
  `_prune_dir`（mtime 新→旧保留、不匹配文件一律不动），`cmd_crawl` 落盘后治 `raw/`、
  `package_exports` 写盘后治 `downloads/`。语义差异如实记录：Node serve 端 keepDownloads 默认 10、
  Python GUI 端两者默认 0（GUI 历史从未治理，保持兼容）；GUI 不读 serve 的 settings.json（租户面配置），
  治理量经 `doubao_gui/setting.py` 常量调整。

### 增补轮十一（2026-11-22）· 爬取原文保留策略 + compose 日志轮转（资源治理轴）

> 调研与落地对照见 [docs/同类项目可借鉴要点清单-增补-20261122.md](./docs/同类项目可借鉴要点清单-增补-20261122.md)。
> 门禁实测（2026-11-22）：`node doubao_session_tool.mjs selftest` **424 [OK] / 0 FAIL**（19 步；静态 `check(`
> 405 项——docs_truth_check 口径，含 keepRaw 4 项断言：默认 0 兼容 / 钳 500 / prune 删旧留新 / 0=不动）；
> `py -X utf8 doubao_gui/selftest.py` **298 [OK] / 0 FAIL**（Python 侧零改动回归）；`check_fe.mjs`
> FRONTEND_SYNTAX_OK（70,875 字符 / 1,942 行）；`fe_idcheck` **158** 键全解析（+1 admSetKeepRaw）；
> `fe_tabcheck` TABCHECK_OK（20 项）；`test_publish_unit` 131 项；smoke×4 / docs_truth_check 全绿。

#### 新增（Node + compose）

- **B1 爬取原文保留策略 `keepRaw`（P1，借鉴 restic forget --keep-last，与 keepDownloads 同构）**：
  settings 新增 `keepRaw`（默认 **0=不限**——与历史行为逐字节兼容；钳 0–500），`cmdCrawl` 落盘后按账号
  rawDir 独立施策（mtime 新→旧保留 N 个，非 .html 一律不动），仅 serve 模式生效（CLI 不治理）。
  08 系统管理页新增「爬取原文保留」输入（`admSetKeepRaw`，157→158 键）。
- **B2 compose 日志轮转（P1）**：`docker-compose.yml` 新增 `logging: json-file max-size=10m max-file=3`
  （json-file 默认无上限，长期运行 docker logs 无限增长；审计/任务台账落盘 /data 不受影响）。

### 增补轮十（2026-11-21）· 部署面实机全验证（印证轮，无代码改动）

> Docker 部署测试机对部署面做全链路实机验证（entrypoint / 进程栈 / 健康检查 / 鉴权 / noVNC 绑定），
> 并对照 noVNC/websockify 安全实践（websockify #497、noVNC 官方、VNC.com 2026 指南）——推荐实践
> 全部已有等价实现。**无代码改动、无发布物更新**；验证记录与印证结论见
> [docs/同类项目可借鉴要点清单-增补-20261121.md](./docs/同类项目可借鉴要点清单-增补-20261121.md)。
> 要点：`network_mode: host` 下 noVNC 实测绑定 `127.0.0.1:6080`（宿主机回环），局域网按 S1 设计不可达；
> 运行镜像只含两个 .mjs（by design），容器内门禁口径 = selftest + 健康检查。

### 增补轮九（2026-11-20）· Docker 构建修复 + selftest 环境隔离（测试机实机验证引入）

> 本轮在 Docker 部署测试机（docker 29.7.2 / compose v5.5.0）对当前代码做首次**实机构建与运行验证**，
> 随验证发现并修复两个此前从未暴露的问题。验证链路：镜像构建成功 → 容器 healthy → 容器内
> `node doubao_session_tool.mjs selftest` 全绿 → `/api/health` 返回 version 0.1.0 → `/api/auth/status`
> 正常、错误口令登录 401。本机门禁 13 项同步复跑全绿。
> 门禁实测（2026-11-20）：`node doubao_session_tool.mjs selftest` **420 [OK] / 0 FAIL**（19 步；
> 静态 `check(` 401 项）；`py -X utf8 doubao_gui/selftest.py` **298 [OK] / 0 FAIL**（Python 侧零改动）；
> 其余 check_fe / fe_idcheck 157 / fe_tabcheck / test_publish_unit 131 / smoke×4 / docs_truth_check 全绿。
> 未实跑项（如实）：test_publish_e2e ×2、smoke_publish_serve、test_traversal_guard、PyInstaller 重打包。

#### 修复（Dockerfile）

- **切换 apt 快照源前先安装 ca-certificates**：原实现先清空基础镜像全部 apt 源再上
  snapshot.debian.org 的 https 源——而 `node:22-bookworm-slim` **实测不含 ca-certificates**（此前
  文档注释假定 slim 自带），TLS 握手必败、索引为零，钉版安装大面积 "Unable to locate package"
  （锁定快照版 Dockerfile 此前从未在任何 docker 环境构建过，本次为首次实机构建）。修复为两步分层：
  前置层用基础镜像自带源装 CA 并清列表，第二层才切锁定快照源（钉版清单与可复现性不变；任一层失败
  构建即止，不做 http 静默降级）。

#### 修复（selftest）

- **入口隔离 `DOUBAO_CONSOLE_PASSWORD` 环境注入**：部署容器（docker compose）会经 .env 注入该变量，
  「口令来源」测试组按语义假设环境干净——ambient 变量使文件读取/生成路径整组测偏（容器内 5 项 FAIL +
  ENOENT，Windows 本机因无此变量从未暴露）。cmdSelftest 入口一律摘除该变量并新增环境隔离断言（+1）；
  实测注入 `DOUBAO_CONSOLE_PASSWORD=xxx` 后 selftest 仍全绿。

#### 工程

- 测试机部署基线建立：`/opt/doubao-session-demo`（compose + .env 服务器侧维护），SSH key 免密；
  运行镜像只含两个 .mjs（by design），容器内门禁口径 = selftest + 健康检查。

### 增补轮八（2026-11-19 晚间维护轮）· 定时发布状态行修复 + 服务器时区可见性 + LICENSE 落位

> 维护循环自动化轮。第七轮清单 + 本轮第八轮调研
> （[docs/同类项目可借鉴要点清单-增补-20261119.md](./docs/同类项目可借鉴要点清单-增补-20261119.md)：
> 定时调度时区语义 / 文件锁语义两轴）后落地。版本号保持锁定 v0.1.0。
> 门禁与实测（2026-11-19 晚实跑）：`node --check` SYNTAX_OK；
> `node doubao_session_tool.mjs selftest` **419 [OK] / 0 FAIL**（19 步；静态 `check(` 400 项——docs_truth_check 口径）；
> `py -X utf8 doubao_gui/selftest.py` **298 [OK] / 0 FAIL**（Python 侧本轮零改动，回归确认）；
> `check_fe` / `fe_idcheck` 157 键 / `fe_tabcheck` TABCHECK_OK / `test_publish_unit` 131 项 /
> `smoke_serve` / `smoke_tenant` / `smoke_gui` / `dl_smoke` / `docs_truth_check` 全绿。
> 未实跑项（如实，同前轮）：test_publish_e2e ×2、smoke_publish_serve、test_traversal_guard、Docker 实跑、exe 重打包。

#### 修复（Node）

- **B1 定时发布状态行 nextRunAt 取值修复（P0，本轮自检发现）**：前端 `renderSchedule` 此前读
  `sch.nextRunAt`，而 GET/POST /api/publish/schedule 把 `nextRunAt` 放在**响应顶层**——字段恒 undefined，
  启用定时发布后状态行永远显示「下次发布 -」、第六轮 N6 的倒计时从未实际生效（fe_tabcheck 只查 DOM
  结构不查行为，故未暴露）。修复为 `renderSchedule(sch, nextRunAt, tzName, tzOffset)` 四参、两个调用点
  从 `res.data` 顶层取值；selftest 加静态回归锚点（+1 断言）防回归。

#### 新增（Node）

- **B2 服务器时区可见性（P1，借鉴 node-cron/croniter「调度时刻须可见解释时区」约定）**：
  `serveScheduleServerTz()`（Intl 时区名 + `UTC±HH:MM` 偏移）；GET/POST /api/publish/schedule 响应附
  `serverTz`/`serverTzOffset`；控制台定时发布状态行追加「· 服务器时区 <名><偏移>」（Docker 默认 UTC，
  用户设 09:00 实际可能是北京时间 17:00——此前 UI 无任何提示）。selftest +2 断言（形状 / 与
  `getTimezoneOffset()` 换算一致）。零新 id、零新依赖（纯 textContent，无 IDS 同步）。

#### 工程与交付

- **LICENSE 落位**：GPLv3 正式文本入库（项目 AGENTS.md 参数表记载「GPLv3」——2026-11-18 首轮标注
  但文件遗漏，本轮体检发现并补齐）；`scripts/make_release.mjs` INCLUDE_FILES 收录 LICENSE（发布包随附许可证）。
- 新增项目根 LICENSE 与第八轮清单文档；docs/ 现存 20 篇（docs_truth_check 口径）。

### 增补轮七（2026-11-18 晚间维护轮）· 错误分类重试 + 导出完整性哈希账本

> 维护循环自动化轮（MAINTENANCE-CYCLE Phase A–I）：建仓推送 GitLab（yury/doubao-session-demo，project id=25，
> main + tag v0.1.0 = 5563202 基线）、Issues 巡检（新仓库为空，如实记录）、第七轮同类项目调研
> （[docs/同类项目可借鉴要点清单-增补-20261118-2.md](./docs/同类项目可借鉴要点清单-增补-20261118-2.md)：
> 豆包域无新增高价值项目，两条可落地要点来自工程基础设施域）后按 P0/P1 落地。版本号保持锁定 v0.1.0。
> 门禁与实测（2026-11-18 晚实跑，未实跑项如实标注）：
> `node --check` SYNTAX_OK ×2；`py_compile` OK；`node doubao_session_tool.mjs selftest` **416 [OK] / 0 FAIL**
> （19 步；静态 `check(` 397 项——docs_truth_check 口径）；`py -X utf8 doubao_gui/selftest.py`
> **298 [OK] / 0 FAIL**（静态 288 项）；`node check_fe.mjs` FRONTEND_SYNTAX_OK（70,423 字符 / 1,937 行）；
> `fe_idcheck` 157 键全解析；`fe_tabcheck` TABCHECK_OK（20 项）；`test_publish_unit` 131 项 PASS；
> `smoke_serve` PASS；`smoke_tenant` TENANT SMOKE PASS；`smoke_gui` GUI SMOKE PASS；`dl_smoke` DL-SMOKE PASS；
> `docs_truth_check` DOCS TRUTH OK。未实跑项（如实，与基线轮一致）：`test_publish_e2e.mjs/.py`、
> `smoke_publish_serve.mjs`（需真实 WP/MinIO 外网）、`test_traversal_guard.mjs`（需发布配置）、
> Docker 容器实跑（本机无 docker）、PyInstaller exe 重打包。

#### 新增（双端同构；编号对照清单文档 §2）

- **B1 爬取错误分类重试（P0，来源 apify/crawlee 错误处理模型；修复 BUGFIX 台账遗留 N10）**：
  双端新增 `isDeterministicFetchError` / `is_deterministic_fetch_error` 判定——HTTP 403/404/410
  （分享链接被撤销/失效/资源不存在）、策略拒绝（strict 白名单）、源不可用（「无法获取:」）、本地文件不存在
  （Node ENOENT / Python FileNotFoundError）判**确定性**，`tryFetch`/`try_fetch` 1 次即抛「确定性失败（不重试）」
  并携带真实尝试数；瞬态错误（超时/网络抖动/5xx/429）退避曲线与默认值**完全不变**（行为兼容）。
  `cmdCrawl`/`cmd_crawl` 失败登记 `fetch_attempts` 改记真实尝试数（此前恒记 retries=5）。
  selftest 双端各 +3 断言（确定性 1 次即抛 / 消息与尝试数 / 判定面）。
- **B2 导出完整性哈希账本（P1，来源 restic `check --read-data` 完整性语义）**：
  `cmdExport`/`cmd_export` 写盘时把 `.html`/`.md` 内容 sha256 钉入 `rec.file_hashes`（字段双端同名；
  Node `node:crypto` / Python `hashlib`，均标准库零新依赖）；`cmdVerify`/`cmd_verify` 对每份导出文件重算
  sha256 与账本比对，不符报 `内容哈希不符（疑似被改动/损坏）` 并挡回 `exported`（删除红线因此对被篡改
  导出物同样生效）；legacy 记录（无账本）verify 就地回填，后续轮次即受保护。
  selftest 双端各 +3 断言（账本钉入 / 篡改检出 / legacy 回填）。

#### 修复与工程

- 主文件头注修正：删除上游仓时代「构建产物勿直接编辑」的过时说明（本仓库主文件即唯一源码事实源，
  与 README/ARCHITECTURE 约定一致），消除对后续维护轮的误导。
- 新增项目级 `AGENTS.md`（维护循环参数表 + 项目覆盖约定，Phase A 体检产出）。
- 新增 `docs/同类项目可借鉴要点清单-增补-20261118-2.md`（第七轮调研，含负清单与 P2 留档）。

---

---

## [0.1.0] - 2026-11-18 · 全新基线

> 本条目为 v0.1.0 干净基线的初始记录：以 2026-11-18 时点的最新代码为准，清理历史版本痕迹与垃圾文件、
> 订正文档与当前实现的一致性，并重建干净的版本基线（Git 历史自本条目起算）。
> 基线包含此前全部功能积累（六层流水线 + 发布链路 + 租户用户体系 + 六轮同类项目借鉴落地成果）。

### 基线功能面（以代码为准，详见 README / ARCHITECTURE）

- **三种形态**：Node CLI + HTTP 控制台（`doubao_session_tool.mjs`，单文件 ESM 零依赖，17 个子命令、
  42 条路由——口径「路径判定分支去重」）、Python Tk GUI 单机版（`doubao_gui/`，数据格式与 Node 互通）、
  Docker Compose 服务器版（内置 Chromium + Xvfb + noVNC，容器非 root）。
- **六层流水线**：采集 → 爬取 → 解析 → 渲染 → 验证 → 清理；mock / CDP 真实网页 / 控制台窗口三种运行模式；
  `batch` 分批全自动（显式三态账本断点续跑）；白名单与「仅 verified 可删」删除红线。
- **发布链路**：导出 Markdown → WordPress 区块编辑器（Gutenberg）文章，图片自动转存 MinIO 直链
  （`publish` / `wordpress_publish.mjs` 零依赖引擎 + Python 同构 `doubao_gui/publish_wp.py`）。
- **访问控制 L0–L4 五层 + 租户用户体系**：绑定/同源/鉴权/租户 ACL/入参边界；用户↔账号 1:1 绑定独立工作区、
  操作审计、管理员闸（fail-closed）、深度重置口令复核服务端硬闸。
- **控制台两区域八页**「墨玉 · 暖杏」视觉体系；05 发布页、08 系统管理（通知/下载包保留等配置保存即生效）。
- **任务通知 webhook**（ntfy / JSON 格式，URL 出口脱敏、fail-closed）、**下载包保留策略**（`keepDownloads`
  按账号独立施策）、**台账多词 AND 搜索**、**导出物聚合统计与软告警**、**定时发布倒计时**。
- 零第三方依赖（Node 端）；Python 端唯一依赖 `websocket-client>=1.6,<2`。

### 基线清理（2026-11-18 会话执行）

- **删除垃圾与缓存**：`doubao_gui/` 及五个分包下全部 `__pycache__/`（15 个 .pyc）；根目录空目录 `runtime/`。
- **删除旧版本文档残留**（docs/ 下 10 篇）：`ACCEPTANCE-v0.1.0-legacy-20261004.md`、`RELEASE-v0.1.0-legacy-20261004.md`、
  `README/DEPLOY/USAGE/BUGFIX/OPTIMIZATION/RELEASE/SECURITY-v1.0.0.md` 七篇、`SECURITY-v1.1.0.md`。
- **删除过期快照**：根目录 `HANDOVER.md`（2026-09-27 交接快照，头部已标注「严重过期、仅供考古」）；
  同步从 `scripts/make_release.mjs` INCLUDE_FILES 与 `docs/DEPLOY-v0.1.0.md` §3.4 替换源文件列表移除。
- **.gitignore**：移除失效例外 `!doubao_session_tool.mjs.bak-presplit`（该备份文件与引用它的两篇 legacy 文档均已不存在）。
- **文档对齐**：README 目录树按当前仓库实际文件重列（移除本仓库不存在的 src/、templates/、release/ 等），
  文档索引补齐 docs/ 全部 18 篇；ARCHITECTURE / SECURITY / RELEASE / OPTIMIZATION / ACCEPTANCE /
  导出归档Git化指南等修复指向已删文档的死链与过时表述；历史记录类文档（BUGFIX、调研清单）加「历史时点记录」注记
  而不改写其内容。
- **保留**：六轮同类项目调研清单（跨会话「已调研项目」去重基线）、用户管理需求/设计两篇（被 ARCHITECTURE §4.8 引用）、
  全部门禁/冒烟/自测脚本（selftest、check_fe、fe_idcheck、fe_tabcheck、test_publish_unit、smoke 系列、
  docs_truth_check 等——它们是质量门禁，非可删测试残留）。

### 门禁与实测（2026-11-18 基线会话实跑；以实跑为准，未实跑项如实标注）

- `node --check`（主文件 / wordpress_publish.mjs / make_release.mjs）SYNTAX_OK；
  `node doubao_session_tool.mjs selftest` 全过；`py -X utf8 doubao_gui/selftest.py` 全过；
  `node check_fe.mjs`、`node scripts/fe_idcheck.mjs`、`node scripts/fe_tabcheck.mjs`、
  `node scripts/test_publish_unit.mjs`、`node scripts/smoke_serve.mjs`、`node scripts/smoke_tenant.mjs`、
  `py -X utf8 doubao_gui/smoke_gui.py`、`py -X utf8 doubao_gui/dl_smoke.py`、
  `node scripts/docs_truth_check.mjs` 全部通过（逐项结果见 README「版本」节）。
- 未实跑项（如实）：`test_publish_e2e.mjs` / `test_publish_e2e.py` / `smoke_publish_serve.mjs`（需真实 WP/MinIO 外网）、
  `test_traversal_guard.mjs`（需发布配置）、Docker 容器实跑（本机无 docker）、PyInstaller exe 重打包。

### 版本基线

- `TOOL_VERSION = "0.1.0"`（Node `doubao_session_tool.mjs` 与 Python `doubao_gui/setting.py` 双端一致）。
- Git 历史自本基线重建：`git init` + 初始提交 + 标签 `v0.1.0`；此前历史（含旧版本痕迹）不再保留。
