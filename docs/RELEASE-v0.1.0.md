# RELEASE-v0.1.0.md —— 版本迭代说明（v0.1.0）

> 版本事实源：`TOOL_VERSION` 常量（Node: `doubao_session_tool.mjs` 的 `const TOOL_VERSION`；Python: `doubao_gui/setting.py` 的 `TOOL_VERSION`）——
> 实测请跑 `node scripts/docs_truth_check.mjs`（tool_version_mjs / tool_version_py，本文撰写时点实测两者均为 `0.1.0`），不要按行号找。
> 本周期总结依据：`docs/BUGFIX-v0.1.0.md`（163 条排查发现与修复）、`docs/OPTIMIZATION-v0.1.0.md`（优化与增强）、
> `docs/SECURITY-v0.1.0.md`（安全加固）、`docs/同类项目可借鉴要点清单-v0.1.0.md`（九类短板全域对标 64 条）。
>
> **v0.1.0 基线注记（2026-11-18）**：v0.1.0 已于 2026-11-18 重建为**全新干净基线**——v1.0.0 / v1.1.0 / legacy
> 系列历史文档与过期快照 HANDOVER.md 已删除（下文如提及「保留可查」以本注记为准），Git 历史自基线重算；
> 本说明保留作 v0.1.0 周期（2026-11-08 定稿）的发布记录与版本演进说明。

---

## 版本演进总览

| 版本 | 日期 | 主题 | 定位 |
|---|---|---|---|
| 0.1.0（旧） | 2026-10-04 | 四路审计后正式化（首批 19 条修复 + 分批/多账号/访问控制） | 功能基线 → **本次已更名为 legacy（见下文「旧产物重命名说明」）** |
| 0.1.1 | 2026-10-06 | Python 单机版发行（GUI + exe + 浏览器运行时懒下载） | 分发形态 |
| 0.2.0 | 2026-10-07 | 租户版（用户捆绑工作区 + 审计 + 后台管理） | 多租户 |
| 0.2.1 | 2026-10-10 | 工作流式控制台（两区域分页 + 下一步引导） | 交互重构 |
| 0.2.2 | 2026-10-16 | 同类项目借鉴落地（工程加固 + 采集增量 + 高危分档确认） | 加固批 |
| 1.0.0 | 2026-10-16 | 首个正式稳定版（32 项缺陷修复 + 安全渗透 + 全门禁固化） | 正式版 |
| 1.1.0 | 2026-10-25 | 发布功能正式版：采集文档 → WordPress 区块编辑器（图片自动转存 MinIO），三形态接入 + B1-B8 借鉴落地 + 发布面安全审计 | 发布链路 |
| **0.1.0** | **2026-11-08** | **全量排查 + 同类项目借鉴落地 + 全面视觉重构（功能不变）+ 安全加固 + 文档对齐** | **正式稳定版（本次）** |

### 版本号说明（0.1.0 号段复用与历史产物保留）

- **按用户要求，本次版本号锁定 `0.1.0`**，覆盖此前 1.1.0 版本线：`TOOL_VERSION` 已由 `1.1.0` 回落为 `0.1.0`
  （Node 实测 `doubao_session_tool.mjs:55`、Python 实测 `doubao_gui/setting.py:34`，`node scripts/docs_truth_check.mjs
  --assert tool_version_mjs=0.1.0 tool_version_py=0.1.0` 实测 PASS）。
- 0.1.0 号段曾用于 2026-10-04 的功能基线版。为避免混淆，**旧 0.1.0 产物已全部更名为 legacy**（见下文
  「旧产物重命名说明」），历史各版本产物（v0.1.0-legacy / v0.1.1 / v0.2.0 / v0.2.1 / v0.2.2 / v1.0.0 / v1.1.0
  共 7 个 `doubao-session-tool-*.zip`）**全部保留在 `release/`**，不删除、不覆盖。
- 撰写本文档时点实测：`node scripts/docs_truth_check.mjs` 报 `release_zip_count: 7`、
  `release_versions: v0.1.0-legacy-20261005–v1.1.0`。
- **新旧 0.1.0 运行实例如何区分（修订轮补）**：`--version`、`/api/health` 的 `version` 与 exe 输出在
  旧 0.1.0（2026-10-04 基线版）与本次 0.1.0 上**完全相同**（都打印 `0.1.0`，旧版当年即把
  `TOOL_VERSION` 由 1.0.0 改为 0.1.0，见 CHANGELOG [0.1.0] 2026-10-04 节），版本字符串不能作判据。
  可用判据按可靠度排序：
  ① **发布 zip 文件名**——旧包是 `doubao-session-tool-v0.1.0-legacy-20261005.zip`，新版为
  `doubao-session-tool-v0.1.0.zip`（2026-11-08 修订会话时 `release/` 尚无裸 v0.1.0 名；该 zip 已于
  **2026-11-08 20:50 落盘**，实测 2,675,339 字节，`release/` 现存 `doubao-session-tool-*.zip` 共 8 个）；
  ② **主文件 md5**——已落盘发布包内主文件基准 md5 = `0c42adcfc4758cfd88d2695891ee0f5e`
  （zip 内 `doubao_session_tool.mjs` 实测 691,949 字节、md5 同值——2026-11-09 收尾轮解包复测；
  2026-11-08 修订会话 `certutil -hashfile … MD5` 实测的即此值）。⚠ **收尾轮 src/ 同步后的最终仓库构建
  已是新 md5**：`74143ab1b8317cda79403f212abc6e2e`（716,890 字节，2026-11-09 实测）——该构建**尚未进任何
  发布包**（见「发布件」表时点注），重新 `node scripts/make_release.mjs` 产出新 zip 后，服务器核对基准
  随之更新为新 md5。
  服务器侧按 [docs/DEPLOY-v0.1.0.md](./DEPLOY-v0.1.0.md) §3.4 ⑤ 用 `md5sum /app/doubao_session_tool.mjs`
  与该基准核对即可判定跑的是不是本次代码；⚠ `src/` 同步（`--split`）后重新 concat 构建会因声明头注
  差异产生**新的** md5，届时以 `node scripts/make_release.mjs` 打印的 `src md5` 为准；
  ③ **控制台页头构建戳**（= 主文件 mtime，DEPLOY §6 第 3 条）——只能判断「浏览器缓存新旧」，不能区分
  版本线，仅作辅助。除上述手段外文档不提供其他区分方式；在基准 md5 核对前，请勿把任何 0.1.0 运行
  实例当作本次发布物。

---

## [0.1.0] - 2026-11-08 · 正式稳定版

### 定位

**正式稳定版**：在 v1.1.0 功能面（含发布链路）基础上完成一轮**全量排查**与修复、**同类项目借鉴落地**、
**全面视觉重构（功能不变）**、**安全加固**与**文档对齐**。功能相对 v1.1.0 不减：CLI 子命令、40 条 HTTP 路由
（口径「路径判定分支去重」：`serveRouteInner` 32 + `authHandleRouteInner` 8，本次实测不变）、三形态
（Node CLI/控制台 + Python Tk GUI + Docker Compose）与 WordPress 发布链路全部保留。

### 本周期总结

- **排查与修复（163 条，详见 [docs/BUGFIX-v0.1.0.md](./BUGFIX-v0.1.0.md)）**：
  本周期对 Node 主工具、WordPress 发布引擎、Python 单机版、部署与脚本、门面文档做**全量排查**，共记录
  **163 条发现**：按严重度高 9 / 中 59 / 低 95；按类别 bug 50 / quality 42 / missing 27 / edge 18 / security 16 /
  compat 7 / flaky 3；其中 **54 条经独立复核（verified，读码 + 实跑复现双重证实）**，109 条低严重度/质量/缺失类
  如实标注「待验证」。多轮实施记录共 30 轮。代表性修复（verified 条目摘录）：cdp 真实模式 verify→delete 链
  双 ID 空间未打通（NCP-F1）、归档会话抬高增量水位线导致下一轮整页早停漏采（NCP-F2）、白名单不比对
  conversation_id 致真实模式静默失效（NCP-F3）、发布引擎 frontmatter 含逗号标量值被误拆数组 / 列表缩进跳级
  崩溃 / MinIO SigV4 双重编码（WPE 组，详见 CHANGELOG [Unreleased]）、Python 端同构修复（frontmatter 逗号、
  列表首项深层级丢项、REST 同题判重翻页等，PYPUB 组）。
- **增强与优化（详见 [docs/OPTIMIZATION-v0.1.0.md](./OPTIMIZATION-v0.1.0.md)）**：图片落点按文档可见性路由
  （`imageTarget: auto|wp-media|minio`，环境变量 `DOUBAO_IMAGE_TARGET`）；MinIO 私有桶改发短时效预签名 URL
  （60~604800 秒）；私密文档图片转存失败带 `needRetry` 标记（引擎层契约；⚠「该文档进待重试不发布」目前
  **仅 Python 端接线生效**——`publish_wp.py:1195-1206` 闸门；Node cmdPublish 对 needRetry/docStatus 的
  消费未接线（`src/170-publish.mjs:133-136`），Node CLI/serve 链路暂未生效，见 OPTIMIZATION 第 11 节遗留）；
  远程图下载落地独立临时目录（任务结束零残留）；发布凭据加密（**双端**，非仅 Python 端：
  `publish.json` → `publish.json.enc`，GCM 校验，明文迁移后删除，错主口令 fail-closed 绝不回退读明文——
  Node `wordpress_publish.mjs:183-220` / Python `publish_wp.py:112-154` 同实现；本次实测
  `doubao_gui/selftest.py` 步骤 22 通过，Node 侧由 `test_publish_unit` 迁移组覆盖）。
- **安全加固（详见 [docs/SECURITY-v0.1.0.md](./SECURITY-v0.1.0.md)）**：发布引擎 SSRF 加固——`isPrivateHost`
  覆盖 IPv6 全形态（`::`、`::1`、fc00::/7、fe80::/10、IPv4-mapped 内嵌 v4、云元数据）+ 域名 DNS 解析落点
  逐 IP fail-closed 复核（解析失败也拒绝）+ 远程图抓取 redirect 改 manual 逐跳重跑校验；`wpApiRequest`
  POST/PUT 强校验（HTTP 200 但无 JSON 的 WAF/登录跳转页不再被吞成 `{}` 造成重复建文）；容器改**非 root**
  运行 Chromium（entrypoint 接管 /data 属主后 setpriv 降权 node(UID 1000)，`CHROME_SANDBOX=1` 显式启用真实沙箱）。
- **同类项目借鉴落地（详见 [docs/同类项目可借鉴要点清单-v0.1.0.md](./同类项目可借鉴要点清单-v0.1.0.md)）**：
  本轮按九类结构性短板全域对标，70 个候选（GitHub 58 + Gitee 12）→ 8 个入围深挖（browserless / ArchiveBox /
  feapder / DrissionPage / steel-browser / elog / PicList / moondownloader）→ 提炼 **64 条要点**（P0 直接采纳 22 /
  P1 改造采纳 38 / P2 后续观察 2 / 负清单 2，工作量 S 20 / M 37 / L 7）。本轮已落地代表项：
  **src/ 模块化拆分第一期**（借鉴 moondownloader：源码 `src/` 30 个文件按功能域连续区间等价切分 → 零依赖
  `scripts/build_concat.mjs` concat 构建产出单文件交付物，src 级静态断言随构建执行，主文件被直接改动而 src 未
  同步时 **fail-closed**）；**docs_truth_check 文档门禁**（借鉴 moondownloader B2：版本/规模/路由/发布件清单等
  事实真值实测，支持 `--assert` 断言）；**控制台模板化**（借鉴 steel-browser：`templates/console.html` 为
  CONSOLE_HTML 唯一编辑入口，`scripts/build_console_inline.mjs` 自动生成 `var IDS` 区块并 fail-closed 校验，
  消除「HTML id 与 JS IDS 两处手写不一致」的结构性成因）。
- **全面视觉重构（功能不变，服务端接口零改动）**：控制台整体重做设计系统——`templates/console.html`
  （实测 115,132 字节 / 1,627 行）引入设计令牌（`:root` 品牌色/危险色/警告色/成功色全套 CSS 变量）、
  左侧固定侧边栏（分组页签 + SVG 图标）、粘性顶栏（毛玻璃 `backdrop-filter`）、流程条胶囊页签、卡片化分区、
  统一圆角/阴影/过渡体系；内联进交付物后实测 102,228 字符 / 1,767 行（`docs_truth_check` 口径；
  v1.0.0 时点为 62,128 字符 / 1,619 行——历史时点对照数字）。**功能不变**的实测依据：
  路由口径不变（`routes_total=40`）、前端 id 一致性 141 键全部解析（`fe_idcheck`）、页签/闸门 20 项全过
  （`fe_tabcheck`）、smoke_serve / smoke_tenant 端到端全绿（见下文门禁表）。
- **文档对齐**：根 `README.md` 标题与「权威版本号」行已对齐 v0.1.0 并注明版本事实源与 docs_truth_check 实测口径
  （治「⑥ 文档与代码系统性漂移」——该病曾在 README:4 写错版本又指错行，本轮自查实测发现，见借鉴清单 §0.6）；
  本 v0.1.0 套件四篇文档（BUGFIX / OPTIMIZATION / SECURITY / RELEASE + 借鉴清单）落位 `docs/`。

### 门禁验收结果摘要（本次实测，2026-11-08）

以下全部为本文档撰写会话**实际执行**的结果：

> **实跑口径注（2026-11-08 修订轮补）**：本表为 RELEASE 撰写会话的实跑记录（该会话环境具备局域网
> WP/MinIO，真网 e2e 与发布冒烟得以实跑）；README / OPTIMIZATION 撰写会话对 smoke_serve / smoke_tenant /
> test_publish_e2e / smoke_publish_serve 标注「未实跑」——并存系**同日不同会话的环境差异**。
> 2026-11-08 **文档修订会话**复核（不需真实 WP/MinIO/docker 的项全部实跑 PASS）：`node --check` SYNTAX_OK、
> check_fe / fe_idcheck / fe_tabcheck / test_traversal_guard / test_publish_unit（123 项）/ smoke_serve /
> smoke_tenant（运行时 [OK] 35）/ smoke_gui / dl_smoke 全 PASS，Node selftest 357/0、Python selftest 267/0、
> docs_truth_check OK，`build_concat --check` 仍 BUILD FAIL（同一组 9 个文件，与本表第 13 行一致——
> **2026-11-08 收尾轮 `--split` 同步后已闭环转绿**，见下表「构建同步校验」行收尾轮复跑注）；
> **test_publish_e2e 与 smoke_publish_serve（需真实 WP+MinIO）及 Docker 修订会话未复跑**，该三行 PASS
> 结论仅为撰写会话记录。断言数口径：`test_publish_e2e` 现版本源码 19 处 `check()` 调用点（下表「21 项」
> 为撰写会话运行记录）；`smoke_publish_serve` 现版本源码 6 处 `check(` 调用点（下表「5 项断言」为撰写
> 会话记录）；`smoke_tenant` 源码 36 处 `check()` 调用点、运行时 [OK] 35（两口径并存，引用注明）。

| 门禁 | 命令 | 结果 |
|---|---|---|
| Node 语法 | `node --check doubao_session_tool.mjs` | ✅ SYNTAX_OK |
| 前端语法 | `node check_fe.mjs` | ✅ FRONTEND_SYNTAX_OK（62998 字符，数组 1767 行） |
| 前端 id 一致性 | `node scripts/fe_idcheck.mjs` | ✅ ALL_IDS_RESOLVE（141 键，未解析： 无） |
| 页签/闸门 | `node scripts/fe_tabcheck.mjs` | ✅ TABCHECK_OK |
| Node 自测 | `node doubao_session_tool.mjs selftest` | ✅ SELFTEST PASS（撰写会话运行时 [OK] 357 条，12 大步；静态口径 339 断言 / 19 步，见 docs_truth_check。2026-11-09 收尾轮复跑：**[OK] 369 条 / 0 FAIL**、exit 0——静态 351 断言 / 19 步，增长系收尾轮新增断言） |
| 路径穿越防护 | `node scripts/test_traversal_guard.mjs` | ✅ TRAVERSAL TEST PASS（工作区引用与 cwd 引用都被拒绝） |
| 发布引擎离线单测 | `node scripts/test_publish_unit.mjs` | ✅ PUBLISH UNIT PASS（123 项） |
| 发布端到端（真实 WP+MinIO） | `node scripts/test_publish_e2e.mjs` | ✅ E2E PASS（撰写会话运行记录 21 项断言；脚本现版本源码 19 处 `check()` 调用点——历史 21/22 系脚本演进时点差，引用须注明口径。修订会话未复跑，测试文章与 MinIO 对象已自清理） |
| serve 冒烟 | `node scripts/smoke_serve.mjs` | ✅ health 200 ok=true version=0.1.0 + SSE 断线补发 |
| 租户端到端 | `node scripts/smoke_tenant.mjs` | ✅ TENANT SMOKE PASS |
| 发布路由冒烟（真实 WP） | `node scripts/smoke_publish_serve.mjs` | ✅ PASS（撰写会话记录 5 项断言；现版本源码 6 处 `check(` 调用点，其中 1 处为异常分支标记——口径差异如实注明）。**首跑曾 FAIL**：任务完成轮询窗口（500ms 步进读 manifest）早于远端发布完成，幂等断言读到 before 为空；重跑全绿，发布日志「成功 3 / 失败 0」两轮均一致。修订会话未复跑（需真实 WP） |
| Python 自测 | `py -X utf8 doubao_gui/selftest.py` | ✅ SELFTEST PASS（撰写会话运行时 [OK] 267 条 / 0 FAIL；含凭据加密迁移与错主口令 fail-closed 断言。2026-11-09 收尾轮复跑：**[OK] 271 条 / 0 FAIL**、exit 0——静态 260 断言） |
| 文档门禁 | `node scripts/docs_truth_check.mjs` + `--assert tool_version_mjs=0.1.0 tool_version_py=0.1.0 routes_total=40 release_zip_count=7`（v0.1.0 发布轮，4 项 PASS）；收尾轮重跑 10 键（2026-11-08 首跑 10/10、11843 时点；主文件其后再变，2026-11-09 按最新 --json 重钉复跑 10/10）：`--assert tool_version_mjs=0.1.0 tool_version_py=0.1.0 routes_total=40 mjs_lines=12060 mjs_bytes=716890 console_html_chars=102228 console_html_lines=1767 node_selftest_checks=351 node_selftest_steps=19 py_selftest_checks=260` | ✅ 事实表输出 + DOCS TRUTH ASSERT PASS（v0.1.0 轮 4 项；收尾轮 10/10 OK、exit 0，值以 --json 实测为准、随主文件演进重钉）。`release_zip_count` 已从断言示例移除——随每次发版 +1 属易变值（v0.1.0 发布时点=7，2026-11-08 实测=8，release/ 新落盘 v0.1.0.zip），勿作长期门禁 |
| 构建同步校验 | `node scripts/build_concat.mjs --check` | ✅ **BUILD OK**（2026-11-09 收尾轮实跑、exit 0：716,890 字节 / 12,060 行 / sha256[:16]=745e77ffa60d4121，src 静态断言全过，幂等复建一致）。撰写会话时点曾 ❌ BUILD FAIL（9 个 src 文件 00-header/40-crawl/130-cdp/160-run-export/170-publish/180-selftest/220-auth/250-cmd-serve/300-cli 与主文件不一致）——2026-11-08 收尾轮完成 `--split` 反向同步并重建，残留 9 文件清单已清零（原「遗留事项」第 1 条闭环）。⚠ `--check` 无独立分支、实走构建路径（build_concat.mjs 仅认 `--split` 分支），其 OK 即「src 与主文件一致」的校验结论 |
| Docker 构建/部署 | `docker build` / `docker compose config` | ⛔ **未运行**：本机无 docker 命令。Dockerfile 非 root 改动仅静态复核 |

### 发布件

| 发布件 | 状态（撰写本文档时点实测） |
|---|---|
| `release/doubao-session-tool-v0.1.0.zip`（`scripts/make_release.mjs` 产物，版本号自动取自主文件 `TOOL_VERSION=0.1.0`；收录单文件交付物、发布引擎、docker 部署件、scripts 门禁套件、doubao_gui 源码与文档，`release_include_missing` 实测为「无」） | ✅ **已落盘**（2026-11-08 20:50，实测 2,675,339 字节；`release/` 现存 `doubao-session-tool-*.zip` 共 8 个，`release_zip_count=8`——撰写时点 7 个 + 本包，2026-11-09 收尾轮复测）。⚠ **内容时点注（2026-11-09 解包复测）**：包内主文件 691,949 字节、md5 `0c42adcfc4758cfd88d2695891ee0f5e`——是落盘时点的构建快照，**早于收尾轮 src/ 同步后的最终构建**（716,890 字节 / md5 `74143ab1b8317cda79403f212abc6e2e`），不含收尾轮改动；`doubao_gui/feature_manifest.py` / `test_runner.py` 等收尾轮新增文件亦不在包内。需重新 `node scripts/make_release.mjs` 刷新发布包后，包内主文件才与最终代码一致（服务器 md5 核对基准同步更新，见上文判据②）。产出命令：`node scripts/make_release.mjs`——服务器升级流程（docs/DEPLOY-v0.1.0.md §3.4）的第 ① 步即该命令，zip 不随仓库预置分发 |
| `doubao_gui/dist/DoubaoSessionTool.exe`（PyInstaller onefile） | ✅ 已落盘（2026-11-08 构建，12,109,516 字节），实测 `.\doubao_gui\dist\DoubaoSessionTool.exe --version` 输出 `doubao_session_tool python-gui v0.1.0` |
| `BUILD-INFO.json` / `FILE-MANIFEST.json` / `THIRD_PARTY_NOTICES.txt` / `sbom.spdx.json` / `third_party/` | ✅ 2026-12-06 起随包收录；2026-12-09 新增 `BUILD-INFO.json`，记录 source commit/dirty、`SOURCE_DATE_EPOCH` 与固定构建命令。清单覆盖发布包其它条目，第三方声明为直接依赖级（12 组件），`docs_truth_check` 校验必需组件与 SPDX 形状 |

### 旧产物重命名说明（0.1.0 号段腾位）

旧 0.1.0（2026-10-04 功能基线版）的产物**未删除，已更名为 legacy 并保留**：

| 原路径 | 现路径 | 说明 |
|---|---|---|
| `release/doubao-session-tool-v0.1.0.zip` | `release/doubao-session-tool-v0.1.0-legacy-20261005.zip` | 旧版发布包（zip 版本日期 2026-10-05，故后缀 20261005；实测 202,095 字节） |
| `docs/RELEASE-v0.1.0.md` | `docs/RELEASE-v0.1.0-legacy-20261004.md` | 旧版迭代说明（2026-10-04，含四路审计 19 条 mustFix 与验证记录） |
| `docs/ACCEPTANCE-v0.1.0.md` | `docs/ACCEPTANCE-v0.1.0-legacy-20261004.md` | 旧版验收记录（2026-10-04） |

本次新写的 `docs/RELEASE-v0.1.0.md`（本文）占用原名；`release/doubao-session-tool-v0.1.0.zip` 留给本次
（2026-11-08）发布包。（**基线更新（2026-11-18）**：两篇 legacy 文档已随 v0.1.0 基线清理删除，上表仅存史意义。）

### 文档索引

**v0.1.0 套件（本次，2026-11-08）**：

| 文档 | 内容 |
|---|---|
| `docs/RELEASE-v0.1.0.md` | 本文：定位、本周期总结、门禁验收、发布件、旧产物重命名、索引 |
| `docs/BUGFIX-v0.1.0.md` | 163 条排查发现与修复（高 9 / 中 59 / 低 95；verified 54；13 个模块组，逐条根因/方案/回归验证） |
| `docs/OPTIMIZATION-v0.1.0.md` | 本周期优化与新增日志（按模块分新增功能/功能增强/重构与质量，借鉴落地单列 + 负清单 + 遗留诚实边界；第 0 节附门禁实测基线表） |
| `docs/SECURITY-v0.1.0.md` | 本周期安全加固与审计结果（SSRF / 发布强校验 / 容器非 root）※ |
| `docs/ACCEPTANCE-v0.1.0.md` | v0.1.0 验收记录（15 项门禁逐条记录与同机复核，材料口径为门禁脚本 JSON 结果） |
| `docs/同类项目可借鉴要点清单-v0.1.0.md` | 九类短板全域对标：70 候选 → 8 入围 → 64 条要点（P0 22 / P1 38 / P2 2 / 负清单 2），与 v0.2.1、v1.1.0 两份历史清单并存 |

※ `SECURITY-v0.1.0.md` 为本周期并行工序产出：撰写本文档时点实测尚未落盘，其路径为本套件规划位；
该行内容概述转引自 CHANGELOG [Unreleased] 与安全相关实测（traversal/publish 单测、selftest 凭据加密断言），
非转录自该文——落盘后以该文为准。

**历史文档处置（2026-11-18 v0.1.0 基线清理后现状）**：

- **已删除**：v1.0.0 七篇（2026-10-16：README / DEPLOY / USAGE / BUGFIX / OPTIMIZATION / SECURITY / RELEASE）、
  v1.1.0 发布面审计 `SECURITY-v1.1.0.md`、旧 0.1.0 legacy 两篇（`RELEASE-v0.1.0-legacy-20261004.md` /
  `ACCEPTANCE-v0.1.0-legacy-20261004.md`）、根目录过期快照 `HANDOVER.md`（2026-09-27，头部已标注过期）。
  其结论性内容已并入现存的 BUGFIX-v0.1.0 / SECURITY-v0.1.0 / SECURITY.md。
- **保留**：调研清单 `同类项目可借鉴要点清单-v0.2.1.md`（24 项目 / 78 条）与 `-v1.1.0.md`（B1-B8）及历次增补——
  各轮清单相互衔接，构成「已调研项目」去重基线。
- 租户版专题（2026-10-07）：`用户管理需求说明文档-v0.1.0-20261007.md` / `用户管理技术设计文档-v0.1.0-20261007.md`
  （文件名内 `v0.1.0` 为当年撰写时点版本，与本次 v0.1.0 无关，保留原名未动）。
- 根门面：`README.md`、`ARCHITECTURE.md`、`CHANGELOG.md`（v0.1.0 基线条目）、`SECURITY.md`。

### 遗留事项

1. **✅ src/ 与主文件同步已完成（原「构建契约未闭环」于 2026-11-08 收尾轮闭环）**：撰写本文档时点
   `node scripts/build_concat.mjs --check` 实测 BUILD FAIL（9 个 src 文件不一致：00-header/40-crawl/
   130-cdp/160-run-export/170-publish/180-selftest/220-auth/250-cmd-serve/300-cli——本周期多轮修复直接
   改在主文件所致）。收尾轮按「备份 src 改动 → `--split` → 还原 → 构建」完成反向同步并重建，重建产物
   与同步前主文件逐字节等价（716,890 字节 / 12,060 行 / sha256[:16]=745e77ffa60d4121），2026-11-09
   收尾轮复跑 `--check` **BUILD OK**、双端 selftest 与全部门禁重过（见上方门禁表）。
   ⚠ 历史值存档：本条撰写时点主文件为 691,949 字节 / 11,703 行（ARCHITECTURE.md:4 的 `@scale` 事实行
   当时的旧值 673,451 字节 / 11,434 行 / 内嵌前端 1,788 行系更早排查时点）——均为历史时点实测，现值以
   `node scripts/docs_truth_check.mjs` 实时输出为准。
   ⚠ 「自动回写」声明的边界（2026-11-09 收尾轮如实修正）：`<!--@scale-->` 标记已被首次回写消费，
   build_concat 仅在标记存在时回写 README/ARCHITECTURE 规模行——现行两处规模行是按 docs_truth_check
   实测钉定值（ARCHITECTURE.md:4 行内注已写明），主文件再变须重跑 `--json` 重新钉定。
2. **排查清单 109 条为「待验证」**：低严重度/质量/缺失类未经独立复核，逐条处置状态见
   `docs/BUGFIX-v0.1.0.md` 各条「复核状态」。
3. **smoke_publish_serve 轮询窗口**：该冒烟脚本对远端发布耗时的等待偏紧（500ms 步进轮询 manifest），
   远端慢时可能误报 FAIL，重跑即可；属测试稳定性（flaky）类问题，与 BUGFIX 清单 flaky 分组对应。
4. **Docker 门禁未实测**：本机无 docker 环境，容器非 root（setpriv 降权）与 `CHROME_SANDBOX=1` 需在目标
   环境按 Dockerfile 注释先行实测（与 CHANGELOG [Unreleased] 的提示一致）。
5. **「消息数不一致阻止删除」红线仅 mock 模式生效**：真实 cdp 模式云端计数恒 null，比对不触发
   （README 已补说明）；真机核对 `message_count_per_conv` 置 1 后接口是否返回计数仍待做
   （BUGFIX NCP-F4，本机无豆包登录环境，按计划保持未做）。

---

## 从 1.1.0（或更早版本）升级到本次 0.1.0 要注意什么

1. **版本号是「回落」不是「回滚」**：`TOOL_VERSION` 从 1.1.0 改为 0.1.0 是按用户要求的号段锁定；
   本次功能相对 v1.1.0 **只增不减**（40 条路由、发布链路、租户层全保留），不要把「0.1.0」误读为降级
   而沿用旧 v0.1.0/v1.1.0 发布包——旧包不含本周期 163 条排查修复与安全加固。
2. **数据格式前向兼容延续 v1.0.0 的承诺**：`manifest.json` / `cloud_sessions.json` / `links.txt` /
   `accounts.json` / `users.json` / `settings.json` / `sync_state.json` 字段只增不改；本周期新增
   `collect_only` 标记、归档列表 meta 等均为新增字段，旧数据可直接用，反向（降级）时新字段被忽略。
3. **发布行为变化（显式）**：frontmatter 含逗号的标量值不再被拆成数组——此前 `title: a, b` 会被切成列表
   （发布失败或标题异常），修复后发布标题为整串 `a, b`；已有文档如刻意依赖旧行为需改写为显式 `[a, b]`。
4. **发布凭据加密（双端）**：设置 `DOUBAO_PUBLISH_MASTER_KEY` 后再运行一次 publish，
   `publish.json` 自动迁移为 `publish.json.enc`（明文删除）——**Node 与 Python 同实现**（Node 引擎
   `wordpress_publish.mjs:183-220`，CLI publish 与 serve 发布任务共用；Python `publish_wp.py:112-154`）；
   主口令丢失则加密配置无法恢复。未设主口令的部署维持明文 `publish.json` 并有告警提示。
5. **图片落点配置**：新增 `imageTarget: auto|wp-media|minio`（环境变量 `DOUBAO_IMAGE_TARGET`，
   compose/.env 已透传）；MinIO 私有桶新增 `DOUBAO_MINIO_PRIVATE_BUCKET` 与
   `DOUBAO_MINIO_PRESIGN_EXPIRES_SEC`（60~604800 秒）。默认行为与 v1.1.0 一致，不配置不改变现状。
6. **Docker 容器改为非 root 运行**：entrypoint 以 root 起步仅接管 /data 卷属主后 setpriv 降权到
   node(UID 1000)；若挂载卷属主/权限有自定义，升级后需确认容器内 node 用户可读写 /data。
7. **升级步骤**：参照 `docs/DEPLOY-v0.1.0.md` §3.4（make_release → scp → md5 核对 → 替换源文件 →
   `docker compose down && up -d --build` → 核对容器内 `/app` md5）与 3.5 回滚流程；本次发布包内
   自带同版本 `scripts/` 门禁套件，升级后可先在产物上复跑 `node doubao_session_tool.mjs selftest` 与
   `node scripts/docs_truth_check.mjs` 核对版本与事实表。

---

## 增补轮三（2026-11-17，同版本 v0.1.0）

- **版本保持锁定 v0.1.0**（同版本增补，`TOOL_VERSION` 不变）。本轮：视觉体系 v3「墨玉·暖杏」改版（功能零变更）+
  双端全量审计 28 项修复（Node D1-D12 / Python PY 系，0 P0 / 11 P1 / 17 P2）+ 借鉴落地 6 条 + 回归断言 +32 项。
  修复清单见 [BUGFIX-v0.1.0.md](./BUGFIX-v0.1.0.md)「增补轮三」节；门禁实测见 CHANGELOG 增补轮三条目与
  [OPTIMIZATION-v0.1.0.md](./OPTIMIZATION-v0.1.0.md) §12.3。
- **升级/回滚**：本增补为同版本代码替换——按 §3.4 第 ① 步重新打包（`node scripts/make_release.mjs`）→ 服务器解包
  替换主文件与 doubao_gui/ 即可；无数据迁移（manifest/账本/用户库格式不变），回滚即换回旧文件。
- **行为变化**：仅 5 处对外可见（verifyTicket 严格 300 秒过期 / workspace package 支持 account 参数 / 布尔字符串
  字面义解析 / 发布引擎双端边界对齐 / MinIO 中文·空格 key 的 Python 端恢复可用），详见 CHANGELOG「行为变化提示」。

### 遗留事项（增补轮三审计确认后的最新口径）

| 编号 | 内容 | 现状 | 处置 |
|---|---|---|---|
| N10 | tryFetch 对确定性 404/403 等仍重试 5 轮（纯浪费不危险） | 仍存在 | 已知边界，后续轮改造重试分类 |
| S4-MD | blocksToMd 原样写 URL（HTML 半边已修） | 仍存在（低危） | 主流 MD 渲染器消毒；待 v0.2 与导出层统一 |
| P8-Node | CDP 全量枚举单次 evaluate 吃默认 60s 超时（Python 端已有 ENUM_TIMEOUT） | 仍存在（低危） | 超时回退 DOM 滚动不中断；对齐 Python 改造待排期 |
| PY-03 | Python 发布层 SSRF 校验与建连两次 DNS 解析的 rebinding 时间窗 | 仍存在（低危） | Node 端为 pinned IP 直连；Python 改造登记 backlog |
| A1/A2/A3/A9 | 结构性遗留（src 拆分/LogContext/ServeContext/扩展点） | 仍存在 | 维持 v0.2.0 原排期；本副本形态见 README「工作副本形态说明」 |
