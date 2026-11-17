# BUGFIX-v0.1.0.md —— v0.1.0 BUG 修复清单

> **v0.1.0 基线注记（2026-11-18）**：本文为排查周期的时点记录，文中引用的 v1.0.0 / v1.1.0 / legacy 系列
> 历史文档（如 SECURITY-v1.0.0、BUGFIX-v1.0.0、RELEASE-v1.0.0 等）已随 v0.1.0 基线清理移除；
> 相关结论性内容以本文、SECURITY.md 与 docs/SECURITY-v0.1.0.md 为准。

| 项 | 内容 |
|---|---|
| 文档版本 | v0.1.0 |
| 日期 | 2026-11-08 |
| 覆盖范围 | 本排查周期**全部**排查发现，共 **163 条**：Node 主工具（`doubao_session_tool.mjs`）、WordPress 发布引擎（`wordpress_publish.mjs`）、Python 单机版（`doubao_gui/*`）、部署与脚本（Dockerfile/compose/entrypoint/scripts/ignore）、门面文档一致性 |
| 材料 | ① 本周期排查发现（163 条，其中 54 条附独立复核记录）；② 多轮实施记录（30 轮，供对照） |
| 性质 | 排查发现 → 修复方案清单。「修复方案」为排查/复核时给出的方案；「实施备注」摘录自实施记录的对应内容，供对照追踪，本文档未逐条重跑验证 |

## 阅读说明

1. 每条按：**编号 / 位置 / 类别 / 严重度 / 现象 / 触发条件 / 根因 / 修复方案 / 回归验证 / 复核状态** 记录；verified 条目另附「复核结论」（摘自独立复核记录，含复核对原发现的修正），并附「实施备注」（摘自实施记录，供对照）。
2. **复核状态**两种：`已复核（verified）` = 独立复核通过（读码 + 实跑复现双重证实）；`待验证（unconfirmed）` = 未送独立复核（低严重度/质量/缺失类），按原发现如实记录。**复核结论与原发现冲突时，以复核结论为准。**
3. **行号口径**：全部 `:NNNN` 为排查时点快照实测（当时主文件约 9096 行、`TOOL_VERSION = "1.1.0"`）。此后多轮实施对代码改动很大——撰写本文档时主文件已是 `src/` 构建产物（实测 11,703 行 / 691,949 字节，`TOOL_VERSION = "0.1.0"`），行号整体漂移；检索请以条目内的**函数名 / 常量名 / 路由字符串**定位，不要按行号找。
4. 「回归验证」含两部分：**修复前的复现证据（红）**与**修复后应加入的回归断言（绿）**。verified 条目的复现均由独立复核实跑确认；实施备注中引用的门禁数字均转录自实施记录。
5. 特例：NSC-F6 的独立复核结论**否定**了原发现（不认定为真实缺陷），条目按材料保留仅供追踪，处置以复核结论为准。
6. 实施记录未明确对应的条目，实施备注如实写「未见明确对应条目」，不做推断。

---

## 统计

### 按严重度（163 条）

| 严重度 | 条数 | 占比 |
|---|---|---|
| 高（high） | 9 | 5.5% |
| 中（medium） | 59 | 36.2% |
| 低（low） | 95 | 58.3% |
| **合计** | **163** | 100% |

### 按类别（163 条）

| 类别 | 条数 | 说明 |
|---|---|---|
| bug | 50 | 功能缺陷（含崩溃、静默失效、数据丢失路径） |
| quality | 42 | 质量/一致性（死代码、口径漂移、文案误导） |
| missing | 27 | 缺失（保护缺位、测试覆盖缺位、文档缺项） |
| edge | 18 | 边界/异常输入（null、非整数、None 返回、跨线程） |
| security | 16 | 安全面（越权、SSRF、路径穿越、侧信道、容器 root） |
| compat | 7 | 双端/移植一致性（Node↔Python 行为分歧） |
| flaky | 3 | 测试稳定性（外联、外网依赖、假阴性） |
| **合计** | **163** | |

### 按复核状态（163 条）

| 状态 | 条数 | 说明 |
|---|---|---|
| 已复核（verified） | 54 | 独立复核通过（读码 + 实跑复现），附复核结论 |
| 待验证（unconfirmed） | 109 | 未送独立复核（低严重度/质量/缺失类），标注「待验证」 |

### 按模块（163 条）

| 模块 | 条数 | 高 | 中 | 低 | 编号前缀 |
|---|---|---|---|---|---|
| node-core-pipeline（Node 主链路：采集/爬取/验证/删除/报告/水位线） | 9 | 0 | 4 | 5 | NCP |
| node-publish-selftest（Node 发布编排与自测覆盖） | 10 | 0 | 7 | 3 | NPS |
| node-serve-console（serve 控制台：路由/鉴权/租户/SSE/打包/审计） | 17 | 2 | 7 | 8 | NSC |
| node-cli-entry（CLI 入口：分发/usage/参数/reset·init） | 8 | 1 | 1 | 6 | NCE |
| wp-publish-engine（WordPress 发布引擎 wordpress_publish.mjs） | 14 | 2 | 7 | 5 | WPE |
| py-core（doubao_gui/core.py：工作区/状态文件/验证/删除/打包/渲染） | 11 | 2 | 2 | 7 | PYC |
| py-gui（doubao_gui.py：Tk 线程模型/生命周期/控件） | 14 | 1 | 2 | 11 | PYG |
| py-pipeline（pipeline.py：collect/batch/scan/init/水位线） | 10 | 1 | 5 | 4 | PYP |
| py-publish（publish_wp.py：表格/配置/SSRF/SVG/frontmatter） | 12 | 0 | 5 | 7 | PYPUB |
| py-browser-cdp（cdp.py / browser.py：CDP 连接生命周期/运行时管理） | 11 | 0 | 4 | 7 | PBC |
| py-tests-support（selftest/smoke_gui/dl_smoke/verify_real/E2E/mock） | 16 | 0 | 4 | 12 | PTS |
| infra-scripts-docker-config（部署与脚本） | 14 | 0 | 6 | 8 | INF |
| docs-consistency（门面文档一致性） | 17 | 0 | 5 | 12 | DOC |
| **合计** | **163** | **9** | **59** | **95** | |

---

## 一、node-core-pipeline —— Node 主链路（9 条：中 4 · 低 5）

#### NCP-F1 · cdp 真实模式整条 verify→delete 链失效（双 ID 空间未打通）
- 原始编号：node-core-pipeline-node-core-pipeline-F1
- 位置：doubao_session_tool.mjs:1215（cmdVerify）、:1607（cmdDelete 批量）、:444-448（cmdCollect 落 manifest）、:1718-1719（buildReport）——排查时点行号，下同
- 类别：bug
- 严重度：medium
- 现象：cdp 真实模式下整条 verify→delete 链失效且报告误标。① cmdVerify 用 rec.id（分享 token）查 cloud_sessions.json（其键为真实会话 ID）→ 每条记录都报「云端清单中不存在该会话」，状态停在 exported；而 deleteGuardReason 要求 status==="verified"，README:39 的头条命令 `run --auto --collector cdp --auto-delete` 一条也删不掉（cmdDelete 走 allVerified 分支候选为空，日志「没有可删除候选」）。② cmdCollect 采集成功时无条件写 manifest[session.id]（键=真实会话 ID），与 crawl 写的 token 记录并存成一条永不前进的 pending 幻影记录；按真实会话 ID 删除时 cmdDelete 的 all.find(:1607) 先命中幻影 → 记「拒绝删除…状态为 pending」返回 1，控制台任务显示失败（网页端其实能删）。③ buildReport 的「剩余未爬」用 Object.keys(manifest) 与云端 ID 比对（:1718-1719）。附带 batch 记账埋雷：导出页解不出 conversation_id 时重试 3 轮后跳过。
- 触发条件：任何 cdp 驱动链路：`run --auto --collector cdp [--auto-delete]`、`batch --collector cdp`、控制台 cdp-full / 按「云端会话」表里的会话 ID 删除。mock 模式不受影响（mock 链接 stem 恰等于会话 ID，两个 ID 空间重合，selftest 全绿）。
- 根因：全仓只有 serveStatusSnapshot:7389-7393 做了 id∪conversation_id 双空间映射，cmdVerify/cmdDelete/buildReport 都假设 manifest 键==云端会话 ID；代码 :449-454 自己断言「真实分享链接的 URL stem 是 share token，不是会话 ID」。同构性上 Node 比 Python 差一截：Python cmd_delete 收集全部匹配记录（doubao_gui/core.py:1102-1104），Node 的 find 取第一条就直接把真实记录漏掉。
- 修复方案：① cmdVerify 改 `cloudFind(cloud, rec.id) || (rec.conversation_id && cloudFind(cloud, rec.conversation_id))`；② cmdDelete 目标解析收集所有匹配记录（与 Python 对齐），幻影记录被闸门挡下、真实记录正常删除；③ cmdCollect 不把会话 ID 写成参与状态机的 manifest 记录（或加 collect_only 标记，报告/统计排除）；④ buildReport 的 manifestIds 并入各记录的 conversation_id。
- 回归验证：修复前复现已跑通（假 cdp 驱动：链接 stem=tok123、会话 ID=38443929734295042）：输出「[tok123] 验证未通过: 云端清单中不存在该会话」、按真实 ID 删除 rc=1「拒绝删除…状态为 pending」、cloud_sessions.json 未变；对照组把云端补上 token 条目后 verify 立即通过。修复后应 verified + 删除成功 + 报告不误列；该形态已进 selftest（见 NCP-F9）。
- 复核状态：已复核（verified）
- 复核结论：问题真实，核心机制与根因判断准确。复核修正两处：③「把全部已处理会话误列」与实测不符——幻影存在时报告并不误列（幻影键恰=云端 ID 已覆盖），该单空间比对的隐患只在「manifest 缺真实 ID 键」时发作，与②互斥；附带 batch 埋雷的「已删除被记成未终结」前提不可达——重试 3 轮的因是删除从未成功（verify 挂+幻影挡），非删除成功后记错。mock 对照组确证「mock 不受影响」成立。
- 实施备注：已实施（[node 第1轮]：cmdVerify 改两空间查找；cmdDelete 批量分支 all.filter 收全匹配 + 单目标分支补 conversation_id + 移植 N9 兄弟记录扩展统一过闸；cmdCollect 给真实会话 ID 键名记录打 collect_only（统计/buildReport/--all-verified 排除）；buildReport manifestIds 并入 conversation_id；selftest 新增 token≠id 全链、N9 双 token 一并终结、collect_only 断点续采三组断言）。

#### NCP-F2 · 增量水位线被归档会话抬高，下一轮主列表整页早停漏采
- 原始编号：node-core-pipeline-node-core-pipeline-F2
- 位置：doubao_session_tool.mjs:492（maxUpdateTime）、:2685（归档列表合并）、:503（写水位线）
- 类别：bug
- 严重度：medium
- 现象：listSessionsApi 把 onlyArchive=true 的归档列表（该轮 watermark=0 全量翻，:2679）合并进 liveList（:2685）；cmdCollect 用 maxUpdateTime(liveList)（:492）作为下一轮水位线（:503）。刚被归档的会话 update_time 很大，水位线被抬到主列表最大值之上；下一轮主列表第 1 页全部条目 update_time ≤ 水位线即触发整页早停（:2449），第 2 页以后「上次之后新建/更新」的会话永远翻不到。scan 只读不推进水位线（:2959-2961），云缓存也学不到这些会话 → 控制台「云端会话」表里直接消失，用户既导不出也删不掉，只能手删 sync_state.json 或 --force。
- 触发条件：账号里有会话被归档（update_time 被刷新）且主列表超过一页（>50 条）时的下一轮 collect；并发场景下主列表越深越容易踩中。
- 根因：:2662-2663 注释明说水位线「只对非归档主列表生效（归档是另一份列表，排序与口径都不同）」，但 maxUpdateTime（:3101-3108）取的是合并后的并集，归档会话的 update_time 参与了水位线计算，与注释自述意图直接矛盾；每轮 collect 都会重新抬高，非一次性。
- 修复方案：水位线只按主列表计算：listSessionsApi 给归档条目标记（如 archived:true）并让 maxUpdateTime 排除；或 listSessionsApi 分别返回主/归档列表各自最大 update_time，cmdCollect 只消费主列表那个。
- 回归验证：修复前复现已跑通：主列表 1000/900 + 归档 99999 → sync_state.json.syncedTo=99999（主列表真实最大只有 1000）；以 99999 驱动翻页，第 2 页 update_time=5000 的新会话被漏掉（stoppedEarly=true、仅 1 次请求），水位线=1000 的对照组正常翻到 3 条。建议加进 selftest A2 区块。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确。复核边界：归档是否刷新 update_time、主列表是否严格按 update_time 倒序属平台行为无法从仓库证实；「漏采新会话」子论断依赖非严格倒序口径，但「下一轮主列表被截到第 1 页、第 2 页以后永远翻不到、scan 云缓存学不到」在所有口径下成立；「scan 残留清理导致云端表消失」为代码阅读结论（未运行）。severity=medium 合适，恢复路径（--force / 手删 sync_state.json）存在。
- 实施备注：已实施（[node 第1轮 core-F2]：采纳方案(b)，listSessionsApi 分列表计算 main/archive 最大 update_time 以 .meta 附着返回，cmdCollect 只消费主列表值（无 meta 回退旧逻辑）；selftest 断言 syncedTo===1000 且该水位线下翻满 2 页翻到第 2 页 update_time=5000 的新会话、归档抬高水位线对照第 1 页即早停，红→绿）。

#### NCP-F3 · 白名单保护不比对 conversation_id，真实模式静默失效
- 原始编号：node-core-pipeline-node-core-pipeline-F3
- 位置：doubao_session_tool.mjs:1565（deleteGuardReason）、:1614（--all-verified 候选过滤）
- 类别：bug
- 严重度：medium
- 现象：白名单保护不比对 conversation_id，cdp 模式下按真实会话 ID 维护的白名单静默失效。deleteGuardReason 只把 rec.id/rec.title/rec.safe_title 与白名单比对；cdp 模式 rec.id 是分享 token，用户按真实会话 ID（scan 写入、控制台下拉框使用的唯一稳定标识）填 whitelist 时，deleteGuardReason 返回 null（放行删除）。--all-verified 的候选过滤（:1614）同样不排除 conversation_id 命中白名单的记录，两条入口都漏。
- 触发条件：真实模式 + cloud_sessions.json 的 whitelist 手填真实会话 ID（工具自身在真实模式不写 whitelist，buildCloud 只在 mock 生成，所以只能手改——而这正是真实模式唯一合理的维护方式；CLI --whitelist 同样漏）。
- 根因：Node 端漏掉 Python twin 已有的判断：doubao_gui/core.py:1088 有 `(cid and cid in wl)`，Node :1565 没有——同构性倒退；同函数 :1562 的当前活跃会话分支却用了 conversation_id，坐实是遗漏而非设计取舍。
- 修复方案：:1565 增加 `(rec.conversation_id && wl.has(rec.conversation_id))`；:1614 的过滤增加 `!wl.has(r.conversation_id)`；与 Python 对齐后补 selftest 断言。
- 回归验证：修复前复现已跑通：rec.conversation_id=38443929734295042、whitelist 含之、status=verified、导出文件完好 → deleteGuardReason 返回 null（不保护）；对照组 current_session_id 分支与按标题白名单分支均正确拦截；`cmdDelete --all-verified --dry-run` 把该记录列为删除候选。Python twin 同输入拦截、Node 放行，直接证实。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确。补充：修复用 rec.conversation_id 在 cmdDelete 路径有效（:1633 已先解析回填），若其他调用方未先解析，老记录仍可能取不到 cid，建议与 :1631-1633 的顺序一并 review。
- 实施备注：已实施（[node 第1轮 F3]：deleteGuardReason、cmdDelete allVerified 候选、buildReport deletable 三处补 conversation_id 白名单判据并配 selftest 断言）。

#### NCP-F4 · 「消息数不一致阻止删除」红线在真实模式从不生效
- 原始编号：node-core-pipeline-node-core-pipeline-F4
- 位置：doubao_session_tool.mjs:2446（枚举硬编码 message_count:null）、:2417（请求体 message_count_per_conv:0）、:1222（比对条件）
- 类别：missing
- 严重度：medium
- 现象：README:130 把「消息数不一致（本地 ≠ 云端）阻止删除」列为删除红线，但 cdp 模式下云端消息数的唯一来源恒为 null：recent_conv 枚举硬编码 message_count:null（:2446），请求体还显式 message_count_per_conv:0（:2417），scan 也只透传 null（:2981/:2986）→ cmdVerify 的 `c.message_count != null`（:1222）永假 → 这条红线在真实模式从不触发，只在 mock 演示里有效。删除安全网在「真的在删云端数据」的模式下恰好少了一道闸，而用户以为它在。
- 触发条件：任何 cdp 模式的 run/batch/verify。
- 根因：枚举接口不取每会话消息数，工具内没有第二个云端计数来源；v1.0.0 为防本地计数缺失误报而加的 null 守卫把这条路彻底关死，且没有任何地方显式说明「该保护仅 mock 模式生效」。
- 修复方案：二选一并写进文档：① 真机核对 message_count_per_conv 置 1 后接口是否返回计数（需真机确认），能返回就补上计数来源；② 在 README/USAGE 明说「消息数比对仅在 mock 模式生效，真实模式需人工核对」，别把不存在的保护当成保护。
- 回归验证：真机 scan 后检查 cloud_sessions.json 的 message_count 是否仍为 null；selftest 增加显式断言「cdp 模式计数缺失时比对不触发」（目前是隐式行为，无人看守）。
- 复核状态：待验证（unconfirmed）
- 实施备注：部分实施（[node 第1轮 core-F4]：selftest 新增「云端 message_count=null 时比对不触发、验证通过」显式断言；[补完·node ⑦] README「删除红线」补「仅 mock 模式生效（真实 cdp 计数恒 null，比对条件两侧都有计数才触发）+ 待真机验证 message_count_per_conv」表述并同步 mjs 验证层头注释；方案①真机核对因本机无豆包登录环境按计划保持未做）。

#### NCP-F5 · ensureChrome 连接/附着段失败不收尸（Chrome 与 CDP client 泄漏）
- 原始编号：node-core-pipeline-node-core-pipeline-F5
- 位置：doubao_session_tool.mjs:2046（Target.getTargets）、:2058、:503 上下文；死代码 :2054-2057
- 类别：bug
- 严重度：low
- 现象：ensureChrome 的收尸只覆盖「spawn → 调试端口就绪」这一段（:2027-2036）；connect 之后的 Target.getTargets（:2046）/ attachToTarget（:2058）/ Page·Runtime·Network.enable（:2059-2061）任一步抛错（CDP 60s 发送超时、WebSocket 被关、渲染进程卡死）都会直接穿出函数：CDP client 不关、本进程 spawn 的 Chrome 不杀。cmdScan/cmdProbe/login 的 finally 只认返回值里的 conn（赋值没成功就是 null），抓不到这个泄漏 → 每次失败残留一个带登录态的 Chrome 并占着 user-data-dir（Windows 上还会让后续 reset --deep 删 profile 失败）。另 :2054-2057 的 `if (!target) { createTarget }` 是死代码——上一个块 :2048-2053 已经 throw，永远不可达。
- 触发条件：Chrome 进程已起来、调试端口有响应，但 target 枚举/附着/启用步骤异常（页面崩溃、调试会话被挤掉、send 60s 超时）。
- 根因：连接与附着段没有 try/catch 或 finally 收尸（与 :2025-2026 注释声称的「任一步骤抛错都要把这个 Chrome 收掉」不符）；死代码是早期兜底逻辑被 :2048 的显式报错取代后忘了删。
- 修复方案：把 :2038-2078 整段包进 try，catch/finally 里 client.close() + closeChrome(spawnedPid) 再 rethrow；删掉 :2054-2057 死代码；顺手给 CdpClient.connect 的 /json/version fetch（:1949，当前无超时）加 AbortSignal.timeout，避免端口假活时挂住。
- 回归验证：造「端口假活」场景（/json/version 能连但 WebSocket 立即 onerror）跑 scan，断言进程退出后无残留 chrome.exe；静态检查 ensureChrome 内不存在无兜底的 await client.send。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 core-F7+F5]：ensureChrome 端口就绪后整段 try/catch 收尸（client.close + closeChrome 再 rethrow）、删不可达 createTarget 死代码、CdpClient.connect 加 AbortSignal.timeout(1500)；[补完·node ①] 补「端口假活」CdpClient 级实测（WS 握手立即失败 <5s 快速抛错不挂死）与收尸静态断言；真实 Chrome 进程树残留计数因本机无豆包登录环境未跑，如实留待）。

#### NCP-F6 · loadBatchState 把「损坏」当「不存在」静默重置账本
- 原始编号：node-core-pipeline-node-core-pipeline-F6
- 位置：doubao_session_tool.mjs:3112（loadBatchState）
- 类别：quality
- 严重度：low
- 现象：loadBatchState 的 catch 把「文件不存在」和「JSON 损坏」一视同仁 → 返回全新账本。manifest/cloud/accounts/users 四类状态文件都按「损坏 ≠ 静默回退」处理（改名留档 + 告警，users.json 甚至拒绝启动），唯独分批账本静默重置：已登记的「连续 3 轮跳过」决定丢失，那些会话会被重新处理满 3 轮（真实模式下还要再跑 3 轮 GUI/网页删除尝试，风控与时间成本实打实）。
- 触发条件：batch_state.json 半截或被外部改动（saveBatchState 本身是原子写，所以主要来自外部因素）。
- 根因：catch 不区分 ENOENT 与 SyntaxError，且损坏时没有留档，与 Workspace.loadJson:1001-1016 / loadRegistry:1081-1094 / loadUsersStore:7136-7142 的自订原则不一致。
- 修复方案：区分 ENOENT（返回空账本）与解析失败（rename 留档 + log.error，与 loadJson 同构），至少把留档做掉，让用户能恢复。
- 回归验证：写一个坏 JSON 的 batch_state.json 后跑 batch，断言产生 .corrupt-* 留档且日志出现 error 行（当前两者都不会发生）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 core-F6]：区分 ENOENT（静默空账本）与解析失败（rename 留档 .corrupt-<ts> + log.error，非法结构同样留档）；selftest 断言留档+error 日志 / 不存在无留档）。

#### NCP-F7 · sync_state.json 是唯一不走原子写的状态文件
- 原始编号：node-core-pipeline-node-core-pipeline-F7
- 位置：doubao_session_tool.mjs:3097（saveSyncState）
- 类别：quality
- 严重度：low
- 现象：sync_state.json 是唯一不走原子写的状态文件（注册表/任务历史/manifest/cloud/batch 账本/口令哈希全部走 atomicWriteJson）。写水位线的瞬间进程被杀可能留下半截 JSON → loadSyncState catch 成 0 → 下次全量重枚举（安全回退但浪费，且与文件头 :116-120 宣称的「任何时刻读到的都是完整文件」不符）。
- 触发条件：saveSyncState 写入瞬间崩溃/断电/容器被杀。
- 根因：统一点漏了这一个文件；:3096-3098 的 try/catch 只兜住「记不了游标」，没兜住「写坏游标」。
- 修复方案：改用 atomicWriteJson（tmp+rename），保持「游标损坏不影响主流程」的语义。
- 回归验证：静态断言 saveSyncState 不直接调 fs.writeFileSync；或对写入路径注入故障，断言不留 .tmp-* 残留、且损坏文件能被 loadSyncState 安全回退为 0。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 core-F7]：saveSyncState 改 atomicWriteJson（静态断言无直接 fs.writeFileSync）；[补完·node ①] atomicWriteJson 失败路径自清理 .tmp-*（rename 失败不再留半截文件），selftest 新增 5 项：静态断言 / 半截 JSON 回退 syncedTo=0 / 原子写无 tmp 残留 / ENOSPC 注入不破坏游标 / EXDEV rename 自清理）。

#### NCP-F8 · README/USAGE 数字与行为描述漂移（a–g 逐条有实据）
- 原始编号：node-core-pipeline-node-core-pipeline-F8
- 位置：README.md:4、:10、:14、:29；docs/USAGE-v1.0.0.md:197
- 类别：quality
- 严重度：low
- 现象：文档与代码不一致（逐条有实据）：(a) README:4「权威版本号：doubao_session_tool.mjs:40 … TOOL_VERSION = "1.0.0"」——实际在 :55，值为 "1.1.0"（core.py:21 也是 1.1.0）；(b) README:10/177「490.6 KB / 8762 行」——实际 520,687 字节 / 9096 行；(c) README:14「37 条路由（29+8）」——实际 serveRouteInner 31 条 + auth 8 = 39；(d) README:29 与 USAGE:13/179「184 项断言」——实跑 selftest 输出 211 条 [OK]、0 条 FAIL；(e) README:137「非回环无口令直接拒绝启动」——实际 :8608 自动生成口令后正常启动，README:138 自相矛盾；(f) README:150/USAGE:193/214 把 cloud_only 说成 manifest 状态——Node STATUS_LABELS（:67-75）没有它，只是 serveStatusSnapshot:7398 的派生展示值；(g) USAGE:197「sync_state.json（Node 端 collect/scan 写）」——scan 只读不写（:2959-2961 注释明说 scan 不推进水位线）。
- 触发条件：用户按 README/USAGE 理解工具行为、规模与安全边界时（例如以为非回环必须手填口令、以为真实模式有消息数红线、以为 manifest 里有 cloud_only 状态）。
- 根因：文档数字与行为描述靠手维护，没有随代码生成/校验的门禁；v1.1.0 加了发布层与租户层后未回头同步门面文档。
- 修复方案：按上面逐条订正；(c)(d) 这类数字建议像 check_fe.mjs 一样用脚本统计并纳入自检，避免再次漂移。
- 回归验证：加一个文档数字自检（路由数/断言数/文件行数从源码统计后与 README/USAGE 比对）；实跑 `node doubao_session_tool.mjs selftest`（退出码 0，211 OK / 0 FAIL）可作断言数基准。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮]：新建 scripts/docs_truth_check.mjs——版本/行数字节/CONSOLE_HTML/路由/断言/文件数全部实测并支持 --assert 门禁；[补完·infra ⑥] README/ARCHITECTURE/USAGE/DEPLOY/HANDOVER 等全量订正并统一口径标注）。注：本条目内数字为排查时点快照，撰写本文档时实测主文件 11,703 行 / 691,949 字节、TOOL_VERSION "0.1.0"（mjs:55），Python 事实源已迁 doubao_gui/setting.py:34。

#### NCP-F9 · selftest 无「token≠id」真实形态用例，掩盖双 ID 空间缺陷
- 原始编号：node-core-pipeline-node-core-pipeline-F9
- 位置：doubao_session_tool.mjs:3808（Step 9.5 liveFake）、:3668（Step 8.8 fakeRealDrv）
- 类别：missing
- 严重度：low
- 现象：自测里所有号称覆盖 cdp 的用例都用「URL stem == 会话 ID」的链接：Step 9.5 的 liveFake produceShareLink 返回 `sample_data/thread_${s.id}.html`（stem 恰等于会话 ID），Step 8.8 的 fakeRealDrv 只断言 cloud 落库、不跑 verify/delete。于是 manifest 键与云端 ID 在测试里永远相等，NCP-F1（两个 ID 空间未打通）、NCP-F2（归档抬高水位线）这类真实形态缺陷一条都测不到——211 条断言全绿，掩盖了真实模式 verify/delete 全线失效。
- 触发条件：每次 selftest 通过都给「真实模式已验证」的错觉；改动 verify/delete/collect 时也没有能抓住回归的断言。
- 根因：测试替身的形状与代码自己断言的真实形态（:449-454「真实分享链接的 URL stem 是 share token，不是会话 ID」）不一致。
- 修复方案：按复现脚本加「token≠id」全链用例（collect→crawl→export→verify→delete，断言 verified 与云端移除、按真实会话 ID 删除成功）；A2 枚举用例加一页「归档会话 update_time 高于主列表最大值」的场景并断言水位线不被抬高。
- 回归验证：新断言在 NCP-F1/NCP-F2 修复前必须失败（红→绿）；修复后并入 selftest 常驻。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮]：selftest 新增 token≠id 全链、N9 双 token 一并终结、collect_only 断点续采三组断言；core-F2 亦补归档抬水位线对照断言；实施记录末轮（安全轮）selftest 报 357 OK / 0 FAIL，见文末撰写时实测）。

## 二、node-publish-selftest —— Node 发布编排与自测覆盖（10 条：中 7 · 低 3）

#### NPS-F1 · `publish --dry-run` 在打印预览前就把图片真实 PUT 进 MinIO
- 原始编号：node-publish-selftest-node-publish-selftest-F1
- 位置：doubao_session_tool.mjs:3407-3418（转存在 dry-run 判定之前）
- 类别：bug
- 严重度：medium
- 现象：`publish --dry-run` 在打印预览之前就把图片 PUT 到了 MinIO 桶里（远程图片还会被真实下载）。实证：本地假 MinIO 收到 `GET /b/dev/202610/blog/<hash>.png` → `PUT 同 URL` → `GET 复核` 三条请求，cmdPublish 返回 published[dryRun:true]；WP 侧没有请求（dry-run 在 :3418 就 continue，早于 :3426 的同题检测）——「干跑」只干跑了 WP、没干跑 MinIO。
- 触发条件：任意含图片引用的文档执行 `publish --dry-run`（本地图片即可，无需 allowPrivateImages；scripts/test_traversal_guard.mjs 正是用 --dry-run 跑的）。
- 根因：dry-run 分支只包住渲染输出（3418-3422），位置在 transferImagesToMinio(3408) 之后；转换/取图/转存三段没有任何 dry-run 感知，resolveImageBytes 对 http(s) 引用还会真实发起下载（wordpress_publish.mjs:293-296）。帮助文本 :8867 明确写「不发布、不上传图片」，实际行为违反了自己文档化的契约。
- 修复方案：把 dry-run 判定提前到 :3407 之前：dry-run 时仍做 resolveImageBytes（保留错误上报与 test_traversal_guard.mjs 依赖的「本地图片越界」输出），但跳过 minioUploadIfAbsent，改为日志打印「本将上传 <key>（<n> 字节）」；remote 图片只做 HEAD/大小探测不做全量落桶。
- 回归验证：用本地假 MinIO/WP 服务器跑 cmdPublish({file,dryRun:true})，断言入站请求里零 PUT（复现实测 PUT=1、远程图片 GET=1、WP 请求=0）；同时保留 scripts/test_traversal_guard.mjs 作为越界拒绝的回归。
- 复核状态：已复核（verified）
- 复核结论：问题真实，现象/行号/根因/severity 均准确（复核实测请求序列 GET/PUT/GET+远程下载逐一命中；报告中「真实桶写入并已 DELETE」一段属发现人自证，复核未复现也不应复现，但本地假服务复现已证明同一代码路径必然对配置的真实 endpoint 发起 PUT）。
- 实施备注：已实施（[node 第1轮 publish-F1]：dry-run 判定提前到转存之前——本地图仍走 resolveImageBytes 保留越界拒绝、远程图仅 HEAD 探测、打印「本将上传」；scripts/test_traversal_guard.mjs 实跑 TRAVERSAL TEST PASS；[安全·node] dry-run 远程 HEAD 探测改走 fetchPublicUrl，获得与真实发布路径相同的 DNS 落点复核与逐跳重定向复核）。

#### NPS-F2 · 路径穿越封禁可被 cwd 允许根绕过
- 原始编号：node-publish-selftest-node-publish-selftest-F2
- 位置：wordpress_publish.mjs:313-319（触发点 doubao_session_tool.mjs:3408）
- 类别：security
- 严重度：medium
- 现象：路径穿越封禁可被 cwd 允许根绕过：md 里写 `![秘密](../secret.txt)`，只要启动 cwd 等于该文件所在目录，就不再报「本地图片越界」，文件被读出并上传到 MinIO（实测输出「[img] 已上传: https://…/<hash>.png」，无任何越界告警）。scripts/test_traversal_guard.mjs 之所以 PASS，是因为它从项目根目录运行，cwd 恰好不包含秘密文件。
- 触发条件：从包含目标文件的目录运行 publish（项目根/用户主目录都很常见），且文档里带 `../<文件>` 或落在 cwd 内的绝对/相对路径。
- 根因：允许根 = [...baseDirs, process.cwd()]（:313），而 baseDirs 只有 md 所在目录与 ws.root；cwd 与工作区之间没有任何约束关系，等于把「当前目录整棵树」算作可信根。
- 修复方案：roots 只取 baseDirs（需要时新增显式配置项 allowExtraImageRoots，白名单式而非隐式信任 cwd）；删掉 process.cwd()。
- 回归验证：给 scripts/test_traversal_guard.mjs 增加用例：execFileSync 传 cwd=秘密文件所在目录，断言输出仍含「本地图片越界」且不含「已上传」。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（复核实测：cwd=秘密目录时 ../secret.txt 与 file:// 绝对路径均 ALLOWED 并返回文件字节，cwd=项目根时两者均 REJECTED，唯一变量为 cwd；放行后链路读字节→上传 MinIO→「已上传」全程成立）。
- 实施备注：已实施（[infra 第1轮 F2]：本地图片可信根删 process.cwd()（改显式 allowExtraImageRoots 白名单），test_traversal_guard.mjs 增 cwd=秘密目录用例并实跑 PASS，红→绿）。

#### NPS-F3 · frontmatter 标量值含英文逗号被解析成数组，整篇发布失败
- 原始编号：node-publish-selftest-node-publish-selftest-F3
- 位置：wordpress_publish.mjs:572-576；爆发点 doubao_session_tool.mjs:3401
- 类别：bug
- 严重度：medium
- 现象：frontmatter 标量值里含英文逗号会被解析成数组，导致整篇发布失败。实证：`title: 部署, 调参笔记` → meta.title=["部署","调参笔记"] → cmdPublish 返回 failed，error 为 `(fm.meta.title || t.title0 || title || t.key).trim is not a function`，用户完全看不出是 frontmatter 的问题。slug/status 同理（status 变数组后 includes 恒 false，静默丢掉状态；slug 数组直传 WP REST）。
- 触发条件：frontmatter 中 title/slug/status 等标量键的值含英文逗号（复核修正：导出流程不写 frontmatter，触发面是手写/外部工具产出的 md）。:571 先去引号再判逗号，加引号也救不回来。
- 根因：extractFrontmatter 用「raw.includes(",") 即按逗号拆成列表」的启发式（:572），没有区分列表型键（categories/tags）与标量键，也没有要求显式 `[]` 写法；调用方对 meta.title 无任何类型守卫。
- 修复方案：只有显式 `[a, b]` 形式或键名属于 categories/tags 时才拆分；其余键原样保留字符串；调用方加 Array.isArray 兜底。
- 回归验证：复现实测错误文本逐字复现（meta 数组化 + TypeError）；selftest 步骤 12 的 frontmatter 断言（:4464-4469）补一条 `title: 部署, 调参数`，断言 meta.title === "部署, 调参数" 且为字符串。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因定位准确（TypeError 被 :3471-3474 逐篇 catch 吞进 failed、CLI 退出码 1、错误串不含 frontmatter 字样；status/slug 副产物路径实测成立）。
- 实施备注：已实施（[node 第1轮 publish-F3]：finalTitle 数组兜底并配 selftest；[infra 第1轮 F3+F5] 引擎侧：frontmatter 仅显式 [...] 或 categories/tags 键拆数组，title/slug/status/excerpt 含逗号保持字符串（96 项单测）；[补完·infra ④] 含逗号标题文档 dry-run 定向冒烟通过）。

#### NPS-F4 · SSRF 判定缺口：非点分变体/IPv4-mapped IPv6/重定向不复核
- 原始编号：node-publish-selftest-node-publish-selftest-F4
- 位置：wordpress_publish.mjs:100-114（isPrivateHost）；redirect 复核缺位于 :293；被 selftest doubao_session_tool.mjs:4472-4475 的断言表掩盖
- 类别：security
- 严重度：medium
- 现象：SSRF 判定只认点分十进制 IPv4 字面量；resolveImageBytes 用 redirect:"follow"（:293）且只在 fetch 前校验一次原始 URL，公网 URL 302 到内网同样穿过；注释自述「域名交由 DNS 后的真实连接判断」，但代码里没有任何 DNS 复核或逐跳重定向校验。selftest :4472-4475 只断言了能被拦住的 11 种形态，给了「SSRF 已覆盖」的假信号。
- 触发条件：采集到的分享页正文里带上述形态的图片 URL（内容来自外部页面，属不可信输入）。
- 根因：正则之外的 IPv4 变体与 IPv4-mapped IPv6 未归一化；无 DNS 复核；重定向只校验首跳。
- 修复方案：取 host 后先归一化（含 IPv4-mapped IPv6 与 IPv6 私网段 fc00::/7、fe80::/10）再判私网；重定向改为手工逐跳 follow，每一跳都过一次 isPrivateHost。
- 回归验证：复核实测（本机 127.0.0.1 真实 HTTP 服务走模块默认 fetch）：[::ffff:127.0.0.1] ACCEPTED（51 字节确实取自回环服务）；127.0.0.1.nip.io（外部 DNS 解析为 127.0.0.1）ACCEPTED；公网宿主 302 → 127.0.0.1 ACCEPTED；私网 IPv6 [fc00::1]/[fe80::1]/[::ffff:169.254.169.254]（云元数据）判定全放行。回归线应写为：mapped-IPv6、内网解析域名、302 跳内网三条（修前必败）。
- 复核状态：已复核（verified）
- 复核结论：问题真实，但有一处重要修正：IPv4 字面量变体（2130706433/0x7f.0.0.1/0177.0.0.1/127.1）在实际调用路径上并未被放过——new URL() 把它们归一化成 hostname=127.0.0.1 后才进 isPrivateHost；它们仍是 isPrivateHost 的单元级缺陷（selftest 直接调函数会失败），但「生产路径全部放过」不成立。真正可利用的是 IPv4-mapped IPv6、解析到内网的公网域名、重定向不复核三条。selftest 掩盖属实。
- 实施备注：已实施（[infra 第1轮 F3+F4]：isPrivateHost 重写（严格点分 v4 + CGNAT 100.64/10 + 完整 IPv6 含 mapped/compatible）、新增 assertPublicHttpUrl（DNS 落点 fail-closed，可注入 resolver）与 fetchPublicUrl（redirect:"manual" 逐跳复核）；[安全·infra S2] 出站链路改 pinnedRequest——自定义 lookup 恒返回校验 IP，绕开 undici 二次解析堵 DNS rebinding；[补完·infra ②] 单测补 IPv4 字面量变体「不夸大防护面」断言与 localtest.me→127.0.0.1 实测拦截；[安全·node 第2轮] localtest.me 断言并入 selftest 常驻）。

#### NPS-F5 · WP 返回 200 非 JSON 被吞成空对象，写坏 manifest 并重复建文
- 原始编号：node-publish-selftest-node-publish-selftest-F5
- 位置：wordpress_publish.mjs:616-620（wpApiRequest）；爆发点 doubao_session_tool.mjs:3458-3467
- 类别：bug
- 严重度：medium
- 现象：WordPress 返回 HTTP 200 但响应体不是 JSON（反代维护页、WAF 拦截页、登录跳转页）时，wpApiRequest 的 `res.json().catch(()=>({}))` 把它吞成空对象，cmdPublish 于是把 `publish:{post_id:undefined, link:undefined}` 写进 manifest 并打印「发布成功 → undefined」。此后 `rec.publish?.post_id` 恒假，下次发布会重新建文章 → 重复文章，且 manifest 里留一条永远无法更新的假状态。
- 触发条件：WP 站点前置代理/CDN/WAF 返回 200 非 JSON。
- 根因：wpApiRequest 只判 res.ok，不校验响应是可解析 JSON 且包含 id/link 等必需字段。
- 修复方案：解析失败或返回非对象/缺 id 时抛错，让 cmdPublish 走 failed 分支而不是写坏 manifest。
- 回归验证：假 fetchImpl 返回 `{ok:true,status:200,json:async()=>{throw}}`，断言 wpApiRequest 抛错；再跑 cmdPublish 断言 manifest 不出现 publish 字段。复核实测端到端：「发布成功 → undefined」+ 第二次 POST 重复建文成立。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确。两点精确化：落盘走 atomicWriteJson 的 JSON.stringify，undefined 键被丢弃（磁盘上是不含 post_id/link 键的 publish 对象），假状态后果完全一致；「重复建文」在故障波及整个 REST API 或检索抛错被吞时成立——若同题检索拿到正常 JSON 且精确命中标题，会被「WP 已存在同题文章」跳过。修复补充：强校验只应加在 POST/PUT 路径，GET 列表端点合法返回数组，否则会把列表请求一起打断。
- 实施备注：已实施（[infra 第1轮 F5]：wpApiRequest 改 text+JSON.parse，POST/PUT 路径强校验「含 id 的 JSON 对象」否则抛错（GET 数组不受影响），反代维护页不再吞成 {} 重复建文）。

#### NPS-F6 · selftest 对 cmdPublish 编排层零覆盖
- 原始编号：node-publish-selftest-node-publish-selftest-F6
- 位置：doubao_session_tool.mjs:4386-4480（对比 :3357-3358 的警告注释）
- 类别：missing
- 严重度：medium
- 现象：selftest 的 193 处断言里没有一次调用 cmdPublish：步骤 12 只测 parseMdToAst/renderWpBlocks/collectImageRefs/SigV4/frontmatter/isPrivateHost 等纯函数，编排层（manifest 单实例贯穿、幂等跳过、--force 更新、--dry-run、--file 不回写）零覆盖。覆盖它的 scripts/test_publish_e2e.mjs 需要真实 WP+MinIO 凭据，且不在 release 的 INCLUDE_FILES 里。更关键的是：即使跑了 e2e，「写回另一份快照 → 发布状态永不落盘」复发时它也照样 PASS——e2e 第 3 步只断言 skipped 数量，漏写 manifest 会被 WP 同题检测伪装成 reason="同题" 的 skipped，与正常 reason="已发布过" 在断言上无法区分。
- 触发条件：任何人重构 cmdPublish 的「任务构建 / 执行」两阶段，或改 loadManifest/saveManifest 的调用位置。
- 根因：编排逻辑没有可注入依赖的 seam（cmdPublish 调 wpFindPostByTitle/wpCreatePost/wpUpdatePost 时都不传 opts，fetchImpl 注不进去），导致唯一能离线跑的门禁（selftest）只能绕开它。
- 修复方案：给 cmdPublish 加可注入的 wp/img 客户端（或把「构建 tasks」与「执行 task」拆成两个可单测函数），并在 selftest 步骤 12 用假 WP+假 MinIO 补 4 条断言：首跑 published 且 manifest 记录出现 publish.post_id / 二跑 skipped 且 reason 含「已发布过」/ --force 走 PUT 且 updated=true / dry-run 零 PUT。
- 回归验证：4 条已用本地假服务器实证（run1 回写 post_id=4242、run2 skipped「已发布过（文章 4242）」、run3 PUT /posts/4242 且 updated=true、run4 dry-run 零 WP 请求），可直接搬成断言。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 publish-F6]：cmdPublish 增 clients 注入参数，selftest 覆盖首跑 post_id 回写 / 幂等 skipped 含「已发布过」 / --force PUT updated=true / dry-run 零建文零转存；[infra 第1轮 scripts 门禁批] make_release INCLUDE_FILES 收入 4 个发布门禁脚本；离线单测落 scripts/test_publish_unit.mjs）。

#### NPS-F7 · 租户层断言无 step 横幅、异常穿透跳过汇总
- 原始编号：node-publish-selftest-node-publish-selftest-F7
- 位置：doubao_session_tool.mjs:4090-4384（无 step() 调用；汇总在 4483-4488）
- 类别：quality
- 严重度：low
- 现象：租户用户层 53 处断言（4091-4384）没有自己的 step() 横幅：实测 selftest 输出里它们紧跟在「步骤 11/12」横幅后面，直到 776 行才出现「步骤 12/12」，失败时无法从输出定位属于哪一层；且 :4090 的注释自称「步骤 12」与 :4387 的「步骤 12/12」重号。另外这段和 4386-4480 都在 4086-4088 的 try/finally 之外，任何未预期异常都会跳过 4483-4488 的汇总，用户只看到 main() 兜底的堆栈和 exit 1，既不知道已跑过哪些断言，也拿不到 fails 清单。
- 触发条件：租户层任一断言之前抛异常（如 users.json 损坏、端口占用），或仅想从输出里区分失败属于访问控制层还是租户层。
- 根因：租户块只有注释没有调 step()；cmdSelftest 没有把各 step 包进 try/catch 逐层收集失败，异常直接穿透到 main()。
- 修复方案：4091 前加 step("步骤 11.5/12 租户用户层（注册/ACL/改密/审计/打包）") 并去掉重号；把 4091-4480 纳入 try，catch 里 push 一条失败后继续，保证 4483-4488 的汇总与 exit 2 一定生效。
- 回归验证：人为在租户块抛一次错，断言仍输出 `SELFTEST FAIL — N 项未通过` 且退出码为 2。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 serve 小修批 ⑧]：租户块补 step 11.5/12 与 catch 推入 fails，实测能落 FAIL 汇总）。

#### NPS-F8 · `publish --file` 发布成功后完全不回写 manifest
- 原始编号：node-publish-selftest-node-publish-selftest-F8
- 位置：doubao_session_tool.mjs:3360-3366 + 3462-3468（file 分支不挂 rec）
- 类别：bug
- 严重度：medium
- 现象：`publish --file` 发布成功后完全不回写 manifest——哪怕这份 md 在 manifest 里就有对应记录。实证：manifest 已存 a001(files.md=exports/会话甲/会话甲.md)，`cmdPublish(ws,{file:…})` 返回 published[post_id:777]，之后 `manifest.a001.publish` 仍是 undefined；紧接着 `--id a001` 又整条重跑一遍转换+WP 检索。文件头 :3345-3346 明明把「回写 manifest」列为编排职责之一。
- 触发条件：用 --file 发布 exports/ 下已有 manifest 记录的文档（日常补发/改题重发都会走到）。
- 根因：file 分支只按 path.basename 建 task，不 loadManifest()、不按 files.md 反查记录，t.rec 恒为 undefined，:3462 的 `if (t.rec)` 写回分支永远进不去；result 里的 id 也变成 basename（"会话甲"）而非 rec.id（"a001"），与 --all/--id 模式的返回值不一致。
- 修复方案：file 分支也 loadManifest()，按 realpath(files.md) 反查记录并挂到 t.rec（key 优先用 rec.id，查不到再退回 basename）。
- 回归验证：假 WP 服务器下对已在 manifest 的 md 跑 --file，断言 manifest 记录出现 publish.post_id 且 result.published[0].id === rec.id。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（复核实测 post_id:777 发布成功后 manifest.a001.publish===undefined、result.published[0].id==='会话甲'；随后 --id a001 确实整条重跑；另确认无现存测试覆盖此路径）。修复补充：除挂 t.rec 外，还须把 loadManifest() 结果赋给 manifest 变量本身（否则 :3467 仍写入 null）；反查需先 resolve 再比对（files.md 为 ws.root 相对路径、mdPath 为绝对路径）。
- 实施备注：已实施（[node 第1轮 publish-F8]：--file 分支 loadManifest+realpath 反查挂 rec（key 优先 rec.id）并配 selftest 断言；[补完·python 连带修复②] Python 侧 cmd_publish --file 同款补齐，发布状态/needRetry 从此可落盘）。

#### NPS-F9 · publish.json 损坏时裸 SyntaxError 穿透
- 原始编号：node-publish-selftest-node-publish-selftest-F9
- 位置：wordpress_publish.mjs:72-74；爆发点 doubao_session_tool.mjs:3348
- 类别：edge
- 严重度：low
- 现象：publish.json 内容损坏（BOM、尾逗号、写了一半）时，loadPublishConfig 的 JSON.parse 直接抛原始 SyntaxError，从 cmdPublish:3348 穿出去，用户看到的是 main() 兜底的「执行失败: Unexpected token …」加堆栈，而不是 :3350-3353 那条「发布配置缺失 + 配置模板」的友好指引。同一仓库里 Workspace.loadJson(:1001-1016) 对损坏 JSON 有留档+告警处理，发布层没有复用。
- 触发条件：手工编辑 publish.json 出错（含密钥的文件，改错概率不低）。
- 根因：读取处没有 try/catch，也没有走 loadJson 那套容错。
- 修复方案：try/catch 包住 parse；失败时按「配置缺失」路径走（打印模板），并在错误里带上解析错误与文件路径，必要时留档 .corrupt-<ts>。
- 回归验证：写入坏 publish.json 后跑 publish，断言退出信息含「发布配置」且不出现堆栈。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮 F9+F2]：BOM/尾逗号/半截 JSON/读失败均打印路径与原因后返回 null 走模板分支，不抛裸 SyntaxError；单测绿 + 冒烟实测 cmdPublish 打印模板走 fail0）。

#### NPS-F10 · images 数组同时承载成功与失败两种语义
- 原始编号：node-publish-selftest-node-publish-selftest-F10
- 位置：doubao_session_tool.mjs:3414、:3420、:3470
- 类别：quality
- 严重度：low
- 现象：images 数组同时承载成功与失败两种记录（:3414 成功项带 url、失败项带 error），但 :3420/:3470 用 images.length 当「图片数」返回，manifest 的 publish.images 也是这个混合数组。语义上它是「图片引用数」而非「成功转存数」，serve 控制台/报告无法区分「几张图」和「几张图成功」。
- 触发条件：有图片转存失败但文档仍发布成功时。
- 根因：一个数组两种语义，计数只取 length。
- 修复方案：返回 { total, uploaded, failed }，或给成功项加 uploaded:true 后按条件计数。
- 回归验证：构造一张失败+一张成功的图片，断言 published[0].images.uploaded === 1 而 total === 2。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 publish-F10]：images 保持数组加 uploaded:true，selftest 断言一成一败 uploaded===1 且 images.length===2）。

## 三、node-serve-console —— serve 控制台（17 条：高 2 · 中 7 · 低 8）

#### NSC-F1 · 租户模式下用默认参数重启 serve，鉴权被静默关闭（高危越权）
- 原始编号：node-serve-console-node-serve-console-F1
- 位置：doubao_session_tool.mjs:8613（serveAuthPlan 调用点）、:6710（serveAuthGate 的 off 分支）、:8641（用户库加载与鉴权决策脱钩）
- 类别：security
- 严重度：high
- 现象：users.json 已存在（租户模式）时，用默认回环参数重启 serve，鉴权被静默关闭：控制台日志明确打印「租户模式: 已加载用户库（3 个用户）」与「访问控制: 未启用鉴权」，随后不带任何 Cookie 的请求即可读到全部账号列表、管理员配置、全部审计，并用错误口令登录返回 200。
- 触发条件：工作区里已有 users.json（曾用 --auth-password 启动过一次，或用非回环 --bind 引导过租户模式），之后用 `node doubao_session_tool.mjs serve`（默认 127.0.0.1、不给口令）重启。
- 根因：cmdServe 的访问控制闸门 serveAuthPlan(:4592-4606) 只依据 bind 地址与 password 决定 mode，完全不看 TENANT_MODE / usersState.store；而用户库加载在 :8641-8646 独立发生、时序更晚。于是「回环 + 无口令」这条为本机零配置设计的路径，在已存在 users.json 的部署上同样成立，SERVE_AUTH_MODE 保持 "off"，serveAuthGate(:6710) 直接合成 owner 身份放行（serveRequireAdmin 白名单含 "owner"，/api/audit scope=all 只挡 role==="user"，故管理员配置与全量审计同样穿透）。
- 修复方案：在 serveAuthGate 里把 TENANT_MODE 纳入闸门判据：usersState.store 非空（租户模式）就要求 plan.mode==="password"，否则直接拒绝启动并提示「已存在用户库但未提供控制台口令，请用 --auth-password 指定 admin 口令」；另在 /api/auth/login 免鉴权分支(:6788)加 TENANT_MODE 判断，双保险。
- 回归验证：真实 CLI 端到端复现：阶段1 `serve --auth-password X` 注册两个租户（users.json 达 3 用户）；阶段2 同 workspace 不带口令重启 → 启动日志同时出现「租户模式…」与「未启用鉴权」，无 Cookie 探测 /api/auth/status→200{authRequired:false}、/api/admin/settings、/api/admin/overview、/api/audit?scope=all 全 200，错误口令登录 → 200。回归断言：`curl -s localhost:PORT/api/admin/settings` 不带 Cookie 必须 401。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确，读码+真实 CLI 端到端双重证实。复核补充：/api/auth/login 免鉴权分支比发现所述更严重——mode!=="password" 时口令根本不校验即 200 {authRequired:false}；修复方向可行但有时序细节（serveAuthPlan 调用点 :8613 早于用户库加载 :8641，需先把 loadUsersStore 提到闸门之前）；该构建无 /api/admin/users、/api/admin/audit 路由（404），审计实际暴露面是 /api/audit?scope=all。暴露边界：默认仅回环，直接可利用面限于本机用户/进程/隧道，但租户模式的设计目的即用户间数据隔离，任一本地请求即可读全部租户数据+管理员配置+审计并以 owner 身份操作且无任何告警，high 合理。
- 实施备注：已实施（[node 第1轮 serve-F1]：loadUsersStore 探测提前到闸门决策之前，新增纯函数 serveTenantAuthError（有用户库强制 password 模式否则返 2），/api/auth/login 免鉴权分支加 TENANT_MODE 双保险，usage 注明契约变更）。

#### NSC-F2 · /api/logs 对 taskId 无归属校验，跨租户日志全文泄露
- 原始编号：node-serve-console-node-serve-console-F2
- 位置：doubao_session_tool.mjs:8061（taskId 未过 ACL 直接下发）、:7811（match 对 taskId 短路）
- 类别：security
- 严重度：high
- 现象：普通租户 B 用 `GET /api/logs?task=<A 的 taskId>` 拿到 200，SSE 流里回放了 A 的账号（acc-2）任务日志全文——包含「④ 验证层」步骤行、[package] 提示等属于 A 的业务内容；回放循环与实时推送 sink 共用同一个 match 闭包，运行中任务的新日志同样会流给越权方。
- 触发条件：租户模式下，任一已登录普通用户从任何渠道获得他人 taskId（形如 t-<base36时间>-<序号>，可从日志/分享/枚举获得），请求 /api/logs?task=<id>。
- 根因：/api/logs 分支(:8053-8061) 只对 logAccount 按身份收窄，对 taskId 参数没有任何归属校验；handleServeLogs 的 match(:7810-7817) 又是 `if (taskId) return line.taskId === taskId` 的短路——taskId 一旦非空就直接放行该任务的日志，账号隔离被完全绕过。
- 修复方案：在 /api/logs 分支里对 taskId 做归属校验：`taskById` 查不到或（identity.role==="user" 且 t.accountId !== identity.accountId）→ 403；或在 match(:7810) 里把 taskId 与调用身份交叉核对。
- 回归验证：租户 A 提交 /api/verify 得 taskId；租户 B 带自己的会话 Cookie 请求 /api/logs?task=<该 id>，断言 403 且响应体不含任何 data: 帧；A 自己请求仍 200。复核实测：bob 请求 admin 任务 → 200 回放 3 帧泄漏全文；伪造 taskId 同样 200/0 帧（无 403/404）；`?account=all` 被正确收窄——缺口恰只在 taskId 分支。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因描述准确，已用全新实例实弹复现越权（第一版复现误连到环境中已存在的其它实例，已换空闲端口重跑）。只读信息泄露、不涉及删除/写操作，high 合理。
- 实施备注：已实施（[node 第1轮 serve-F2]：/api/logs 的 task 入口校验（不存在含已淘汰→404，存在非本人→403），sink 复用同一 match；selftest 断言本人 200 回放 / 他人 403 无 data: 帧 / 伪造 404）。

#### NSC-F3 · 用户/账号管理接口用黑名单式角色闸，新增角色静默放行
- 原始编号：node-serve-console-node-serve-console-F3
- 位置：doubao_session_tool.mjs:8174（/api/users 组）、:8124（/api/accounts/update|remove）
- 类别：security
- 严重度：medium
- 现象：用户管理四个接口与账号改名/移除接口用 `if (identity && identity.role === "user")` 拦截，只有角色恰为 "user" 才被挡。这与同文件 :6738-6747 明确记载的「白名单式而非黑名单式」设计相悖——新增角色会被静默放行。复核实测：auditor（role="auditor"）可登录并 GET /api/users→200、POST /api/users/reset(admin)→200（服务端日志「管理员已重置 admin 的密码」，响应体还把临时密码返回）、/api/users/status→200 禁用用户、/api/accounts/update→200 改名——等同管理员接管路径。
- 触发条件：注册表里出现 role 既不是 "admin" 也不是 "user" 的身份（未来新增第三种角色、或用户库被手工编辑/从其他部署迁移而来）；tenantIdentityFor 原样拷贝 user.role、loadUsersStore 不校验 role 取值，触发条件可达成。
- 根因：:8172-8176 与 :8122-8126 用反向拦截（黑名单），而 SERVE_ADMIN_ROLES(:6742) 与 serveRequireAdmin(:6743) 已提供正确的白名单实现却未复用（:6739-6740 注释明确点名了黑名单的失效场景）。
- 修复方案：换成 `if (serveRequireAdmin(res, identity)) return true;`（与 :8316 /api/admin/* 同范式）；复核 8098(/api/accounts)、8081(/api/publish) 同类内联判断统一收口。
- 回归验证：构造 users.json 含 role="auditor" 且能登录，断言 GET /api/users 与 POST /api/users/reset 均 403；admin 回归可正常访问。复核实测（干净工作区复跑）：auditor GET /api/users→200（漏洞）、GET /api/admin/settings→403（白名单正常），缺陷精确隔离在两处内联黑名单。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确。两处精确化：8098/8081 实际是白名单式写法且 auditor 已被正确 403，收口属一致性重构而非现行漏洞，真正漏洞只有 :8124 与 :8174 两处；实测 auditor 可重置 admin 密码并拿到临时密码、可禁用/改绑任意用户——medium 偏低估（至少 high 边缘，若用户库来自迁移/手工编辑则确定可复现）。
- 实施备注：已实施（[node 第1轮 serve-F3]：/api/users 组与 /api/accounts/update|remove 改 serveRequireAdmin 白名单闸；selftest 断言 auditor 六端点全 403、admin 六端点实跑全 200（remove 用一次性账号））。

#### NSC-F4 · 「已禁用/锁定」用户登录快 40 倍，响应时间侧信道
- 原始编号：node-serve-console-node-serve-console-F4
- 位置：doubao_session_tool.mjs:6801、:6807
- 类别：bug
- 严重度：medium
- 现象：同一实例内测量登录耗时：用户不存在 / 存在错口令 / 对口令已被 dummy scrypt 拉平（~60-75ms），但「存在但被禁用（或处于 lockedUntil 窗口内）」的用户只要 ~2-3.5ms——比其它情况快约 40-50 倍，等于用响应时间直接宣告「这个用户名存在且已被禁用/锁定」。四条失败路径响应体完全一致，唯一可区分的信号就是耗时。
- 触发条件：租户模式下对已被禁用（或 lockedUntil 窗口内）的用户名反复 POST /api/auth/login 并计时（单次探测即可区分；IP 级限流不能抵消——同一 IP 可用不存在的用户名作对照，分布式 IP 更可完全绕过限流）。
- 根因：:6801 的 `if (!user || userLoginBlocked(user))` 把「已锁定/禁用」与「用户不存在」合并进同一早退分支，而 :6807 的耗时对齐只对 `!user` 执行 authDummyScrypt()——blocked 路径直接跳过，没有任何等价计算补偿。
- 修复方案：对「禁用/锁定」用户同样调用 authDummyScrypt()（:6807 条件改为 `if (!user || userLoginBlocked(user))`），保证不存在/已禁用/正常三条路径都跑一次 scrypt。
- 回归验证：固定 IP 下对三类用户名各发 5 次登录，断言耗时同量级（max/min < 3）。复核实测：禁用 2.4-3.5ms、锁定 1.9-2.2ms vs 其它 61-75ms（39.6 倍）；打补丁后四条路径 61-95ms（1.5 倍），响应体仍完全一致。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因定位准确（机器相关数值略有出入属正常，量级与结论一致；补丁中重复调用 userLoginBlocked 是安全的——lockedUntil 已过期的会在 :6801 首次调用时被清零）。复核以临时驱动脚本等效验证了断言在修复前失败/修复后通过。
- 实施备注：已实施（[node 第1轮 serve-F4]：登录 blocked 分支统一无条件 authDummyScrypt()；[门禁反馈轮] 断言从 max/min 改为「丢弃首个预热样本 + 三类中位数比值 <3」且每类独立 IP 段，连续两轮 selftest 实跑通过）。

#### NSC-F5 · SSE「断线补发」回执在首连也出现且文案与实际相反
- 原始编号：node-serve-console-node-serve-console-F5
- 位置：doubao_session_tool.mjs:7844（fromSeq>0 判重连）、:7847（lost 计算）
- 类别：bug
- 严重度：low
- 现象：SSE 日志流的「断线补发」回执在非重连场景也会出现，且文案与实际情况相反：首连时客户端 UI 显示「日志: 已补发 0 条（另有 N 条超出日志缓冲 1000 条已丢失）」，而日志其实一条没丢。
- 触发条件：打开控制台日志现场，在服务端已产生超过环形缓冲容量（1000 条）日志后断开再重连；或任何首连时 lastEventId 查询参数/头残留的场景。
- 根因：:7844 用 `if (fromSeq > 0)` 判定「这是重连」，而 fromSeq 同时来自 req.headers['last-event-id'] 与查询参数；:7847 的 lost = oldestSeq-1-fromSeq 在「客户端已收到全部历史、环形缓冲恰好整段晚于 fromSeq」时仍算出正数——首连时若客户端曾因 401 等断开过一次，Last-Event-ID 已存在而服务端视角这是「第一次成功建流」，于是补发 0 条却报告丢失。
- 修复方案：「本次请求是否重连」改按 req.headers['last-event-id'] 判定（浏览器重连必带），查询参数仅在头缺失时兜底；或 fromSeq>0 时先比对 logRing 是否仍包含 fromSeq 对应的行再决定发 resumed 帧。
- 回归验证：首连 /api/logs（不带 lastEventId）后读取 resumed 帧断言不存在；再以最新 Last-Event-ID 重连，断言 resumed 存在且 lost=0、replayed=0。
- 复核状态：待验证（unconfirmed）
- 实施备注：部分实施（[node 门禁反馈轮 serve-F5]：④判定钉住——selftest 新增「首连无 resumed 帧」与「带最新 Last-Event-ID 重连 lost=0 且 replayed=0」两条断言（并修复了测试自身两处取 seq 口径）；拉模型根因改造仍在待办 left）。

#### NSC-F6 · `/api/tasks?account=all` 跨账号读（复核不认定缺陷）
- 原始编号：node-serve-console-node-serve-console-F6
- 位置：doubao_session_tool.mjs:8380
- 类别：bug
- 严重度：medium
- 现象（原发现）：遗留单口令模式下 /api/tasks 的可读范围由查询参数决定：`?account=all` 可跨账号读全部任务历史，而同样的越权在 /api/audit(:8289-8295) 与 /api/logs(:8055) 都被按身份收窄了——三处策略不一致。
- 触发条件（原发现）：以 --auth-password 启动但未生成 users.json 的工作区，请求 GET /api/tasks?account=all 或 ?account=<任一账号 ID>。
- 根因（原发现）：:8380 只对 role==="user" 收窄成 identity.accountId，对 role==="owner"（遗留模式身份）不做任何限制，accountId 直接采信 u.searchParams。
- 修复方案（原发现）：统一改为按身份派生，或直接复用 resolveAccountId(u)。
- 回归验证（原发现）：断言 /api/tasks?account=<他人账号> 与 ?account=all 均按身份收窄，与 /api/audit 行为一致。
- 复核状态：待验证（unconfirmed）
- 复核结论：**复核不认定为真实缺陷**。现象层面的代码行为属实（?account=all 确实返回全部任务），但排查的核心主张不成立：① 触发场景的身份判定错误——--auth-password 且无 users.json 启动时 cmdServe 会 bootstrapUsersStore 创建 role="admin" 用户并置 TENANT_MODE=true，role==="owner" 的遗留登录分支被引导堵死不可达；② 「三处策略不一致」不成立——/api/audit、/api/logs、/api/tasks 是同一条「只收窄 role==="user"」策略，同一 admin 身份下 /api/audit?scope=all 实测同样返回全量；③ 该行为是文档化设计（:6630 注释「遗留单口令模式: 不过滤账号」、:6729-6730 ACL 注释、selftest 固化的边界正是 user→403/admin→放行）；④ 修复建议的条件 `role==="owner" && !canSeeAll` 恒为 false（死逻辑），回归断言对 /api/audit 自身都不成立。条目按材料保留仅供追踪，处置以复核结论为准。
- 实施备注：未实施（按复核结论不构成缺陷，无需修改）。

#### NSC-F7 · 任务列表 limit 参数把 0/负数/非数字当「不限条数」
- 原始编号：node-serve-console-node-serve-console-F7
- 位置：doubao_session_tool.mjs:8381（解析）、:4751（listTasks）
- 类别：bug
- 严重度：low
- 现象：任务列表接口的 limit 参数把 0/负数/非数字一律当作「不限条数」：实测 limit=0、limit=abc、limit=-5 都返回全部 3 条任务，而 limit=1 只返回 1 条。任务历史上限 200 条，等于一个参数就能把全部任务记录（含 params 里的 targets/会话 ID）一次性吐出。
- 触发条件：GET /api/tasks?limit=0（或 -1、abc）。
- 根因：:8381 `Math.max(0, parseInt(...)||50)` 只钳下限不钳上限，0 与负数原样传给 listTasks；listTasks(:4751) 的 `limit > 0 ? slice : 全量` 把 limit<=0 解释为返回全部；非数字经 parseInt 得 NaN、Math.max(0,NaN) 仍是 NaN，NaN>0 为 false 走全量分支。
- 修复方案：limit 解析后加钳制 `Math.max(1, Math.min(1000, parseInt(...)||50))`（与 :8292 /api/audit 一致）；listTasks 的「非正数返回全部」语义改为「非正数一律取默认值」。
- 回归验证：造 3 条以上任务历史，断言 limit=0 / abc / -5 都返回默认 50 条以内的截断结果。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 serve 小修批 F7]：limit 钳 1..1000 回退 50；[补完·node ②] listTasks 内部非正数 limit 取默认 50 兜底）。

#### NSC-F8 · 反复打包压缩包体积逐次翻倍（自我嵌套）
- 原始编号：node-serve-console-node-serve-console-F8
- 位置：doubao_session_tool.mjs:7338（downloads 入包）、:7350（产物写回同一目录）
- 类别：bug
- 严重度：medium
- 现象：反复点「打包我的数据」，压缩包体积逐次翻倍：实测同一工作区连打三次，count 从 2→3→4，size 从 497B→1040B→1886B，下载目录里同时堆着 3 个 doubao_workspace_*.zip。
- 触发条件：对同一账号连续调用 POST /api/workspace/package（前端按钮可重复点击，无次数限制）。
- 根因：collectWorkspaceEntries(:7302-7341) 用 putDir 把 downloads/ 整个目录纳入打包清单(:7338)，而 packageWorkspace(:7350) 产出的新 zip 又写进同一个 downloads/——下一次打包把此前所有产物读进来，形成自我嵌套（pkStamp 进程内自增序号保证每次新文件名，旧包永不覆盖）。复核补充：packageExports(:1450-1462) 与 autoPackage(:1465-1467) 的自动产物同样写进 downloadDir，也会被扫进后续整包，触发面比发现描述更广。
- 修复方案：三选一：(a) putDir 跳过 *.zip；(b) 新包先写临时目录再 rename；(c) 打包前排除 downloads/ 既有 doubao_*.zip。推荐 (a)+(c) 并补注释。
- 回归验证：在一个有 1 个旧 zip 的工作区里连续调两次 /api/workspace/package，断言第二次的 count 不大于第一次（不含任何 .zip），且 size 不随打包次数单调膨胀。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（复核复现 count 3→4→5、size 723B→1358B→2383B，增长模式一致；措辞精确化：新 zip 不会包含「自己」（收集早于写入），但必然包含此前所有产物）。
- 实施备注：已实施（[node 第1轮 serve-F8+A8]：putDir 跳过 *.zip 防自我嵌套；buildZip 拆 zipEncodeEntry/zipFinish 单一格式真相并新增 buildZipAsync（zlib 异步线程池+每 4 条让出事件循环）全链异步化；新增 admitPackage Limiter（并发 1+队列 2、同账号互斥 409、bypass fail-closed）接入两个打包路由；[门禁反馈轮] selftest 补「预置旧 zip 连打两次 count 不增/中央目录无 .zip/size 不膨胀」与「buildZipAsync 期间事件循环抖动 <800ms」断言）。

#### NSC-F9 · 下载路径含孤立 % 返回 500 而非 4xx
- 原始编号：node-serve-console-node-serve-console-F9
- 位置：doubao_session_tool.mjs:7979
- 类别：bug
- 严重度：low
- 现象：下载路径含单个 % 时返回 500（Internal）而非 4xx：实测 GET /download/default/% 与 /download/default/%zz.zip 均 500，且服务端日志把它记成「处理失败」。同形的正常转义（%2e%2e%2f）则被 :7994 的文件名白名单正确挡成 400。
- 触发条件：GET /download/<任意含孤立 % 的路径>。
- 根因：:7979 `rest.split("/").map(decodeURIComponent)` 对畸形百分号转义直接抛 URIError，而该调用位于 serveRouteInner 同步段，异常一路冒泡到 serveRoute 的 catch 被当成 500。
- 修复方案：serveDownload 里对每个片段单独 try/catch，畸形转义返回 400「下载路径含非法百分号转义」。
- 回归验证：对 /download/default/%、/%zz.zip、/%2e%2e 三个路径断言全部返回 4xx 且服务端不出现 ERROR 级日志。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 边界加固③]：serveDownload 每段 decode 独立 try/catch 返 400、无回显无 ERROR 日志；[门禁反馈轮] 检查改为自布置 serve 状态（不依赖租户块清理后的残留），断言 400 且响应体无栈片段）。

#### NSC-F10 · taskLogRings「每任务独立保留」从未被读取
- 原始编号：node-serve-console-node-serve-console-F10
- 位置：doubao_session_tool.mjs:7837（回放读全局环）、:4530（taskLogRings 只写不读）
- 类别：missing
- 严重度：medium
- 现象：任务日志只看全局 1000 条环形缓冲：taskLogRings(:4530) 与 TASK_LOG_MAX(:4528) 已实现「每任务独立保留 500 行」，但 handleServeLogs 回放时读的是全局 logRing(:7837) 而非任务队列——taskLogRings 写满后只在淘汰/清空时被 delete(:4557)，从未被读取。任务一多，单任务历史仍被全局缓冲挤掉。
- 触发条件：服务运行久了、日志总量超过 1000 条后，用 /api/logs?task=<旧任务 id> 或前端「查看日志」按钮回看该任务历史。
- 根因：taskLogRings 只写不读（emitLog :4543-4546 维护，dropTaskLogs :4557 清理，无任何 get）；handleServeLogs(:7837) 的回放与 sink 过滤都基于全局 logRing，任务视图只是全局环上的一个过滤器。
- 修复方案：环形淘汰改按 (taskId, seq) 双索引：每个 taskId 维护独立环形队列（复用已存在但从未被读取的 taskLogRings），handleServeLogs 的 match 直接查该队列；全局视图保留现有 logRing。
- 回归验证：连续跑 30 个短任务使 logSeq 超过 1000，然后 GET /api/logs?task=<第一个任务 id>，断言仍能回放该任务的全部 step 行（不受全局 1000 条上限影响）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 serve-F10]：handleServeLogs 回放优先读 taskLogRings 独立环（空环回退全局环）；[门禁反馈轮] selftest 塞 600 行任务日志+1100 行全局填充后断言 ?task= 仍回放满 500 帧）。

#### NSC-F11 · /api/tasks 的 count 字段与 tasks.length 不一致
- 原始编号：node-serve-console-node-serve-console-F11
- 位置：doubao_session_tool.mjs:8383
- 类别：bug
- 严重度：low
- 现象：接口响应的 count 字段与 tasks 数组长度不一致：实测 3 条任务全部属于 default 账号，请求 ?account=all&limit=1 时 count=3 而 tasks.length=1。前端 loadAdminTasks(:5705) 与 renderTasks 用的是 d.tasks.length，count 未被消费，但任何按 count 做分页/统计的调用方都会算错。
- 触发条件：GET /api/tasks?limit=<小于任务总数>（任意账号过滤叠加 limit 时）。
- 根因：:8383 `count: tasks.size` 取的是内存 Map 的总条目数，而 tasks 是 listTasks 按 accountId/limit 过滤截断后的结果，两个数字语义不同。
- 修复方案：改用过滤后的长度 `count: list.length`；若确需全局数，另起字段名如 totalTasks 以免歧义。
- 回归验证：造 N 条任务，断言 ?limit=1 时 count === tasks.length === 1；不带 limit 时 count === tasks.length。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 serve 小修批 F11]：count 改过滤后长度）。

#### NSC-F12 · 高危重置的审计记录不可用（scope 记错字段 + 失败不落审计）
- 原始编号：node-serve-console-node-serve-console-F12
- 位置：doubao_session_tool.mjs:8449
- 类别：bug
- 严重度：medium
- 现象：(a) error 字段写的是 body.deep，而前端传的是 scope:"deep"/"data"（:6437），body.deep 永远 undefined，于是 deep 与 data 重置在审计里长得一模一样（复核实测两条成功重置的审计除 ts 外完全一致：`{"action":"workspace.reset","target":"all","error":""}`）；(b) 重置失败（409/500）时 :8449 在 await 之后根本执行不到，失败的重置完全不落审计（复核实测非法 scope→400、不存在账号→404、真实 409 三种失败路径审计行数前后不变）。补充：target 也不准确——未指定账号只重置 default 时审计记 "all"（apiReset :7567 把缺省解析为 defaultAccountId）。
- 触发条件：调用 POST /api/reset（任一 scope）后 GET /api/audit 查看记录；或在有任务执行时调用 /api/reset 触发 409。
- 根因：:8449 的 error 取值用错字段名（body.deep 而非 body.scope），且整条 auditRecord 位于 `await apiReset(body)` 之后——apiReset 的 busy 校验(:7576-7580) 与 failures 校验(:7619-7623) 都是 throw，异常冒泡到 serveRoute catch，审计被跳过。
- 修复方案：把 :8449 挪到 apiReset 成功返回之后（或包一层 try/finally 保证失败路径也留痕），并给 scope 专门字段（auditRecord(..., {scope: body.scope, error: failures})）；target 记实际值。
- 回归验证：① scope:"deep" 成功重置后读 audit.jsonl 断言能区分 deep/data；② 有任务运行时发 /api/reset 触发 409，断言 audit.jsonl 出现 failure 记录。复核实测两条回归在修复前均失败（缺陷坐实）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确，severity medium 合理（属高危操作的审计/可观测性缺陷，非数据丢失或越权）。
- 实施备注：已实施（[node 第1轮 serve-F12]：/api/reset 审计挪入 try/catch/finally（失败也留痕）、scope 取解析后 body.scope 专门字段、target 记 rc.accounts 实际值、verify-ticket 403 预检拒绝同样落审计；selftest 断言 deep 失败与 data 成功可区分）。

#### NSC-F13 · 账号注册表跨写者静默互相覆盖（serve 内存快照 + CLI 第二写者）
- 原始编号：node-serve-console-node-serve-console-F13
- 位置：doubao_session_tool.mjs:8115（/api/accounts POST）、:8157（/api/accounts/remove）
- 类别：bug
- 严重度：medium
- 现象：账号创建/移除走的是进程内存里的 serveState.registry，没有任何文件锁或重读：两个 serve 进程指向同一 root（或 CLI 的 account add 与控制台同时运行）时，后写者会把先写者的账号整段抹掉。复核实测：控制台建 A→CLI 建 B→控制台建 C，磁盘只剩 [default,A,C]——B 被静默抹掉，且 C 复用了 B 的 acc-3 与端口（唯一性校验只看过期内存）；双 serve 变体同样互相顶替，两个请求均返回 ok:true，无任何报错。
- 触发条件：同一工作区被两个 serve 实例（或 serve 与 CLI `account add/remove`）同时操作。
- 根因：addAccount(:1150-1169)/removeAccount(:1172+) 都直接改传入 reg 并 saveRegistry（tmp+rename 整文件覆盖）；cmdServe 在 :8586 loadRegistry 一次后长期持有该对象，运行期不再与磁盘同步；无任何文件锁。用户库/配置不会有两个写者，账号注册表会（CLI 是第二个写者）。
- 修复方案：让 addAccount 在写盘前重新 loadRegistry(root) 合并（read-modify-write），或在 serveState.registry 与磁盘不一致时拒绝并提示重启。
- 回归验证：起两个 serve 指向同一 root 分别建账号 A、B，断言 accounts.json 里 A、B 都在（或第二个请求明确报错要求重启）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（行号精确、内存快照/读写模型/CLI 第二写者均属实；finding 的回归断言两种分支都不成立——丢失是静默的）。修复补充：合并必须原地更新 serveState.registry（约 10 处直接读该对象）；单纯重读仍有两进程 TOCTOU 窗口，「检测不一致拒绝并提示重启」是更稳妥的最小修复。
- 实施备注：已实施（[node 第1轮 serve-F13]：新增 registryWrite（写盘前重读磁盘最新、账号集不一致 log.warn 以磁盘为准、原地替换 serveState.registry）接入 /api/accounts POST/update/remove 与 /api/users POST 四处写路径）。

#### NSC-F14 · 前端把「凭据不对」的 401 一律当「会话过期」踢登录遮罩
- 原始编号：node-serve-console-node-serve-console-F14
- 位置：doubao_session_tool.mjs:5339（前端 post()）
- 类别：quality
- 严重度：low
- 现象：改密时旧口令输错，界面会把用户当成会话过期踢到登录遮罩：服务端对「旧密码不正确」返回的是 401 + {error:"旧密码不正确"}，而前端 post() 对任何 401 一律 showLoginGate("会话已过期，请重新登录")。
- 触发条件：在「修改密码」浮层里填错当前口令，点「保存新口令」。
- 根因：:5339 把 HTTP 401 一律解释为「会话过期」，但服务端在旧密码错、口令复核失败、/api/auth/me 未登录等多处复用 401 表达「凭据不对」，与「会话失效」是两种语义。
- 修复方案：401 处理按端点区分：只有 /api/auth/* 与 /api/status 的 401 才弹登录遮罩；其它端点出现 401 时按 r.data.error 原文 showMsg 到对应面板，不动 loginGate。
- 回归验证：登录后打开改密浮层输入错误旧口令提交，断言界面显示「旧密码不正确」且登录遮罩不弹出、当前会话不被断开。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 serve 小修批 F14]：前端 post() 仅对 /api/auth/* 与 /api/status 的 401 弹遮罩；[补完·node ①] 补 post() 分支 selftest 源码断言）。

#### NSC-F15 · 全部响应缺安全响应头（nosniff / X-Frame-Options / CSP / Referrer-Policy）
- 原始编号：node-serve-console-node-serve-console-F15
- 位置：doubao_session_tool.mjs:6494（serveJson 响应头）、:8024（HTML 响应头）
- 类别：missing
- 严重度：low
- 现象：所有响应（含内嵌控制台 HTML 与全部 JSON）都不带 X-Content-Type-Options / X-Frame-Options / CSP / Referrer-Policy。控制台页面可被第三方站点 iframe 嵌套（点击劫持），JSON 接口也缺 nosniff 兜底。
- 触发条件：任意请求；点击劫持需用户先被诱导访问攻击者页面（L1 同源守卫只挡服务端请求头，挡不住浏览器侧 iframe 嵌套）。
- 根因：serveJson(:6494-6498) 与 :8024 的 writeHead 只设置了 Content-Type 与 Cache-Control；模块内搜不到 X-Frame-Options / Content-Security-Policy / nosniff 字样。
- 修复方案：在 serveRoute 入口统一 setHeader("X-Content-Type-Options","nosniff")、("Referrer-Policy","no-referrer")、("X-Frame-Options","DENY")（或 CSP frame-ancestors 'none'），CONSOLE_HTML 再补一条 CSP。
- 回归验证：curl -i localhost:PORT/ 与 /api/status，断言响应含三头；外部页面 iframe 控制台地址被拒。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 serve-F15]：serveRoute 入口统一 nosniff/DENY/no-referrer 三头 + 控制台 CSP（script-src 'self' 'unsafe-inline' + frame-ancestors 'none'），selftest 断言三头与 CSP，check_fe/fe_tabcheck 全绿）。

#### NSC-F16 · 「正在重置」闸门三套写法并存
- 原始编号：node-serve-console-node-serve-console-F16
- 位置：doubao_session_tool.mjs:8113、:8199
- 类别：quality
- 严重度：low
- 现象：同一个「正在重置」闸门在代码里有三套写法：/api/publish(:8084)、任务提交(:8481)、/api/login/*(:8459)、/api/probe(:8467)、/api/workspace/package(:8303) 走 serveSubmitBlocked；/api/accounts POST(:8113) 与 /api/users POST(:8199) 却各自内联 `if (serveState.resetting)` 并返回不同 error 文案。
- 触发条件：清空/重置执行期间调用 /api/accounts 或 /api/users。
- 根因：serveSubmitBlocked(:7957-7963) 已封装该判断，但 :8113/:8199 写成时未复用它，属复制粘贴漂移；前端 showSubmit(:5867) 只对 409 做统一提示，掩盖了不一致。
- 修复方案：把 :8113 与 :8199 的 resetting 判断换成 serveSubmitBlocked(res) 复用（统一文案与 409）；/api/accounts/remove 前也补同一次调用。
- 回归验证：重置进行中分别打 /api/accounts、/api/users、/api/scan，断言三者的状态码与 error 字段一致。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 serve 小修批 F16]：两处 resetting 复用 serveSubmitBlocked）。

#### NSC-F17 · renderPackage 兜底字段与快照链路不一致（查证后无需改）
- 原始编号：node-serve-console-node-serve-console-F17
- 位置：doubao_session_tool.mjs:6044（前端 renderPackage）
- 类别：quality
- 严重度：low
- 现象（原发现）：下载链接的兜底分支引用了不存在的字段：renderPackage 在 pkg.url 缺失时拼 `/download/<账号>/<encodeURIComponent(pkg.file || pkg.name)>`，而 /api/status 的 packagesList(:7426) 与 packageExports(:1461) 返回的都是 name 而不是 file——只有 /api/package 与 /api/workspace/package 的路由响应额外带 file，快照链路的下载连通性未验证。
- 根因（原发现）：同一概念在三条链路上字段名不统一（快照 name、打包接口 file、前端同时兼容两者但漏掉「快照链路只有 name」这一路的验证）。
- 修复方案（原发现）：把 el 上的属性收进局部变量统一兼容，或服务端返回统一成 { file, name }。
- 回归验证（原发现）：latestPackage 只有 name（无 url/file）时渲染，断言生成的 href 是 /download/<账号>/<name> 且可 200 下载。
- 复核状态：待验证（unconfirmed）
- 实施备注：查证后无需修改（[node 第1轮 serve 小修批 F17]：renderPackage 查证已是 pkg.file||pkg.name，无需改；[补完·node ⑧] 补 F17 源码断言钉住）。

## 四、node-cli-entry —— CLI 入口（8 条：高 1 · 中 1 · 低 6）

#### NCE-F1 · reset / init --force 按注册表派生路径 rmrf，可删注册表根之外的任意目录
- 原始编号：node-cli-entry-node-cli-entry-F1
- 位置：doubao_session_tool.mjs:1522-1526（reset --deep 删 profileDir）、:1496+1482-1491（reset --data 的工作区路径）、:3034-3037（init --force 同源）；对照 :1183-1188（account remove --purge 的容器校验）、:1100-1102（loadRegistry 只补缺、不校验）
- 类别：security
- 严重度：high
- 现象：reset（含默认的 --data 与 --deep）和 init --force 会把注册表里 accounts.json 派生的 workspaceRoot/profileDir 直接 path.resolve 后 rmrf，既不看是否为 <root> 的严格子路径，也不看是否为盘根；而 account remove --purge 对同一份注册表状态会拒绝执行。实测：profileDir 改成注册表根之外的绝对路径后 `reset --deep --yes` 返回 0 并把该外部目录递归删除；acc-2 的 workspaceRoot/profileDir 改成外部路径后 `reset --account acc-2 --deep --yes` 删掉外部 ws 的 manifest/links/raw/exports 与整个 profile，而同一状态下 `account remove acc-2 --purge --yes` 抛「拒绝移除账号…不在注册表根…之内」并保留目录。
- 触发条件：accounts.json 中 workspaceRoot 或 profileDir 为绝对路径、含 ../ 的相对路径，或被旧版/外部工具写成宿主任意目录；随后执行 reset --data / reset --deep / reset --all-accounts / init --force（reset 默认目标就是 default 账号，一条 `node doubao_session_tool.mjs reset --deep --yes` 即可触发）。
- 根因：clearBusinessData/cmdInit 信任注册表字段，未复用 removeAccount:1183-1188 已有的容器校验（≠注册表根、≠文件系统根、必须是 <root> 严格子路径）；loadRegistry:1097-1103 也只补齐缺失字段、不校验路径归属。v1.0.0 的容器修复只落在 removeAccount 一处，代码注释自述的威胁模型（accounts.json 被手改/旧版写入成绝对路径）在 reset 路径上仍然敞开。
- 修复方案：在 clearBusinessData 与 cmdInit 枚举待删路径后统一过一道 assertInsideRoot（复用 removeAccount 判据，报错文案同款「疑似 accounts.json 被改坏；请先手工修正 workspaceRoot/profileDir」），不满足即中止整个 reset/init 并返回非 0；更稳的做法是在 loadRegistry 载入时就把 workspaceRoot/profileDir 归一化为 <root> 之内并拒绝越界值。
- 回归验证：复核 5 个探针实测：① 外部 profileDir → `reset --deep --yes` exit 0、victim 目录整树不存在；② 外部 ws → `reset --account acc-2 --deep --yes` 外部 ws 内容被删；③ 同一坏注册表下 `account remove --purge --yes` exit 1、目录完整保留（同状态不同语义对照）；④ workspaceRoot 外部绝对路径 → `init --force` 把外部 ws 清空并注入样例；⑤ workspaceRoot="../outside" 相对路径越界 → `reset --data --yes` 删到 root 之外。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确，等价于任意目录递归删除（rmrf=fs.rmSync recursive:true），且 clearBusinessData 头部注释自述的「只删白名单内、且位于该账号工作区之下的路径」安全属性在代码中并未实现。触发面比发现更宽一点：--profile-dir 指定 root 外目录时 defaultRegistry(:1042-1049) 会把该绝对路径原样写进 accounts.json，即「合法 CLI 用法」本身就能制造越界注册表值。
- 实施备注：已实施（[node 第1轮 cli-F1]：defaultRegistry 对外部 --profile-dir 登记 profileDirExternal:true，新增 resetPathGuardReason/outsideBusinessPaths（removeAccount 同判据）接入 cmdReset（确认前拒绝返 2）、clearBusinessData belt（apiReset 同受保护）与 main 的 init --force；selftest 覆盖越界拒绝 + 外部目录保留 + 带标记照删 + 正常注册表不回退 + remove --purge 一致拒绝）。

#### NCE-F2 · `run --auto --collector cdp --auto-delete` 全程无确认即真实删除
- 原始编号：node-cli-entry-node-cli-entry-F2
- 位置：doubao_session_tool.mjs:9021-9030（main 分发 cmdRun，未传 values.yes）、:3256-3258（cmdRun 以 yes:true 直调 cmdDelete）；对照 :3132-3136（cmdBatch 的 DELETE 闸门）
- 类别：bug
- 严重度：medium
- 现象：`run --auto --collector cdp --auto-delete`（真实网页模式）对已验证会话执行不可逆的云端删除，全程没有任何 DELETE/确认提示；而同源的 `batch --collector cdp` 在 live && !dryRun && !yes 时会先打印警告并要求键入 DELETE。cmdRun 里 values.yes 根本没被传下去，usage() 也从未说明 run 免确认，与 serve 日志自称的「危险操作…前后端都要求键入 DELETE」(:8719) 以及 cmdBatch 注释里「误敲一条命令就造成不可逆的云端数据损失」的修复理由(:3129-3131) 直接矛盾。
- 触发条件：按 usage :8816-8817 宣传的写法执行（未加 --dry-run、未加 --yes），已导出验证通过的全部会话被立即从豆包云端删除。
- 根因：v1.1.0 给 cmdBatch 补了 live 删除的交互闸门(:3132-3136)，但把 cmdRun 的自动删除闸门完全交给 --auto-delete 旗帜本身：effAutoDelete 为真后直接 cmdDelete(..., yes:true, by:"auto")，confirm(:1580) 的 yesFlag 在 isTTY 检查之前短路确认；main:9021-9030 也没有把 values.yes 传给 cmdRun。--yes 是全局选项、能解析但空转——用户连显式确认的途径都没有。
- 修复方案：在 cmdRun 的 effAutoDelete 分支前复用与 cmdBatch 相同的闸门（live && !dryRun && !yes → 警告 + confirm("DELETE")），并让 main 把 values.yes 透传下去；usage 补注「真实删除前需键入 DELETE 或 --yes」。
- 回归验证：复核实测：与 main 完全一致的 cmdRun 参数（auto/live/autoDelete:true, dryRun:false, 无 yes）→ rc=0、deleteSession 调用 1 次、云端 5→4，输出无任何确认提示也无非交互拒绝（证明确认被 yes:true 短路而非交互拒绝）；同参 cmdBatch → rc=1、deleteSession 0 次、云端仍 5，输出警告 +「非交互环境：请加 --yes」+「已取消」。两条路径对同一危险操作两套语义，复现证实。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确。补充：:8719 的措辞限于 [serve] 控制台且控制台自身确实强制执行（后端对 cdp-full 与 batch 均强校验 confirm:"DELETE"），严格说是 CLI run 路径与自家两处闸门不一致。severity=medium 合理：删除仅限 verified 会话且需显式 --auto-delete，但属不可逆云端数据损失且无任何确认。
- 实施备注：已实施（[node 第1轮 cli-F2]：cmdRun 新增 yes 参数与 live&&!dryRun&&!yes 的 DELETE 闸门（非交互 fail-closed 返 1），main 透传 values.yes，serve cdp-full 因 HTTP 层已强校验而显式带 yes，usage 补注；selftest 打桩 deleteSession 断言三态）。

#### NCE-F3 · `reset --data` 是死参数（main 从未读取 values.data）
- 原始编号：node-cli-entry-node-cli-entry-F3
- 位置：doubao_session_tool.mjs:8896（data 选项声明）、:9052（scope 只由 values.deep 决定）、:8847（usage 宣传 reset [--data]）
- 类别：quality
- 严重度：low
- 现象：usage() 宣传 `reset [--data]`，但 main 全程从未读取 values.data——`reset --data` 之所以「有效」只是因为 data 是默认 scope，Flag 本身是死参数：用户无法从任何输出区分「传了 --data」和「没传」。
- 触发条件：用户执行 `reset --data`（或与 --account/--all-accounts 组合），以为显式选择了业务级清空，实际传入的是一个被忽略的开关。
- 根因：parseArgs 里声明了 data 选项，但 cmdReset 的 scope 计算只判断 values.deep(:9052)，没有把 --data 作为显式声明来校验（例如与 --deep 同给时的冲突提示）。
- 修复方案：要么从 parseArgs 删除 data 选项、usage 去掉 [--data]；要么显式读取 values.data，在与 --deep 同给时给出「--data 与 --deep 二选一」的冲突报错，让 Flag 有可观测语义。
- 回归验证：断言 parseArgs 的 options 集合里不存在从未被读取的键；`reset --data --deep --yes` 有确定行为（当前静默取 deep）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 cli-F4+F3]：parseArgs options 抽 CLI_OPTIONS 单一事实源，reset 分支加 --data/--deep 冲突报错返 2；selftest 正则双向差集断言为空）。

#### NCE-F4 · 三个已实现的选项在 usage() 里完全没有出现
- 原始编号：node-cli-entry-node-cli-entry-F4
- 位置：doubao_session_tool.mjs:8875-8879（usage 的全局/网页参数行）、:8924（--doubao-url）、:8913（--whitelist）、:8934（--post-title）
- 类别：missing
- 严重度：low
- 现象：三个已实现、已被 main 消费的选项在 usage() 里完全没有出现：--doubao-url（透传 resolveCdpConfig，用于覆盖豆包 URL）、--whitelist（传给 cmdDelete 的额外白名单）、--post-title（传给 cmdPublish）。反向倒是对的——usage 宣传的选项都在 parseArgs 里存在且被读取。
- 触发条件：用户想给 delete 加额外白名单、给 publish 指定文章标题、或把流水线指向测试/镜像豆包站点时，从 --help 看不到这些开关，只能去读源码。
- 根因：usage() 的「全局参数 / 网页模式」段没有随 parseArgs 选项演进而更新。
- 修复方案：usage 补 `--doubao-url <URL>`（网页模式）、`--whitelist <ID|标题>`（delete，可重复）、`--post-title <标题>`（publish）。
- 回归验证：单测用源码正则抽出 usage() 文本中的 --选项 与 parseArgs options 键做双向差集，断言为空。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 cli-F4]：usage 抽 usageText() 补齐三个选项）。

#### NCE-F5 · --headless / --timeout 不随 run/batch/collect 下发，参数无声失效
- 原始编号：node-cli-entry-node-cli-entry-F5
- 位置：doubao_session_tool.mjs:8878（usage「网页模式」行）、:9001/:9008/:9010（headless 仅 login/probe/scan 消费）、:8948-8953/:8962（cdpOpts/acctCdp 不含 headless）
- 类别：missing
- 严重度：low
- 现象：usage() 把 `--headless` 与 `--timeout 600` 列为「网页模式」通用参数，但 main 只把它们传给 login/probe/scan；run/batch/collect 的 cdp 驱动由 collectorFor 构造，acctCdp(:1139-1147) 既不含 headless 也不含 timeout，resolveCdpConfig:1922 因此恒为 headless:false。`run --auto --collector cdp --headless` 会弹出可见 Chrome 窗口，`scan --timeout 60` 的 timeout 被静默忽略。
- 触发条件：在无显示器的服务器/远程会话里执行 `run --auto --collector cdp --headless` 或给 scan/probe 传 --timeout，参数无声失效。
- 根因：main 的 cdpOpts(:8948-8953) 没有纳入 headless/timeout，而 usage() 的「网页模式」行是按「所有网页命令通用」描述这两个开关的，文档与分发实现脱节。
- 修复方案：(a) 让 headless/timeout 进入 cdpOpts 并随 collectorFor/acctCdp 下发，使 run/batch/collect 也生效；(b) 或在 usage 明确标注「仅对 login/probe/scan 生效」。建议 (a)，无头跑全自动流水线是常见部署形态。
- 回归验证：断言 `run --auto --collector cdp --headless` 时 cdp 驱动拿到的 config.headless === true，以及 scan 的 --timeout 被 resolveCdpConfig 消费。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施，方案 (a)（[node 第1轮 cli-F5]：--timeout 语义定为 CDP 单次调用超时上限，resolveCdpConfig 新增 sendTimeoutMs（钳 30..1800，未传维持 60s 默认），CdpClient 实例级超时；headless/timeoutSec 经 cdpOpts→cdpOptsForAccount（仅显式给出时带键）下发 run/batch/collect 驱动并暴露 driver.config；selftest 断言注入值与默认不变）。

#### NCE-F6 · help / 未知命令也会触发注册表留档（只读命令的破坏性副作用）
- 原始编号：node-cli-entry-node-cli-entry-F6
- 位置：doubao_session_tool.mjs:8954（loadRegistry 在 switch 之前无条件执行）、:1085-1088（损坏即改名留档）、:9072-9079（help/undefined/default 分支）
- 类别：edge
- 严重度：low
- 现象：纯查询/帮助命令也会触发注册表加载：accounts.json 解析失败时 loadRegistry 会把它 rename 成 accounts.json.corrupt-<ts>。实测（probe4 A）：对含半截 JSON 的 workspace 执行 `help`，返回 0 并打印 usage，同时 accounts.json 被改名移走；`frobnicate`（未知命令）同样如此。只读命令产生了破坏性副作用，且留档后本次会话按全新注册表运行，紧随其后的 account add 会写出新的 accounts.json，把留档里的多账号配置孤立。
- 触发条件：accounts.json 损坏（半截 JSON/编码问题）+ 执行 `help`、无参数启动、或拼错命令。
- 根因：main 把 loadRegistry 放在命令分发之前(:8954)，而 loadRegistry 的损坏分支是「改名留档 + 回退默认」的写操作(:1085-1093)，没有区分「需要注册表的命令」与「help/未知命令」。
- 修复方案：把 help/undefined/default 分支的判定提前到 loadRegistry 之前（cmd 为 help/undefined 时直接 usage() 返回），或在 loadRegistry 增加 readOnly 参数供帮助路径使用；留档逻辑保持只在真正要改注册表的命令上生效。
- 回归验证：构造损坏 accounts.json，断言 `help`、`frobnicate`、无参数三种调用后 accounts.json 文件名不变、无 .corrupt-* 产物；同时断言 account add/reset 等写命令的留档行为不回滚。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 cli-F6]：main 将 help/undefined/未知命令提前到 loadRegistry 之前（纯查询不留档损坏 accounts.json，写型命令留档不回退）；selftest 全覆盖）。

#### NCE-F7 · 数值型选项非法值被静默回退，无任何提示
- 原始编号：node-cli-entry-node-cli-entry-F7
- 位置：doubao_session_tool.mjs:8943（retries）、:9002（timeout）、:9033（batch-size）、:9063（max-concurrent）
- 类别：quality
- 严重度：low
- 现象：数值型选项的非法值被静默回退，无任何提示：`--retries 0` 与 `--retries abc` 都变成 5（parseInt 结果 falsy → `|| 5`），`--timeout abc` 变成 600，`--batch-size abc` 变成 200，`--max-concurrent abc` 变成 0 后被 cmdServe:8588 当作「未指定」静默沿用默认 4。实测 `crawl --retries 0/abc/1` 全部正常返回 0，用户无法察觉输入没生效；`--retries -3` 被 parseArgs 以「argument is ambiguous」拒绝并打全量 usage。
- 触发条件：手滑把数值选项写错（`--retries 5s`、`--batch-size 200 条`）或从脚本传入空串/变量未展开。
- 根因：统一的 `parseInt(x,10) || 默认值` 惯用法把 0、NaN、空串与「用户没传」混为一谈，且没有 Number.isNaN 校验与告警（:8552-8559 的 serveParsePort 有 warn 回退，可作对照）。
- 修复方案：抽一个 parseNumOpt(value, {min, max, def})：显式区分 undefined（用默认，静默）与非法值（log.warn 说明回退值）；--retries/--timeout 下限 1，--batch-size 下限 1，--max-concurrent 越界时告警。
- 回归验证：对 `--retries 0/abc/-3`、`--timeout abc`、`--batch-size 0/abc`、`--max-concurrent abc` 断言要么报错要么产生 warn 日志，且最终生效值可见。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 cli-F7]：新增 parseNumOpt（undefined 静默默认/非法 warn 回退/越界钳制）接入 --retries/--batch-size/--max-concurrent/--timeout；selftest 全覆盖）。

#### NCE-F8 · `account remove` 缺 id / 误用 --id 时报误导性错误
- 原始编号：node-cli-entry-node-cli-entry-F8
- 位置：doubao_session_tool.mjs:9043-9044（account 的 action/id 只取 positionals）、:8754-8755（accountById 失败只报「账号不存在」）；对照 :8747（rename 有用法提示）
- 类别：quality
- 严重度：low
- 现象：`account remove` 的 id 只认位置参数，缺失或误用选项时报错信息具有误导性：`account remove`（无 id）与 `account remove --id acc-2` 都输出「账号不存在: null」；`account rename --id acc-2 X` 则把 --id 的值当成不存在的位置参数 id，输出「账号不存在: X」。--id 在 parseArgs 里是 publish 的选项(:8932)，与 account 子命令毫无关系。实测 probe5 确认上述三种输出。
- 触发条件：用户习惯选项式传参（`account remove --id acc-2`）或漏写 id。
- 根因：cmdAccount 的 id 只从 positionals[1] 取(:9044)，缺失时把 null 直接插进错误模板(:8755)，既不做 `!id` 的用法提示，也不提示「--id 是 publish 的选项，account 用位置参数」。
- 修复方案：:8754 前加 `if (!id) { log.error("用法: account remove <id> [--purge] [--yes]"); return 2; }`（rename 已有同款提示）；或在 account 分支显式拒绝 --id 并提示正确写法。
- 回归验证：断言三种调用均输出用法行并以 2 退出，且不再出现「账号不存在: null/X」这类报错。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 cli-F8]：account remove/rename 缺 id 输出用法行返 2；selftest 全覆盖）。

## 五、wp-publish-engine —— WordPress 发布引擎（14 条：高 2 · 中 7 · 低 5）

#### WPE-F1 · 列表缩进跳级/首条目缩进时 renderWpBlocks 抛 TypeError
- 原始编号：wp-publish-engine-wp-publish-engine-F1
- 位置：wordpress_publish.mjs:495（renderList else 分支）；递归门槛 :502
- 类别：bug
- 严重度：high
- 现象：renderWpBlocks 抛 TypeError: Cannot read properties of undefined (reading 'children')，cmdPublish 逐篇 try/catch 捕获后该文档记入 failed，整篇在转换阶段就中断（文章不创建）。实测 parseMdToAst("- a\n    - b\n") 得 levels=[0,2] 即抛错；"   - a\n   - b\n" levels=[1,1] 同样抛错；复核扩大触发面：2/3 空格首条目缩进与 6 空格子项也抛错。
- 触发条件：Markdown 列表首个条目带缩进（如整块列表粘贴时前面有空格），或父子列表缩进跳级（父 0 级、子 4 空格即 2 级，或 0→2→4）；与文档内容无关。
- 根因：renderList 的 else 分支 `nodes[nodes.length - 1].children.push(items[k])`(:495) 在 nodes 为空时取到 undefined；:502 递归固定用 `level + 1` 作为子级门槛，而子条目 level 可能 ≥ level+2，递归首轮循环就落到 else 分支。Python 版 _render_list（doubao_gui/publish_wp.py:500）有 `elif nodes:` 保护、Node 版没有，属双实现分叉（Python 是静默丢项）。
- 修复方案：:495 前加空 nodes 兜底（无前项可挂的深层条目提升为本层节点，或直接跳过孤儿项与 Python 对齐）；:502 改用子条目自身 level 当门槛。
- 回归验证：selftest 步骤 12 增加用例：三种缩进形态渲染不抛错且输出含嵌套 <ul>。复核提醒：若采用「子条目自身 level 当门槛」修法，[0,2] 用例修后 Node 保留子项而 Python 仍丢弃，需同步修 Python 才能保持一致。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（复现逐字命中；两处小修正不影响结论：①「图片不转存」不准确——:3407-3416 图片转存在 renderWpBlocks(:3417) 之前执行，抛错文档若有图片已上传 MinIO（留孤儿文件）；②「3 空格…均正常」仅对 level-0 父下的 3 空格子项成立，作首条目缩进同样抛错）。
- 实施备注：已实施（[infra 第1轮 F1]：renderList 改「本组最小 level 为门槛」的分组递归，levels [0,2]/[1,1]/[0,1,2]/乱序 [0,2,1] 全部不崩且嵌套 <ul> 正确，无前项可挂的深层条目提升为本层节点不丢项；[补完·infra ③] 单测全绿；Python 侧见 PYPUB-F10）。

#### WPE-F2 · publish.json 非法 JSON 时 loadPublishConfig 抛裸 SyntaxError
- 原始编号：wp-publish-engine-wp-publish-engine-F2
- 位置：wordpress_publish.mjs:73；cmdPublish 调用点 doubao_session_tool.mjs:3348
- 类别：bug
- 严重度：medium
- 现象：publish.json 不是合法 JSON 时 loadPublishConfig 直接抛 SyntaxError（实测 "not json" → SyntaxError；尾逗号、BOM 前缀同样抛）。cmdPublish 未捕获：CLI 路径有 v1.0.0 顶层兜底（打「执行失败: …」+ 两行堆栈后 exit 1），拿不到「照抄模板」指引；serve 控制台路径该任务直接 failed（runTask 只存 e.message）。Python 版 load_publish_config（publish_wp.py:83-85）捕获后 log.error 返回 None，两边行为不一致。
- 触发条件：手写 publish.json 时留下尾逗号/BOM/注释，或文件被写坏、权限异常。
- 根因：:73 `JSON.parse(fs.readFileSync(p, "utf8"))` 无 try/catch。
- 修复方案：用 try/catch 包住读取与解析，失败时 log.error 打印文件路径与解析原因并返回 null，让调用方走「发布配置缺失 + 模板」分支，与 Python 版对齐。
- 回归验证：单测 publish.json 写 "not json" → 返回 null 不抛；cmdPublish 返回 fail0 并打印模板。复核实测三种 trigger 全部复现、真实 CLI 退出码 1 带两行堆栈。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因定位准确。修正：现象中「CLI 路径裸栈退出」不准确，实际有 v1.0.0 顶层 .catch 兜底——但用户侧后果一致（拿不到模板指引）；serve 路径 runTask 实际只存 e.message 不存 stack，实质成立。
- 实施备注：已实施（[infra 第1轮 F9+F2]：坏 JSON/BOM/尾逗号/OSError 打印路径与原因返回 null 走模板分支；单测绿 + 冒烟实测走 fail0。同见 NPS-F9）。

#### WPE-F3 · SSRF 可被 IPv6 字面量与重定向绕过（含外带通道）
- 原始编号：wp-publish-engine-wp-publish-engine-F3
- 位置：wordpress_publish.mjs:104（isPrivateHost）；:290-293（只校验原始 URL + redirect:"follow"）
- 类别：security
- 严重度：high
- 现象：SSRF 防护可被 IPv6 字面量绕过：实测 new URL("http://[::ffff:127.0.0.1]/x.png").hostname === "[::ffff:7f00:1]"，isPrivateHost 返回 false，随后 fetch 直连回环；[fd00::1]（ULA）、[fe80::1]（链路本地，云元数据常用段）同样放行。重定向不复核：公网图床 302 到内网即绕过；注释自称「交由 DNS 后的真实连接判断」，但全文没有任何 DNS 解析后校验。响应体可被当作图片上传 MinIO 并以匿名直链发布，内部响应内容存在外带通道。
- 触发条件：导出 Markdown 中含 ![x](http://[::ffff:127.0.0.1]/a.png)、指向 fd00::/fe80:: 的图片，或一个会 302 到内网地址的公网图片链接。
- 根因：isPrivateHost 只识别 IPv4 点分字面量与 ::1/[::1] 两种 IPv6 串（:104-106），不识别 IPv4-mapped IPv6、fc00::/7、fe80::/10；未解析 DNS、未校验重定向目标。Python 版 is_private_host（publish_wp.py:129-150）完全相同缺陷。
- 修复方案：① hostname 去括号后用 node:net 的 isIP/BlockList 规范化判定（覆盖 ::ffff:a.b.c.d、fc00::/7、fe80::/10、::/128）；② redirect 改 "manual"，逐跳重跑私网判定；③ 与 Python 版同步修改。
- 回归验证：端到端复核实测（本机 127.0.0.1 两个 HTTP 服务）：http://[::ffff:127.0.0.1]:PORT/direct.png → DOWNLOADED 16 bytes（SSRF 成功）；302 → http://127.0.0.1/secret.png → DOWNLOADED（跳转目标未复核直接下载）；对照组 127.0.0.1 与 [::1] 均被「私网/本机地址默认拒绝」拦截；[fd00::1]/[fe80::1]/[::ffff:169.254.169.254] 判定放行并真实发起出站连接（本机无路由才失败，云主机即元数据 SSRF）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确，severity high 合理。「公网域名第一跳」未单独实测（沙箱无法改 hosts），但 :293 代码无任何复核逻辑已足以定性；Python 侧重定向为同一结构缺陷（urlopen 默认跟随）。
- 实施备注：已实施（[infra 第1轮 F3+F4]：isPrivateHost 重写（完整 IPv6/mapped/compatible/CGNAT）+ assertPublicHttpUrl（DNS 落点 fail-closed，可注入 resolver）+ fetchPublicUrl（redirect:"manual" 逐跳复核，实测公网 URL 302→127.0.0.1 在第二跳前拒绝）；[安全·infra S2] pinnedRequest 钉定校验 IP 建连堵 DNS rebinding（TTL=0 翻转无时间窗）；[补完·infra ②] test_publish_unit 补 IPv4 字面量变体与 localtest.me 拦截断言；Python 侧见 PYPUB-F4 同步）。

#### WPE-F4 · 非 http(s) 图片引用被当本地路径，独立图片块整块丢失
- 原始编号：wp-publish-engine-wp-publish-engine-F4
- 位置：wordpress_publish.mjs:286（scheme 判定只放行 http(s)）、:305-309（其余当本地路径）、:537（「非 http(s) 即本地」丢块）
- 类别：bug
- 严重度：medium
- 现象：非 http(s)/file:// 的图片引用被当成本地相对路径：实测 resolveImageBytes({src:"data:image/png;base64,AAAA"}) 返回「本地文件不存在: data:image/png;base64,AAAA（尝试过 …\data:image\png;base64,AAAA）」；"//e.com/y.jpg" 在 Windows 上解析成 UNC \\e.com\y.jpg。这些 src 在 imgMap 里是 {error}，:537 的丢块判定把独立成行的 wp:image 块整块丢弃，正文里的图直接消失（data: URI 本是合法自包含图片）；行内图则退化成保留原始 src。
- 触发条件：文档含 data: URI 图片、协议相对 URL（//host/a.png）或 ftp: 等其它 scheme 的图片引用（collectImageRefs :242-246 还会主动把 //host 形式 URL 收进 refs 放大触发面；ftp:// 经 MD_IMAGE_RE 收入）。
- 根因：三层叠加：:286 只认 http(s) → :305-309 把其余一切当本地路径必失败 → :537 以「非 http(s) 即本地」决定丢块。
- 修复方案：① 引用分类显式化：data: 直接保留原 URL（或解码内嵌）、协议相对 URL 补默认 scheme 后按远程处理、其它 scheme 给明确 error 且保留原 URL；② :537 丢块条件收紧为「确实按本地路径解析且失败」。
- 回归验证：单测：renderWpBlocks(parseMdToAst("![a](data:image/png;base64,AAAA)"), imgMap 该 src → {error}) 仍产出 wp:image 块且 src 为原 data: URI；协议相对 URL 走远程下载分支。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因基本准确（两处小偏差不影响定性：//e.com 的 UNC 化发生在 fs.existsSync 内部而非 path.resolve；ftp:// 经 MD_IMAGE_RE 收入而非 :242-246）。回归断言（{error} 时仍应产出 wp:image 块）当前确实失败，可作为有效回归用例。
- 实施备注：已实施（[infra 第1轮 F4]：引用分类显式化 + 丢块条件收紧；[infra 工程批] collectImageRefs 后顾断言排除 ]( 链接上下文，另见 WPE-F11）。

#### WPE-F5 · frontmatter 逗号启发式（引擎侧，与 NPS-F3 同根因）
- 原始编号：wp-publish-engine-wp-publish-engine-F5
- 位置：wordpress_publish.mjs:572；调用方 doubao_session_tool.mjs:3401
- 类别：bug
- 严重度：medium
- 现象：与 NPS-F3 同一根因的引擎侧描述：实测 extractFrontmatter("title: 带, 逗号") → ["带","逗号"]；:3401 的 `.trim()` 抛 TypeError → 整篇发布失败（单篇粒度，循环继续）；slug 带逗号 → fields.slug 数组，wpCreatePost 发出的 JSON body 里 slug 是数组（载荷形状已验证；WP REST 400 本身为推断，未连真实 WP）。
- 触发条件 / 根因 / 修复方案：同 NPS-F3（:571 先去引号再判逗号，加引号救不回来；Python 版 publish_wp.py:584+742 同款，需同步修）。
- 回归验证：单测 extractFrontmatter("title: A, B\nslug: x,y") → meta.title === "A, B" 且 typeof 为 string；现有 selftest 的 frontmatter 断言（title: FM标题 无逗号）抓不到该 bug，回归断言当前确实失败（有效）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确、所有可实测项复现。补充：status 同样会被逗号污染（发现未提及，属小遗漏）；修复方向与既有断言（title 标量、categories/tags 数组）一致，同时覆盖 status。
- 实施备注：已实施（[infra 第1轮 F3+F5]：仅显式 [...] 或 categories/tags 键拆数组，title/slug/status/excerpt 含逗号保持字符串（96 项单测），同 NPS-F3）。

#### WPE-F6 · minioPrefix 含需转义字符时 SigV4 双重编码 → 403
- 原始编号：wp-publish-engine-wp-publish-engine-F6
- 位置：wordpress_publish.mjs:180（URL 构造先 encodeURIComponent）；:151（canonical 对已编码 pathname 再 awsUriEncode）
- 类别：bug
- 严重度：medium
- 现象：minioPrefix 含需百分号转义的字符时，PUT 请求路径与签名 canonical URI 不一致，MinIO 会返回 SignatureDoesNotMatch(403)，所有图片转存失败并降级为「保留原 URL 发布」。实测：prefix "dev/202610/博客" → 请求路径单编码、签名 canonical 双编码（%25E5…），match=false；"dev/my blog"、"dev/100%" 同样不匹配；只有纯 ASCII 安全字符的默认前缀 match=true。
- 触发条件：publish.json 设 `minioPrefix: "dev/202610/博客"` 或任何含空格/中文/`%` 的前缀。
- 根因：:180-181 先对 key 段做 encodeURIComponent 再拼 URL，:151 又对已编码的 pathname 做 awsUriEncode，形成双重编码（SigV4 规范要求 S3 路径只编码一次）。Python 版 publish_wp.py:187+160 同款，且在 !'()* 上与 Node 行为还不一致（两边各自错法不同）。
- 修复方案：签名与请求路径共用同一份未编码的原始 key 段：canonicalUri 用原始段做 awsUriEncode，请求 URL 直接用原始段拼接、交给 URL/fetch 去编码；修完与 Python 版对齐。
- 回归验证：单测：对 prefix "dev/202610/博客"、"dev/my blog"、"dev/a!b*c(d)" 构造 PUT，断言 `new URL(url).pathname === canonicalUri`（需导出 canonicalUri），或用 fake S3 断言 200。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因判断准确（双重编码），实测与排查描述逐字一致（「模块签名==双编码 canonical、!=真实请求路径」+ 线上抓包证实服务端看到单编码路径；Python 同源问题属实）。修复补充：只把原始 key 拼进 URL 还不够——new URL() 会先编码、:151 仍会再编码一次，必须同时改签名侧输入（pathAlreadyEncoded 或传原始段），否则双编码依旧。未对接真实 MinIO，403 为代码+SigV4 服务端重算推导，非观测到的服务端响应。
- 实施备注：已实施（[infra 第1轮 F6]：新增 minioObjectUrl 导出 canonicalUri，签名与请求路径共用同一份 awsUriEncode 严格编码（s3AuthorizationHeader 增 pathAlreadyEncoded）；单测断言 4 种 prefix（中文/空格/!'()*）pathname===canonicalUri 且以 /bucket/ 开头）。

#### WPE-F7 · 同题幂等只取 search 前 20 条且不翻页，漏检致重复发文
- 原始编号：wp-publish-engine-wp-publish-engine-F7
- 位置：wordpress_publish.mjs:637（wpFindPostByTitle）
- 类别：bug
- 严重度：medium
- 现象：同题幂等只取 search 结果前 20 条（per_page=20）、不排序不分页；站点上同题文章排在第 20 条之后时漏检，重新发布同题文档会新建一篇重复文章（幂等失效，且旧文不会被更新）。Python 版 publish_wp.py:644 完全相同。
- 触发条件：WP 站点已有 >20 篇文章命中 search 关键词（标题通用如「周报」「笔记」），或历史同题文章排在 20 条之后。
- 根因：per_page 写死 20，无 page 翻页参数、无 orderby 稳定排序（复核注：「WP_Query search 默认按相关度排序」子论断未能从一手来源核实，不影响结论——无论何排序，写死 20 条且不翻页都会漏检窗口外的同题文章；且 URL 未传 search_fields，WP 默认检索标题/摘要/正文）。
- 修复方案：per_page 提到 100 并加 `orderby=date&order=asc`；对 search 结果翻页直到命中精确标题匹配或页空；必要时按 slug 精确查。
- 回归验证：fake WP REST 返回 25 条、第 23 条标题完全匹配 → wpFindPostByTitle 必须命中该 id（修前返回 null 导致重复发文）。复核实测修前返回 null、仅请求 1 次且无 page 参数。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确；severity=medium 恰当（条件性触发、后果为重复文章而非数据损坏）。
- 实施备注：已实施（[infra 工程批]：wpFindPostByTitle per_page=100 + orderby asc + X-WP-TotalPages 翻页（单测：25 条第 23 条第 3 页命中）；Python 侧 [python 第2轮] wp_find_post_by_title 翻页同步，见 PYPUB-F12）。

#### WPE-F8 · 「SVG 拒绝转存」对本地文件是死代码（扩展名白名单脱节）
- 原始编号：wp-publish-engine-wp-publish-engine-F8
- 位置：wordpress_publish.mjs:323（if ext==="svg" 不可达）；:260（extFromUrl 正则无 svg）；远程仅认 svg+xml :298
- 类别：security
- 严重度：medium
- 现象：「SVG 图片拒绝转存」对本地文件是死代码：extFromUrl 的正则不含 svg 永远返回 null，:323 不可达。实测本地 diagram.svg（内容含 <script>）→ {ext:"png", contentType:"image/png"}——SVG 被当作 png 上传并以匿名直链发布。远端只认 Content-Type: image/svg+xml，服务器不给/给错 Content-Type 时同样漏过，且全程无文件魔数校验。Python 版 publish_wp.py:279+340 是同款死代码。
- 触发条件：文档引用本地 diagram.svg；或远程图床把 SVG 以 image/png、无 Content-Type、application/octet-stream 返回。
- 根因：扩展名白名单（:260）与 SVG 判定（:323）脱节，本地分支读字节后只按扩展名推 content-type；远端仅信任服务端声明的 Content-Type。
- 修复方案：:260 正则加入 svg 并让本地/远程统一走「SVG 一律拒传」；远端补魔数校验（字节头 <svg/<?xml 即拒）；把拒传判定挪到读字节之后、上传之前的同一处。Python 版同步修。
- 回归验证：单测：本地 .svg、扩展名 .png 但内容实为 SVG、Content-Type 缺失的远程 SVG，三种输入都返回 error 且不产出 key；正常 png/jpg 不受影响。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确，行号全部对得上。如实说明：因 MinIO PUT 显式声明 Content-Type: image/png，主流浏览器拿到该直链通常表现为裂图而非直接执行脚本——「存储型 XSS」的直接链条被削弱；确切成立的危害是 Content-Type 混淆、无魔数校验、白名单脱节，以及任何按内容嗅探或按扩展名服务的下游消费者。两套 e2e 均无 SVG 用例（findstr 无命中）。
- 实施备注：已实施（[infra 第1轮 F8]：SVG 本地/远程统一魔数嗅探拒传（含扩展名造假）；[安全·infra S3] inspectImageBytes 重构——looksLikeExecutableMarkup 黑名单（<!DOCTYPE html/<html/<body/<script/<iframe/<object/<embed）+ imageMagicType 正向白名单（PNG/JPEG/GIF/WebP/AVIF/BMP），白名单不命中即拒、contentType/扩展名以魔数为准（15 项新断言）；Python 侧见 PYPUB-F5 同步）。

#### WPE-F9 · 远程图片全量缓冲后再判大小上限，超大响应体 OOM
- 原始编号：wp-publish-engine-wp-publish-engine-F9
- 位置：wordpress_publish.mjs:296（arrayBuffer 全量缓冲）、:297（之后才判 imageMaxBytes）
- 类别：bug
- 严重度：medium
- 现象：远程图片先把整个响应体读进内存，再判断是否超过 imageMaxBytes → 图床返回超大（甚至无限）响应体时全量缓冲，进程内存被顶爆（OOM），整个发布流程崩溃。imageMaxBytes 上限实际只在完整落内存之后才生效。Python 版 publish_wp.py:312 用 `r.read(image_max_bytes + 1)` 边读边限长，Node 版缺等价逻辑，双端不对等。
- 触发条件：文档引用一个返回超大/无限响应体的恶意或故障图床 URL。
- 根因：大小上限检查在完整缓冲之后；路径上无 Content-Length 预检，fetchT 只加 60s AbortSignal 不限字节数。
- 修复方案：改用 res.body（ReadableStream）分块读取，累计字节数一超 imageMaxBytes 立即中止并返回「图片超过大小上限」。
- 回归验证：本地 http server 返回 64MB、imageMaxBytes=1024 → 返回超限 error，且进程峰值内存不随响应体大小线性增长。复核实测：当前实现 16/64/256MB 峰值 RSS 增量 35.1/67.1/283.8MB（线性）；无限响应体 5 秒 +278.9MB（唯一阻止是 AbortSignal 超时）；对照组流式实现 65KB 即停、峰值增量 0.0MB。
- 复核状态：已复核（verified）
- 复核结论：缺陷机制（上限仅在完整缓冲后生效、峰值内存线性增长、双端不对等）全部证实，流式修复方向经对照实验验证可把内存压平。细微处：「无限」响应体的增长上界由 60s AbortSignal 决定，是否 OOM 取决于响应速率与宿主内存；核心结论不受影响，severity=medium 合理。
- 实施备注：已实施（[infra 第1轮 F8+F9]：远程响应体改 ReadableStream 分块读取超限即断 + 响应体读取单独计时；[补完·infra] 真实回环 64MB server 实测峰值增长 <32MB（此前只有 fake ReadableStream 近似）；[补完·infra 抓到的真 bug] fetchT 无条件用第三参覆盖 opts.signal 导致逐跳 signal 形同虚设——修复为尊重调用方 signal 并新增 400ms 预算对 2s 延迟 server 提前 abort 的单测）。

#### WPE-F10 · MinIO key 只用 sha256 前 16 位（64 bit 摘要）
- 原始编号：wp-publish-engine-wp-publish-engine-F10
- 位置：wordpress_publish.mjs:343
- 类别：security
- 严重度：low
- 现象：MinIO key 只用 sha256 前 16 位十六进制（64 bit）→「同图复用、绝不覆盖」实际押在 64 bit 摘要上：两张不同图片撞 key 时第二张不上传，文章里显示的是第一张的图（静默错图）；生日攻击成本约 2^32 次哈希，在「攻击者可影响文档内容」的场景下可构造。
- 触发条件：同一 minioPrefix 下出现 64 bit 摘要碰撞的两张不同图片（意外概率极低，但可被故意构造）。
- 根因：:343 `sha256hex(r.bytes).slice(0, 16)` 截断摘要；Python 版 publish_wp.py:359 同样截断，两边一样弱。
- 修复方案：key 用完整 sha256（64 位十六进制）或至少 32 位，可在 key 里再带字节长度前缀进一步降碰撞。
- 回归验证：单测：同一内容两次 → key 相同且 existed=true；改动 1 字节 → key 不同且不上传覆盖旧对象。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 工程批]：key 用完整 64 位 sha256；[补完·infra] 补「同内容两次 key 一致 + existed=true、1 字节差异 key 不同」幂等单测）。

#### WPE-F11 · collectImageRefs 把「以图片扩展名结尾的超链接」当图片引用
- 原始编号：wp-publish-engine-wp-publish-engine-F11
- 位置：wordpress_publish.mjs:242（兜底正则）
- 类别：quality
- 严重度：low
- 现象：collectImageRefs 的扩展名兜底正则把文档里任何「以图片扩展名结尾的 URL」都当图片引用，包括普通 Markdown 链接 [文档](https://e.com/manual.png)（实测该输入会产出 1 条 ref）。这类 URL 会被下载并上传 MinIO，而正文渲染只在 ![...](...) 与独立图片块里查 imgMap，链接根本不会被重写 → 白费流量与上传、manifest 的 images 数量虚高、日志出现无意义转存记录。
- 触发条件：文档含指向 .png/.jpg/.webp 等附件的超链接（下载页、附件、链接卡片预览图）。
- 根因：:242-246 只按扩展名判定，不要求 ![...] 图片语法，也不排除前面是 ]( 的链接上下文。
- 修复方案：兜底正则排除紧跟 ]( 的链接场景，或把兜底限制在未知块 JSON 片段（rawJsonRe）内；转存前再确认该 src 确实出现在图片语法里。
- 回归验证：单测：collectImageRefs("[文档](https://e.com/manual.png)") 返回 []；collectImageRefs("![x](https://e.com/a.png)") 仍返回 1 条且 src 正确。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 工程批]：collectImageRefs 后顾断言排除 ]( 链接上下文）。

#### WPE-F12 · minioPrefix 不校验为安全相对路径，`..` 可写到配置桶之外
- 原始编号：wp-publish-engine-wp-publish-engine-F12
- 位置：wordpress_publish.mjs:84（只去首尾斜杠）、:180（URL 拼接）
- 类别：security
- 严重度：low
- 现象：minioPrefix 只做去斜杠、不校验为安全相对路径：实测 prefix "../other-bucket" 时，:180 拼出的 URL 被 new URL 规范化成 /other-bucket/abc.png，PUT 实际写进配置桶之外的桶，publicUrl 也被规范化到同一越界路径 →「只在配置桶/前缀下写对象」的约定失效，可能覆盖/写到别的桶。
- 触发条件：publish.json 的 minioPrefix 含 `..` 段（去首尾斜杠后仍存在）。
- 根因：:84 仅 `.replace(/^\/+|\/+$/g, "")`，没有拒绝 `..`/`.` 段、空段或绝对化尝试。
- 修复方案：校验 prefix 分段：每段非空、不等于 "."/".."、不含反斜杠与控制字符；不合法则明确报错退出（或回退默认值）。
- 回归验证：单测：loadPublishConfig 对 "../x"、"/etc/"、""、"a//b" 的归一化结果符合预期；minioUploadIfAbsent 生成的 URL pathname 始终以 `/<bucket>/` 开头。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 工程批]：minioPrefix 分段校验（../x、空段等明确报错）；[安全·infra S3(low)] .env.sample 与 publishConfigTemplate 的真实端点/桶名一并换成占位符）。

#### WPE-F13 · wpApiRequest 请求头无 User-Agent（与 Python 行为不一致）
- 原始编号：wp-publish-engine-wp-publish-engine-F13
- 位置：wordpress_publish.mjs:607（headers）
- 类别：compat
- 严重度：low
- 现象：Node 版 wpApiRequest 的请求头没有 User-Agent，Python 版发 `doubao-session-tool-publish/1.0`（publish_wp.py:618；Python 的 _http_raw 对 MinIO 请求也统一加 UA）→ 对 UA 做拦截的 WP 安全插件/WAF/CDN 规则下，Node 发布 403 而 Python 正常，双端行为不一致。图片下载路径（:293）反而发了 UA，说明只是遗漏。
- 触发条件：站点侧有 User-Agent 过滤（安全插件、CDN 规则、反向代理白名单）。
- 根因：:607-615 headers 只设了 Authorization/Content-Type/Accept，缺 User-Agent。
- 修复方案：wpApiRequest 与 MinIO 请求统一补 UA（抽成模块常量，与 Python 版同值）。
- 回归验证：本地假 WP/MinIO 断言请求头含 `User-Agent: doubao-session-tool-publish/1.0`。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 工程批]：PUBLISH_UA 统一请求头）。

#### WPE-F14 · 出站超时硬编码 60s，不随配置、不分请求类型
- 原始编号：wp-publish-engine-wp-publish-engine-F14
- 位置：wordpress_publish.mjs:97（FETCH_TIMEOUT_MS）、:118（AbortSignal.timeout）
- 类别：missing
- 严重度：low
- 现象：出站超时硬编码 60s，既不随 publish.json 配置，也不按请求类型区分（MinIO PUT 默认可到 imageMaxBytes=20MB，与普通 GET 同一预算）；AbortSignal.timeout 从请求发起就开始计时、传输耗时计入同一 60s，弱网上传/下载大图会在传输中途被 abort，图片转存表现为随机失败（重试也不会变好）。fetchT 虽接受 timeoutMs 参数，但三个调用点都用默认值，没有入口可调。
- 触发条件：弱网环境上传接近 20MB 的图片，或 MinIO/WP 响应缓慢。
- 根因：超时是模块级常量且无配置项/无按方法分档；计时起点覆盖了整个请求+响应体传输过程。
- 修复方案：超时拆档（PUT/大对象用更大值）并允许 publish.json 覆盖；对响应体读取阶段单独计时。
- 回归验证：fetchT 传入 timeoutMs 生效（用延迟响应的本地 server 验证 abort 时刻与传入值一致）；publish.json 可覆盖超时配置。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 工程批]：超时拆档 GET 60s / PUT 180s / 响应体 60s，publish.json 可覆盖；[补完·infra] fetchT 修复为尊重调用方 signal 并加预算单测，同 WPE-F9 实施备注）。

## 六、py-core —— doubao_gui/core.py（11 条：高 2 · 中 2 · 低 7）

#### PYC-F1 · manifest/cloud 损坏时静默回退空状态，随后被覆盖（B-03 未移植）
- 原始编号：py-core-py-core-F1
- 位置：doubao_gui/core.py:293-310（Workspace.load_json，except 分支 :304-309）
- 类别：bug
- 严重度：high
- 现象：manifest.json / cloud_sessions.json 损坏（半截 JSON、编码错误）时只打一条 [WARN] 读取失败（返回默认值）就返回空状态，不产生任何 .corrupt-* 留档；随后任一保存动作（crawl/export/verify/delete/batch 的 save_manifest/save_cloud）就用空状态覆盖残存文件，历史状态机与云端清单静默丢失且无迹可寻。实跑复现：写入手改前半截 manifest（含 s001/s002 两条 verified 记录）→ load_manifest() 返回 {}、目录无留档文件 → save_manifest 后原记录被抹掉（355→2 字节）。
- 触发条件：崩溃/断电/外部工具写出半截或坏编码的 manifest.json、cloud_sessions.json（accounts.json 已有同样防护，这两个文件没有）；之后执行任何会写盘的命令。
- 根因：catch 不分「不存在」与「损坏」：FileNotFoundError 与 JSONDecodeError/UnicodeDecodeError 走同一句 warn+return dflt。这是 docs/BUGFIX-v1.0.0.md B-03 在 Python 端未落地——Node 版（mjs:1001-1016）已实现留档+抛错，Python 仅在 load_registry（core.py:417-435）实现了一份，Workspace.load_json 这份从未同步；Python selftest P1-1 也只断言 accounts.json，无人看管这两个文件。
- 修复方案：在 load_json 的解析失败分支复刻 load_registry 策略：先把 p 改名为 <p>.corrupt-<毫秒>（撞名自动递增后缀），log.error 明确提示「恢复前请勿执行会写盘的操作」后返回默认值；留档失败直接 raise RuntimeError 阻止后续用空状态覆盖。FileNotFoundError 仍保持静默（首次运行的正常路径）；PermissionError 保留现有短退避重试。
- 回归验证：selftest 步骤 13 增加 P1-1 同构组（manifest/cloud 版）六项：① 半截 manifest → load_manifest 返回默认值且工作区出现恰好一个留档；② 留档内容等于原半截文本；③ 二次损坏留档不撞名；④ 独占句柄占住文件使改名失败 → 抛错且原文件未被改；⑤ 坏编码同样留档；⑥ 文件不存在仍静默返回不产生留档。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确，实跑复现成功（含坏编码 cloud、文件不存在静默、accounts.json 对照留档成功四组）；severity=high 合理。本次复核未运行 selftest 全量（只读要求且足以定性），未验证修复代码本身。
- 实施备注：已实施（[python 第1轮 py-core-F1]：core.py Workspace 新增 _archive_corrupt_json 并改造 load_json，探针实测 7 个留档/守卫场景全过）。

#### PYC-F2 · delete_guard_reason 缺第三道「删除前文件复检」闸
- 原始编号：py-core-py-core-F2
- 位置：doubao_gui/core.py:1081-1090（delete_guard_reason）
- 类别：bug
- 严重度：medium
- 现象：删除安全网少一道闸：verified 记录的导出文件在验证后被删空/移走，delete_guard_reason 仍返回 None（放行），cmd_delete 把记录标成 deleted 并从 cloud_sessions.json 移除云端条目——云端唯一副本被删、本地归档已不存在；同时日志还打印「本地归档保留: exports/...」(:1198-1199)，与实际不符。实跑：verified 记录删掉其 html/md 后，guard 返回 None、cmd_delete 返回 0、状态 deleted、云端剩余 0。
- 触发条件：验证通过后导出文件因磁盘清理、目录被占/移动盘脱落、误删 exports/ 内容等原因缺失，再执行删除（手动、--all-verified 或 batch live 模式——三个入口全部经过该函数）。
- 根因：与 Node 版不同构：Node deleteGuardReason（mjs:1572-1576）在状态/白名单两道闸之后还有第三道「删除前复检」——对 rec.files 逐个 statSync，缺失或大小为 0 即拒；Python 的 delete_guard_reason 只有状态闸+白名单闸（verified 是时点结论，文件可能随后消失）。
- 修复方案：在 delete_guard_reason 末尾补文件复检：遍历 (rec.get("files") or {})，os.path.getsize 失败或 <=0 即返回「删除前复检失败：导出文件缺失或为空」（与 cmd_verify:971-978 的文件检查同构）；并把 :1198-1199 的「本地归档保留」日志改为仅当文件确实存在时打印。
- 回归验证：selftest 删除组增加：verified 记录先删空其导出文件 → cmd_delete 拒绝（返回非 0、状态仍 verified、cloud.sessions 保留该会话）；再恢复文件 → 删除放行。复核实测两种场景均按预期（含「恢复文件后再删仍放行」——补闸不误伤正常删除）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确。补充：「数据永久丢失」的表述略强——cmd_delete 不删除 raw/{sid}.html 原始快照（core.py:825-828 写入，删除路径只动 rec 状态与 cloud.sessions），真正丢失的是 exports 归档与云端条目，且日志谎称归档保留。不影响「少一道闸」成立。
- 实施备注：已实施（[python 第1轮 py-core-F2]：第三道闸 + 日志改为仅 export_dir 目录确实存在时打印，探针实测删空→拒绝且状态仍 verified/云端保留、恢复→放行）。

#### PYC-F3 · 导出 HTML 的 javascript: href（B-18 未移植到 Python）
- 原始编号：py-core-py-core-F3
- 位置：doubao_gui/core.py:654-657（blocks_to_html 的 search/link 分支，href 在 :655）
- 类别：security
- 严重度：low
- 现象：导出 HTML 把快照里搜索/读网页块的 URL 原样渲染成 <a href>，不校验 scheme：实跑传入 url="javascript:alert(1)"，输出含 <a href="javascript:alert(1)" target="_blank" rel="noreferrer">。导出的单文件 HTML 会在本地浏览器打开，点击即执行脚本；data:/vbscript: 同理。
- 触发条件：分享页快照的 search_block/link_reader_block 结果里带非常规 scheme 的 URL（页面结构变更或被污染的数据源）。
- 根因：B-18（docs/BUGFIX-v1.0.0.md:207-216，「导出 HTML 的 javascript: href」，Node 侧已修 safeHref 只放行 http/https、其余降级 <span>）未移植到 Python：blocks_to_html 只做 html_escape，把任意 scheme 当链接。
- 修复方案：移植 safeHref：url trim 后为空或非 http(s)（// 开头按 https: 补全）返回 None，渲染分支降级为 <li><span>标题</span> 片段</li>；MD 侧 blocks_to_md 的 (url) 链接评估同策略。
- 回归验证：selftest 渲染组增加：search/link 块含 javascript:alert(1)、data:text/html,x、file:///c:/x 三种 URL → 导出 HTML 不含 href="javascript: 且对应条目降级为 span；http/https 与 //host 仍为正常 <a>。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 py-core-F5/F3/F4]：blocks_to_html/blocks_to_md 增 safe_href 白名单（与 mjs:170-177 逐字对齐，javascript:/data:/file: 降级 span/纯文本、//host 补 https））。

#### PYC-F4 · user_type 非整数字符串使 parse_thread_page 抛 ValueError
- 原始编号：py-core-py-core-F4
- 位置：doubao_gui/core.py:598-602（role 计算在 :600）
- 类别：bug
- 严重度：low
- 现象：parse_thread_page 用 int(m.get("user_type") or 0) 硬转：user_type 为 "abc"/"1.0"/"1e0" 等非整数字符串时抛 ValueError，整条消息列表构建中断，该会话导出失败进失败队列。实跑：user_type="abc" → ValueError。Node 同结构用 Number(msg.user_type)===1，非数字得 NaN→false 降级为 "ai"，正常导出不抛。
- 触发条件：页面结构变更/手改数据使 message_list 某项 user_type 为非整数字符串或浮点字符串（Node 端可正常导出，Python 端同一会话卡在失败队列）。
- 根因：解析层与 Node 不同构：Node（mjs:785）Number() 宽松语义不会抛；Python 用 int() 严格转换，且未复用本文件已有的宽松解析助手（_num_or_none/_as_int，core.py:334-356）。
- 修复方案：改为宽松解析：v=_num_or_none(m.get("user_type")); role = "user" if v == 1 else "ai"（None/解析失败按 ai，与 Node 一致）；同时容忍 m 非 dict 的情况。
- 回归验证：selftest 解析组增加：message_list 含 user_type 分别为 1、2、"1"、"1.0"、"abc"、None、非 dict 项 → parse_thread_page 不抛，角色依次为 user/ai/user/user/ai/ai/ai，消息总数正确。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 py-core-F5/F3/F4]：parse_thread_page 改 _num_or_none 宽松解析 user_type 并容忍非 dict 项，7 形态角色实测 user/ai/user/user/ai/ai/ai）。

#### PYC-F5 · 打包文件名只精确到秒，同秒两次静默覆盖（B-14 未移植）
- 原始编号：py-core-py-core-F5
- 位置：doubao_gui/core.py:1040-1041（package_exports 的时间戳文件名）
- 类别：bug
- 严重度：medium
- 现象：打包文件名只精确到秒（doubao_exports_<YYYYMMDD>_<HHMMSS>.zip），同一秒内两次打包后者静默覆盖前者。实跑：连续两次 package_exports 得到同名文件，downloads 目录只剩一个；项目自带 selftest 里也真实发生——步骤 7 自动打包 6 个文件被步骤 8 手动打包 4 个文件同秒同名覆盖（6 条目包内容丢失；%TEMP% 下全部 17 个历史遗留 selftest 目录的主工作区 downloads 均恰有 1 个 zip，与该碰撞每次必现一致）。
- 触发条件：1 秒内两次 package_exports：verify 自动打包 + 手动点「生成下载包」撞秒、用户连点两次、batch 连续轮次（复核注：batch 各轮间隔 1-2 秒未撞秒，「batch 快速轮次撞秒」是概率性风险而非既成事实；selftest 步骤 7→8 的同秒覆盖则是每次实跑都发生的确证事实）。
- 根因：B-14（Node 侧已修「文件名加三位序号」）未移植到 Python：Node 用 pkStamp()（mjs:1266-1272）带进程内自增序号；Python 仍用裸 strftime。
- 修复方案：移植 pkSeq/pkStamp：模块级自增序号（(n+1)%1000，三位补零），文件名改为 doubao_exports_<YYYYMMDD>_<HHMMSS>_<序号>.zip。复核补充：Python 侧无下载路由文件名白名单，移植时无需像 Node 那样同步放行序号段。
- 回归验证：selftest 打包组增加：同一进程同秒连续两次 package_exports → 返回两个不同文件名、downloads 下存在两个 zip 且各自条目数与内容符合预期（读回 zip 校验）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（碰撞在 selftest 内每次实跑发生；现有 selftest 只断言 ok/count 不断言文件名唯一，故不可见）。
- 实施备注：已实施（[python 第1轮 py-core-F5]：package_exports 移植 pkStamp，同秒两次打包两个不同 zip 实测）。

#### PYC-F6 · load_registry 不校验账号 id，purge 可删注册表根之外目录
- 原始编号：py-core-py-core-F6
- 位置：doubao_gui/core.py:440-446（补齐循环）；ACCOUNT_ID_RE 定义在 :385 但本文件内无任何使用
- 类别：security
- 严重度：high
- 现象：load_registry 不校验账号 id：手改/损坏写入的 accounts.json 里 id 为 "../../evil"、大写、超长等一律被接受并补出 workspaceRoot="accounts/<id>/workspace"。实跑：id="../../evil" → load_registry 原样接受 → account_workspace 解析出的工作区路径逃出注册表根；下游 pipeline.remove_account --purge（pipeline.py:457-461）会把 os.path.join(root,"accounts",acc_id) 直接 rmtree，同样逃出注册表根——即在注册表之外的目录上执行递归删除（实测 victim 目录被删）。
- 触发条件：accounts.json 被手改、旧版/外部工具写入含路径穿越或非法字符的账号 id（与 B-06 文档记载的触发条件相同），之后使用该账号或对其执行「移除并清理」。
- 根因：与 Node 不同构：Node loadRegistry（mjs:1099）对每个账号 id 跑 ACCOUNT_ID_RE，不匹配直接 throw；Python 只在 pipeline.add_account（pipeline.py:431 用内联字面量）用了这个正则，load_registry 的补齐循环漏掉校验，非法 id 由此流入路径拼接；purge 侧也缺 B-06 的路径收容器双重校验。
- 修复方案：load_registry 的补齐循环最前加 ACCOUNT_ID_RE 校验（非法抛 RuntimeError，落在任何默认值补齐之前）；remove_account --purge 前补 B-06 式双重校验：待删路径不得等于注册表根、不得等于文件系统根、必须是 <root> 的严格子路径，否则抛错提示手工修正 accounts.json。
- 回归验证：selftest 账号组增加：id="../../evil" → load_registry 抛错、不生成默认注册表、原文件不被覆写；大写/33 字符 id 同样被拒；purge 逃逸路径计算被拒。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（实跑：load_registry 接受 '../../evil' 并补出越界路径；remove_account(purge=True) 未抛错且 rmtree 删除了注册表根之外的嵌套目录）。可达性补注：purge=True 在仓库内无调用方（GUI 为 purge=False，Python 无 account CLI），rmtree 逃逸为潜伏 API 级问题；workspace 逃逸经 doubao_gui.py:729-731 的 ws() 对 GUI 直接可达。
- 实施备注：已实施（[python 第1轮 py-core-F6]：load_registry 补齐循环最前 ACCOUNT_ID_RE 校验 + remove_account --purge 容器双重校验（校验先于注册表变更），探针实测 ../../evil、ACC-1、33 字符 id、purge 逃逸全部被拒且 victim 目录幸存）。

#### PYC-F7 · auto_package 双倍全量收集（重复读盘与内存峰值）
- 原始编号：py-core-py-core-F7
- 位置：doubao_gui/core.py:1050-1057（auto_package；collect_export_entries :1007-1032，package_exports 内部再收集 :1036）
- 类别：quality
- 严重度：low
- 现象：auto_package 先完整收集一遍导出条目（把全部导出文件读进内存），只为判断是否为空，随后 package_exports 又把全部导出文件读第二遍。实跑：一次 auto_package 触发 collect_export_entries 2 次。cmd_verify 每次结束都调 auto_package、cmd_batch 每轮都跑 verify，大工作区（数百会话、每夹 HTML+MD）下每次验证都是双倍全量读盘+双倍内存峰值。
- 触发条件：任一 cmd_verify 收尾（手动验证或 batch 每轮），且工作区导出文件较大/较多时。
- 根因：与 Node 不同构且属重复劳动：Node autoPackage（mjs:1465-1467）直接调 packageExports（空条目时只打 info 不写盘）；Python 为了让「空条目时不打 error 日志」先预收集一次，丢掉结果后又让 package_exports 重新收集。
- 修复方案：auto_package 直接调 package_exports(ws) 并忽略其返回值（空条目时无副作用）；或给 package_exports 增加可选 entries 参数由 auto_package 传入预收集结果。
- 回归验证：monkeypatch 计数 collect_export_entries，一次 auto_package（有条目/空条目两种）调用次数均为 1，且空条目时不产生 zip、不抛异常。
- 复核状态：待验证（unconfirmed）
- 实施备注：实施记录未见明确对应条目（待排期确认）。

#### PYC-F8 · 单个导出文件读取失败击穿整个打包
- 原始编号：py-core-py-core-F8
- 位置：doubao_gui/core.py:1028-1031（collect_export_entries 的文件读取循环）
- 类别：compat
- 严重度：low
- 现象：单个导出文件读取失败（Windows 共享冲突 PermissionError、权限不足）会让整个 collect_export_entries 抛异常，进而 package_exports 整体失败——GUI 上表现为「生成下载包」任务失败、auto_package 只留一条 warn 且不产出 zip，其余可读文件也打不进包。实跑：monkeypatch 使其中一个导出文件读取抛 PermissionError(32) → collect_export_entries 与 package_exports 均抛出。
- 触发条件：exports/ 下任一文件正被外部进程占用（本工具 IO 锁只覆盖 manifest/cloud/accounts，不覆盖导出文件）、只读、无权限。
- 根因：与 Node 不同构：Node collectExportEntries（mjs:1437-1444）对每个文件 try/catch 读取、失败跳过（并先 statSync 确认 isFile）；Python 版 with open(...).read() 无任何保护。
- 修复方案：每个文件读取包 try/except：失败时 log.warn 跳过该文件继续。
- 回归验证：注入一个不可读导出文件 → package_exports 仍返回 ok=True，count 为可读文件数，warn 日志包含被跳过的文件名。
- 复核状态：待验证（unconfirmed）
- 实施备注：实施记录未见明确对应条目（待排期确认）。

#### PYC-F9 · files 形态异常时 cmd_verify 抛 AttributeError 中断整轮
- 原始编号：py-core-py-core-F9
- 位置：doubao_gui/core.py:971（cmd_verify 的 (rec.get("files") or {}).items()）
- 类别：edge
- 严重度：low
- 现象：manifest 被手改坏（files 存成 list/字符串等形态）时，cmd_verify 抛 AttributeError: 'list' object has no attribute 'items'，整轮验证中断：本轮所有记录的 updated_at/状态不更新、末尾 auto_package 不执行。实跑复现：files=["exports/x.html"] → 抛出该 AttributeError。Node 用 Object.entries(rec.files || {})，数组/字符串都不会抛。
- 触发条件：手改 manifest.json 把某条记录的 files 写成数组或字符串（本类「手改过的 manifest」正是 _as_int 注释里预设的场景）。
- 根因：对 files 的形态只做了「or {}」假值兜底，没有做类型兜底；解析/比对层其它地方都按「手改数据可能存垃圾」设计，唯独这里假设 files 一定是 dict。
- 修复方案：读取时归一：files = rec.get("files"); if not isinstance(files, dict): files = {}（并可 log.warn 一条提示），再迭代。
- 回归验证：selftest 验证组增加：files 分别为 []、"x"、None → cmd_verify 不抛，该记录按「文件缺失」记 issue 保持 exported，其余记录正常验证。
- 复核状态：待验证（unconfirmed）
- 实施备注：实施记录未见明确对应条目（待排期确认）。

#### PYC-F10 · 非交互 stdin 下 cmd_delete 的确认闸以 EOFError 崩溃呈现
- 原始编号：py-core-py-core-F10
- 位置：doubao_gui/core.py:1175-1180（cmd_delete 的 if not yes: input(...)）
- 类别：edge
- 严重度：low
- 现象：未传 yes=True 且 stdin 非交互（管道/计划任务/被当库调用）时，input() 直接抛 EOFError 裸栈，而不是一条可操作的提示；删除前的确认闸以崩溃形式呈现。实跑：stdin 置空后 cmd_delete(ws, target="s1") 抛 EOFError: EOF when reading a line。
- 触发条件：以库/脚本方式调用 cmd_delete 忘传 yes=True，或在无 TTY 环境运行（当前 pipeline/GUI 内部调用都传 yes=True，故为潜在路径；Node CLI 的删除入口可达）。
- 根因：与 Node 不同构：Node confirm()（mjs:1580-1593）先判 process.stdin.isTTY，非交互时 log.warn 并返回 false（取消删除）；Python 直接 input()，没有 isatty 判断也没有 EOFError/KeyboardInterrupt 捕获。
- 修复方案：确认前判 sys.stdin.isatty()：非交互直接 log.warn「非交互环境：请加 yes=True 显式确认」并返回 1；input() 包 try 捕获 EOFError/KeyboardInterrupt → log.warn「已取消（未删除任何会话）」并返回 1，任何情况下记录状态不被修改。
- 回归验证：selftest 删除组增加：stdin 替换为空 StringIO、不带 yes 调 cmd_delete → 返回 1、不抛异常、记录状态与 cloud.sessions 均未变。
- 复核状态：待验证（unconfirmed）
- 实施备注：实施记录未见明确对应条目（待排期确认）。

#### PYC-F11 · Python selftest 对上述缺口全部无断言
- 原始编号：py-core-py-core-F11
- 位置：doubao_gui/selftest.py:242-267（步骤 13 P1-1 断言组，仅覆盖 accounts.json）
- 类别：missing
- 严重度：low
- 现象：Python selftest 对上述缺口全部无断言：manifest/cloud 损坏留档（PYC-F1）、删除前导出文件复检（PYC-F2）、URL scheme 过滤（PYC-F3）、user_type 宽松解析（PYC-F4）、同秒打包不撞名（PYC-F5）、账号 ID 校验（PYC-F6）、单文件读取容错（PYC-F8）、files 形态兜底（PYC-F9）、非交互确认（PYC-F10）均无对应检查——所以这些「Node 已修、Python 漏移植」的项可以长期无人察觉地存在（排查时点 selftest 全绿）。
- 触发条件：任何针对 core.py 的回归/重构，缺断言处再次被改坏时不会报错。
- 根因：selftest 的 P1-1 组只对着 accounts.json 写（B-07 的回归），B-03 的「Python 同构回归」从未落地；Node 侧对 B-14 有「文件名可被 /download 路由接受」断言（mjs:4293-4296），Python 无对应物。
- 修复方案：按 PYC-F1~F10 各项 regression 字段把断言补进 selftest 对应步骤（P1-1 扩成 manifest/cloud 组；删除组加复检与非交互；渲染组加 scheme 过滤；打包组加同秒两名与单文件容错；账号组加 ID 校验）。
- 回归验证：补完后 selftest 全绿且新断言在修复前为红（可用临时回退单处修复验证断言有效）。
- 复核状态：待验证（unconfirmed）
- 实施备注：实施记录未见逐项对应条目（selftest 此后大幅扩容：258→267 OK，含步骤 19-23 新增组；本条目点名的具体断言归属建议按 selftest 当前步骤清单逐一核对）。

## 七、py-gui —— doubao_gui.py（14 条：高 1 · 中 2 · 低 11）

#### PYG-F1 · 后台任务执行时才读 Tk 控件：竞态改账号 + 跨线程 Tcl 故障
- 原始编号：py-gui-py-gui-F1
- 位置：doubao_gui/doubao_gui.py:676（同根因另见 730/810/831/841/843/926/937/955 及 ws() 的 16 处后台调用点）
- 类别：bug
- 严重度：high
- 现象：任务提交后、执行前在主线程改动下拉账号或勾选，任务按改动后的值执行；并观测到跨线程 Tcl 访问故障。① 竞态实测：100ms 提交占位任务占住 worker，300ms 提交探测任务（此时下拉=default），500ms 主线程把下拉切到 acc-2，700ms 释放 → 任务实际作用于切换后的 acc-2。② RuntimeError 实测：主线程不在 update 循环时后台 self.ws() 抛「main thread is not in main loop」，TaskRunner 记「任务…异常」任务失败。③ 破坏性放大：深度重置会删另一个账号的 profile、分批清理/全自动+删除会删另一个账号的云端会话。
- 触发条件：提交任务后在主线程切换账号或改勾选；或连点两个任务按钮后操作界面；或自动化 harness 手动 pump update() 而不在 mainloop 中。
- 根因：所有 act_* 的 fn() 闭包在 TaskRunner 线程里调用 self.ws()/各 Tk 变量 .get()：任务上下文在「执行时」从 Tk 控件读取，而非提交时在主线程快照（ws()→_selected_account→acct_var.get() 链被 16 个后台任务共用，另有 7 处直接读 BooleanVar/StringVar）。文件自己在 :864-865 写明「tkinter 变量在主线程读好再进后台任务」，但实际未遵守。单 worker 的 TaskRunner 被堵后所有后续任务永不执行。
- 修复方案：在 submit_task 之前的主线程里快照全部上下文（账号 dict/id、headless、collect_force/only、batch size/dry/confirm），以参数形式传进 fn()；_selected_account/ws() 改为接收已解析账号，fn() 内禁止再调用任何 Tk .get() 与 self.ws()/_cdp_for()。
- 回归验证：仿竞态时间线写用例：占位任务占住 worker→提交探测任务→主线程切换账号→释放，断言任务作用于提交时账号；再补「主线程不在 mainloop（手动 update）时提交并执行任务不抛 RuntimeError」用例；两者都跑破坏性路径（深度重置）的账号 id 断言。
- 复核状态：已复核（verified）
- 复核结论：核心 bug（执行时读 Tk 控件 + 跨线程 Tcl 访问抛 RuntimeError 致任务失败）+ 单 worker 队列放大 + 破坏性路径跨账号误伤，均经读码与实跑证实，severity=high 恰当。两处子论断修正：①「挂死」（worker 永久堵死、连跑 3/3）复核未能复现（60 个任务全部正常终结），且发现引用的 probe 脚本在仓库中不存在，该子现象记为「未复现/无法核验」；② free-threading/spec 归因不准——spec 指向常规 GIL 构建，且 RuntimeError 与竞态在 GIL 构建上同样发生，「无 GIL 串行化故出现挂死」的因果不成立。另 act_collect 的 only、act_reset 的 confirm/deep 也在主线程读，「只有 act_publish 和 act_batch 遵守快照」略有低估，不影响结论。
- 实施备注：已实施（[python 第1轮 py-gui-F1]：全部 act_*（16 处 self.ws() + 7 处 Tk 变量读）改为 submit_task 前主线程 snapshot_ctx() 快照 ws/acc/headless/force/only/dry_run，_cdp_for 改收 (ws, acc)，fn() 内零 Tk 读取（findstr 扫描确认）；smoke_gui 增竞态与手动泵 update 两用例）。

#### PYG-F2 · 同进程反复实例化 App：订阅者泄漏、实例无法回收、线程累积
- 原始编号：py-gui-py-gui-F2
- 位置：doubao_gui/doubao_gui.py:143-150
- 类别：bug
- 严重度：medium
- 现象：同进程反复实例化 App（smoke_gui/自动化测试）时 log.subscribers 线性增长、已销毁 App 无法回收、TaskRunner 线程累积。实测：subscribers 0→1（App#1）→2（App#2）；App#1 经 root.destroy()+del+gc.collect() 后 weakref 仍非 None（未被回收）；2 个 App 后 threading.active_count()=3；每条日志都会被灌进所有死实例的 ui_q 且永不消费。
- 触发条件：同进程 ≥2 次实例化 App（自动化/嵌入式调用、将来多窗口；复核注：smoke_gui 单次冒烟不会自行触发）。
- 根因：:148 lambda 闭包持有 self 强引用，模块级全局 log.subscribers（core.py:50）又持有该 lambda → App 永不满足 :146-147 清理条件里的 fn._owner_ref() is None，弱引用清理恒不生效；TaskRunner 的 on_update lambda(:151) 与永不退出的 daemon 线程(:97-98) 同样拴住 App；没有任何地方在 root.destroy() 时摘除订阅者。
- 修复方案：给 App 增加销毁钩子：root.destroy()/WM_DELETE_WINDOW 时 log.subscribers.remove(self._log_sub) 并向 runner 投停止哨兵让 _loop 退出；复核补充：仅改 WeakMethod 不够——on_update lambda 与常驻线程同样拴住 App，必须同时处理。
- 回归验证：实例化 2 个 App 后断言 len(log.subscribers)==1、第一个 App 可被 gc 回收、active_count 不随实例数增长。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因判断准确（referrers 探针证明 App 被两条根级强引用链钉住：模块级全局订阅链 + 常驻线程链，:146-147 的清理永远不可达）。
- 实施备注：已实施（[python 第1轮 py-gui-F2]：TaskRunner._loop 加停止哨兵+stop()，App.shutdown()（WM_DELETE_WINDOW 同路径）摘除 log.subscribers+停线程+销毁；smoke_gui 增两 App 实例后 subscribers==1 / gc 可回收 / 线程数不增长断言）。

#### PYG-F3 · exe --selftest 失败也返回退出码 0（冒烟闸门失效）
- 原始编号：py-gui-py-gui-F3
- 位置：doubao_gui/doubao_gui.py:1188-1189（rc 产生于 :1178）
- 类别：bug
- 严重度：medium
- 现象：打包冒烟闸门 exe --selftest 即使 selftest 失败也返回退出码 0。实测（打桩 selftest.main 返回 1）：main() returned 1、selftest_result.txt 存在，但进程退出码 0；真实 selftest 通过时同样 0——通过与失败无法用退出码区分（spec console=False 下 stdout 不可见，退出码是唯一现成信号；代码 :1171-1175 还把输出落盘 selftest_result.txt 作兜底，反证退出码本应是另一个现成信号）。
- 触发条件：以 DoubaoSessionTool.exe --selftest 做 CI/验收，用退出码判定成败。
- 根因：:1188-1189 `if __name__ == "__main__": main()` 丢弃了 main() 的返回值；对照 selftest.py:522-523 的 `sys.exit(main())` 写法。
- 修复方案：改为 `sys.exit(main())`（--version 路径返回 0、--selftest 透传 rc）。
- 回归验证：真实 selftest 后退出码应为 0；打桩 selftest.main 返回 1 的探针断言进程退出码为 1。复核已用 subprocess.run 取 returncode 与 harness 直接透传两种方式验证（并更正方法论：cmd 行内 `& echo %ERRORLEVEL%` 会在解析期展开旧值，读数无效）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（全文件搜 sys.exit/os._exit/SystemExit/atexit 零匹配，退出码只能由隐含走完决定，恒 0；sys.exit(main()) 对三条路径均不会行为异常）。
- 实施备注：已实施（[python 第1轮]：main() 改 sys.exit(main())，--version 实测退 0）。

#### PYG-F4 · 「新账号名」占位提示从不出现（插入的是空串）
- 原始编号：py-gui-py-gui-F4
- 位置：doubao_gui/doubao_gui.py:359（死代码连带 361-365、690）
- 类别：bug
- 严重度：low
- 现象：头部「新账号名」输入框始终空白，占位提示「新账号名（可选）」从不出现。实测：app.acct_name.get()==''，foreground 已是弱化色却没有文字；聚焦时 _clear_hint(:361-365) 的比较永不成立。
- 触发条件：打开 GUI 查看头部账号名输入框；或依赖该提示理解「＋ 新建账号」的命名规则。
- 根因：:359 `self.acct_name.insert(0, "")` 插入的是空串而非占位文本，导致 :362 的占位符判断、:690 act_acct_add 的同名判断都成为死代码。
- 修复方案：:359 插入 "新账号名（可选）"（并保留失焦恢复逻辑）；或改用原生 placeholder 方案。
- 回归验证：探针断言 app.acct_name.get()=="新账号名（可选）"，FocusIn 后清空且前景色变为 C_INK。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ①]：doubao_gui.py:440 insert("新账号名（可选）") + FocusIn 清空守卫，smoke 断言通过）。

#### PYG-F5 · 队列页任务树没有垂直滚动条
- 原始编号：py-gui-py-gui-F5
- 位置：doubao_gui/doubao_gui.py:636-641
- 类别：missing
- 严重度：low
- 现象：队列页任务树没有垂直滚动条：runner.tasks 上限 200 条(:104) 而 task_tree height=20，超过一屏的历史/错误列只能靠鼠标滚轮，无滚动条拖拽、无进度指示。实测：task_tree.cget("yscrollcommand")==''，而数据页云树的 yscrollcommand 非空（:599-602 挂了 ttk.Scrollbar）。
- 触发条件：任务数超过 20 条后翻看历史任务或错误列（尤其是要看第 200 条附近的旧任务）。
- 根因：_build_queue 创建 Treeview 后未挂 Scrollbar/yscrollcommand（_build_data 的同款代码在 :599-602 有）。
- 修复方案：按数据页写法加 ttk.Scrollbar 并 configure(yscrollcommand=vs.set)。
- 回归验证：探针断言 app.task_tree.cget("yscrollcommand") 非空。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ②]：doubao_gui.py:807，smoke 断言通过）。

#### PYG-F6 · 发布/打包返回 ok=False 时状态条仍显示「✓ 完成」
- 原始编号：py-gui-py-gui-F6
- 位置：doubao_gui/doubao_gui.py:869-876（同类 882-885）
- 类别：bug
- 严重度：low
- 现象：发布/打包返回 ok=False 时状态条仍显示「✓ 完成」。act_publish 只在 if r.get("ok") 里给反馈；wp_cmd_publish 缺 publish.json 时返回 fail0(ok=False)、package_exports 无导出物时返回 ok=False，此时 fn() 不抛错 → TaskRunner 标记 done → 状态条置为「✓ 完成: 发布到 WordPress…」，失败原因只躺在运行日志页。
- 触发条件：未配置 <工作区>/publish.json 就点「发布到 WordPress」；或没有导出产物时点「生成下载包 (zip)」。
- 根因：缺少 else 失败分支：既不 raise 成任务异常，也不向 ui_q 推失败提示/改状态条。
- 修复方案：else 分支 raise RuntimeError(r.get("error") or "…失败，详见运行日志")，让 failed 分支生效。
- 回归验证：空工作区点发布/打包，断言状态条为「✗ 失败」而非「✓ 完成」。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ③]：act_publish else raise :1070-1072、act_package else raise :1083-1084、_poll 渲染「✗ 失败」:1300-1301；探针实测空工作区发布/打包均任务 failed 且状态条「✗ 失败」+圆点危险色）。

#### PYG-F7 · 7 个导入名全文件无引用（死导入）
- 原始编号：py-gui-py-gui-F7
- 位置：doubao_gui/doubao_gui.py:26-34
- 类别：quality
- 严重度：low
- 现象：7 个导入名全文件无引用（AST/正则扫描确认，仅出现在 import 行）：Workspace、save_registry、safe_filename、build_report（core）、cmd_init、load_batch_state（pipeline）、runtime_browser_path（browser）。
- 触发条件：无（静态死代码）；误导读者以为 GUI 用到这些 API。
- 根因：历史重构遗留（smoke_gui 只用 g.App/g.find_browser/g.TOOL_VERSION/g.tk/g.messagebox，不依赖这些再导出）。
- 修复方案：删除未用导入；若确为对外兼容再导出，显式加 __all__ 或注释说明。
- 回归验证：AST 扫描（或 pyflakes）无未用名。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ④]：7 个点名导入已不在 doubao_gui.py:25-34，AST 未用名扫描零未用（pyflakes 本机未装，以 AST 等价扫描替代；core.py 命中为兼容 re-export 属有意保留；本轮顺手删掉 pipeline.py 未用的 import json））。

#### PYG-F8 · --workspace 解析静默容错（漏值/等号形式/未知参数全忽略）
- 原始编号：py-gui-py-gui-F8
- 位置：doubao_gui/doubao_gui.py:79-85
- 类别：edge
- 严重度：low
- 现象：--workspace 解析静默容错：① `exe --workspace`（漏打路径）时 ws 静默保持默认工作区，用户在默认目录里建了数据还以为在指定目录；② `--workspace=D:\ws` 等号形式不被识别，整个参数被忽略；③ 其他未知参数一律忽略。
- 触发条件：命令行漏打/写错 --workspace 的值或使用 = 形式。
- 根因：只做 argv.index + 越界判断即保持默认，无校验、无报错、无用法提示。
- 修复方案：缺值时打印用法并 sys.exit(2)；支持 --workspace=<dir>；未知参数 warn 或拒绝启动。
- 回归验证：两种调用断言：要么非 0 退出带提示，要么工作区确为所给值。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ⑤]：parse_args :93-115 处理 --workspace 漏值（exit 2+报错）与等号形式）。

#### PYG-F9 · probe 的 f.write(eval_js(...)) 未做 None 兜底
- 原始编号：py-gui-py-gui-F9
- 位置：doubao_gui/doubao_gui.py:820
- 类别：edge
- 严重度：low
- 现象：probe 任务里 f.write(drv.eval_js("document.documentElement.outerHTML")) 未做 None 兜底：Page.evaluate 返回 r.get("result",{}).get("value")（cdp.py:199），页面导航中/执行异常时可能为 None，f.write(None) 抛 TypeError → 整个 probe 任务 failed，而 probe_report.json/probe.png 已落盘，dom 半途而废。同函数 :779、:798、:821 行都已加 or 兜底，唯独 :820 没有。
- 触发条件：执行「probe 校准巡检」时页面尚未就绪或 evaluate 异常返回 None。
- 根因：漏写 `or ""` 兜底（同类缺陷已在 778-779、797-798 修过并留注释）。
- 修复方案：改为 f.write(drv.eval_js("document.documentElement.outerHTML") or "")。
- 回归验证：打桩 CdpCollector.eval_js 返回 None，断言 probe 任务 status==done 且 probe_dom.html 为空文件而非任务失败。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ⑥]：probe f.write(... or "") :1005）。

#### PYG-F10 · 下载对话框中途关闭：回调打在已销毁窗口上
- 原始编号：py-gui-py-gui-F10
- 位置：doubao_gui/doubao_gui.py:232-248、222-229、258-265
- 类别：bug
- 严重度：low
- 现象：下载浏览器运行时对话框中途点「关闭窗口」：对话框销毁但下载线程继续跑；完成后 dlg.after(0, finish)(:248) 对已销毁窗口静默失效（实测：对已 destroy 的 Toplevel 调 after 不抛异常也不执行），refresh_browser_status()/_notice() 永不调用，用户看不到「浏览器运行时已就绪」；同时进度回调 apply(:223-225) 里 bar.configure/status.configure 对已销毁窗口抛 TclError（实测：invalid command name ".!toplevel"），在主线程事件循环里刷 traceback（--noconsole 冻结形态下不可见但噪声真实存在）。
- 触发条件：196MB 下载过程中点「关闭窗口」（或下载失败后关窗）。
- 根因：关闭按钮只 dlg.destroy()：不停下载、不摘除挂起的 after 回调、回调内无 winfo_exists() 守卫，完成通知又绑定在已销毁的 dlg 而非 self.root 上。
- 修复方案：关闭=取消（cancel_flag.set() 后 destroy）；apply/finish 首行加 `if not dlg.winfo_exists(): return`；完成通知改走 self.root.after(0, ...)。
- 回归验证：打桩 download_runtime 为慢速进度→构建对话框后立即 destroy→断言无 TclError 抛出且刷新/提示仍发生（经 root.after）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ⑦]：cancel_flag :286、winfo_exists 守卫 :291/:302、完成通知走 root.after :308-309、关窗=取消 :335-340）。

#### PYG-F11 · _log_to 只进不裁（大报告灌爆输出框）
- 原始编号：py-gui-py-gui-F11
- 位置：doubao_gui/doubao_gui.py:1136-1140（对照 1114-1124）
- 类别：quality
- 严重度：low
- 现象：_log_to 只进不裁：「查看报告」把整份 report.md 灌进账号页输出框（大工作区的报告几十上百 KB 全量进 Text 控件），界面滚动/输入变慢；login 类提示同样无上限。同文件的 _echo_out 有 300 行裁剪(:1119-1120)。
- 触发条件：大工作区点「查看报告」；或长时间运行累积大量 login/报告文本。
- 根因：两套写入逻辑(_echo_out/_log_to)只有前者实现了行数上限。
- 修复方案：_log_to 复用同一裁剪策略（>300 行删前 100 行）或对超长 payload 头部截断+省略号。
- 回归验证：探针连续向 login_out 灌 1000 行，断言行数稳定在有界区间。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ⑧]：_log_to 300 行裁剪 :1346-1353）。

#### PYG-F12 · 分批「每批」非整数被静默兜底为 200
- 原始编号：py-gui-py-gui-F12
- 位置：doubao_gui/doubao_gui.py:913-916
- 类别：edge
- 严重度：low
- 现象：分批「每批」输入非整数（如 "abc"、"2.5"、"50个"）时 int() 抛 ValueError 被静默兜底为 200：任务标签显示「分批全自动清理（每批 200 · 含删除）」，与用户输入不符且无任何提示；预演/真实删除都按 200 跑。
- 触发条件：每批输入框填写非整数字符串后点「分批全自动清理」。
- 根因：except ValueError 后直接 size=200，无反馈通道。
- 修复方案：兜底同时 messagebox.showwarning 告知「输入非法，已按 200 执行」；或直接拒绝执行要求改正。
- 回归验证：输入 "abc" 点分批清理，断言弹出警告且任务标签与用户所见一致。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ⑨]：每批非整数 messagebox 警告 :1115-1119）。

#### PYG-F13 · 「05 · 发布」没有 dry-run 预演入口
- 原始编号：py-gui-py-gui-F13
- 位置：doubao_gui/doubao_gui.py:526-532
- 类别：missing
- 严重度：low
- 现象：「05 · 发布」只有发布按钮 + force 勾选，没有 dry-run 预演入口：publish_wp.cmd_publish 支持 dry_run（publish_wp.py:687、759-763），GUI 未暴露，用户无法先预览 md→Gutenberg 区块转换与 MinIO 图片转存结果，只能真发（或靠 force 覆盖更新）。对照分批清理有「预演（只列出将删除，不执行）」勾选(:549-550)。
- 触发条件：想确认发布效果/图片直链再真发。
- 根因：_build_pipe 的 sec3b 未加 dry-run 控件，act_publish(:863-877) 未透传 dry_run。
- 修复方案：sec3b 增加「预演（不发布）」勾选，act_publish 在主线程快照后传 dry_run 给 cmd_publish，并按 dryRun 结果汇总提示。
- 回归验证：勾选预演点发布，断言 cmd_publish 收到 dry_run=True、返回 published[].dryRun 且不创建文章。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ⑩]：发布 dry-run 勾选与透传 :1057/:1065-1066，smoke 断言通过）。

#### PYG-F14 · main() 的 makedirs 无错误处理，只读目录启动即裸崩
- 原始编号：py-gui-py-gui-F14
- 位置：doubao_gui/doubao_gui.py:1180
- 类别：edge
- 严重度：low
- 现象：main() 里 os.makedirs(ws_root, exist_ok=True) 无任何错误处理：冻结形态下 ws_root 由 _default_workspace(:40-46) 定为 exe 同目录/doubao_workspace，若 exe 位于不可写目录（如 Program Files 且未提权），启动即抛未捕获 PermissionError，用户只看到裸 traceback（console=False 时连 traceback 都不可见，表现为「双击没反应」）。
- 触发条件：把 DoubaoSessionTool.exe 放到只读/需提权目录后启动。
- 根因：工作区创建失败没有降级路径（browser.py:87-93 的 choose_install_root 对运行时目录做了可写性回退，工作区没有对应处理）与用户可读的报错。
- 修复方案：makedirs 包 try/except：失败时回退到 %LOCALAPPDATA%\DoubaoSessionTool\doubao_workspace 并提示，或给出明确错误对话框而非裸 traceback。
- 回归验证：以只读目录模拟（打桩 os.makedirs 抛 PermissionError），断言要么回退到备用目录并提示，要么弹出可读错误而不是进程静默退出。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python ⑪]：makedirs 失败回退 %LOCALAPPDATA% + 可读报错 :1393-1406）。

## 八、py-pipeline —— pipeline.py（10 条：高 1 · 中 5 · 低 4）

#### PYP-F1 · cloud 存在但 sessions 为空时，cmd_init 往真实工作区注入假会话
- 原始编号：py-pipeline-py-pipeline-F1
- 位置：doubao_gui/pipeline.py:39-41（注入分支 52-59）
- 类别：bug
- 严重度：medium
- 现象：cloud_sessions.json 存在但 sessions 为空数组时，防污染守卫判定 prev_count==0，直接把 4 个假会话 + 4 条 sample_data 假链接写进真实工作区：cloud 变成 ['cur001','a001','b002','c003','d004']，links.txt 变成 4 条本地样例路径。且这些假会话很可能永久残留——scan 的残留清理有覆盖面安全阀（pipeline.py:267），若真实账号只有 3 个会话而 before=8，3*2>=8 不成立，走 :276 只告警不清理，假会话一直留在「云端会话」表里被后续每轮 batch/collect 反复空转。实测：先 save_cloud({"sessions": []}) 再 cmd_init(force=False) → rc=0 且 cloud 被写成 5 个假会话；注入后再 scan 3 个真实会话 → 「[WARN] 缓存 8 条 > 本次扫描 3 条，覆盖面不足，跳过残留清理（防误删）」。
- 触发条件：账号已执行过 scan 但扫到 0 个会话（侧边栏为空/接口降级/未登录态误判），或新建账号尚未 scan；此时点 GUI「分批清理」或「全自动+删除」，两者都会在 :322/:468 调 cmd_init(force=False) 走进注入分支。
- 根因：守卫只看「云端缓存里的会话数 > 0」，把「cloud 文件存在但为空」与「从没扫过」混为一谈。Node 版同样只比对 sessions.length（mjs:3043-3050），是双端共有的缺陷——云端为空 ≠ 工作区是干净的，raw/exports 里可能已有真实爬取产物。
- 修复方案：把守卫条件从「会话数>0」改成「工作区有真实痕迹」：cloud 文件存在或 load_manifest() 非空或 raw/export/download 任一非空即判定为真实工作区，只补空清单/空 manifest 不注入样例；仅当整个 ws.root 确实是首次创建时才注入；注入前再打一条醒目的 WARN。
- 回归验证：selftest 增断言：cloud={"sessions": []} 且无 links/manifest，调 cmd_init(force=False) 后 cloud["sessions"]==[] 且 links.txt 只有表头、sample_data 为空；再构造 scan 后 before=8/本次 3 的场景断言假会话被清掉（后者依赖清理策略调整）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（含小出入：build_cloud 实际写 5 条含 cur001，「4 个假会话」应指 4 个非当前假会话/4 条样例链接，自己列出的 5 个 id 与实测一致，不影响结论）。下游影响佐证：假会话进不了 live_list 却留在 pending，每轮触发过滤未命中报错，直到三次尝试跳过预算才停转。
- 实施备注：已实施（[python 第1轮]：cmd_init 守卫改为 _ws_has_real_traces（cloud 文件存在/manifest 非空/raw·export·download 任一非空即只补空清单绝不注入样例，全新工作区注入前打醒目 WARN），探针实测全过；Node 侧 [node 第1轮 core-F1(init)] 同款守卫落地）。

#### PYP-F2 · cmd_init(force=True) 漏删 batch_state.json，重建后会话被当「已终结」跳过
- 原始编号：py-pipeline-py-pipeline-F2
- 位置：doubao_gui/pipeline.py:35-37（force 清理清单）
- 类别：missing
- 严重度：medium
- 现象：cmd_init(force=True) 重建工作区时漏删 batch_state.json：旧账本的 completed/attempts/failUpd 全部残留。重建后重跑 batch，账本里标记过 completed 的会话 ID 会被 :336 的 pending 过滤直接当成「已终结」跳过——用户以为重建后从头跑，实际那些会话再也不会被采集/导出。实测：写入 {"completed":{...}} 后调 cmd_init(ws, force=True)，batch_state.json 原样留在目录里。
- 触发条件：任何以 force=True 调 cmd_init 的路径（当前仓库里只有 selftest.py 与 test_publish_e2e.py；GUI 的「清空业务数据」确实删了 batch_state.json，所以线上暂未爆），以及未来任何脚本/CLI 复用 cmd_init(force=True) 的场景。
- 根因：force 分支手工列举了 4 个目录 + 4 个文件，漏了落在 ws.root 下的 batch_state.json（和 probe 三件套）。Node 版 cmdInit 走 enumerateBusinessPaths（mjs:3034→1483），注释明确要求必须包含 batch_state.json，否则「重跑 batch 会按旧账本把会话当已终结直接跳过」。
- 修复方案：与 Node 对齐：把 force 分支的清理改成枚举式清单（links/manifest/cloud/report/batch_state.json/probe 三件套），或直接删 os.path.join(ws.root, BATCH_STATE_FILE)。
- 回归验证：selftest 增断言：cmd_init(force=True) 后 batch_state.json 不存在；并断言重建后 cmd_batch 会把此前 completed 的会话重新纳入 pending。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮]：force 清理清单补 batch_state.json+probe 三件套，实测重建后账本为空）。

#### PYP-F3 · cloud/manifest 半截损坏被空状态覆盖且不留档（与 PYC-F1 同根因）
- 原始编号：py-pipeline-py-pipeline-F3
- 位置：doubao_gui/pipeline.py:39（根因 core.py:304-309）
- 类别：bug
- 严重度：high
- 现象：cloud_sessions.json / manifest.json 解析失败时被静默当成「不存在」返回默认值，随后任何 save 都用空状态覆盖残存文件，且不留档、只有一条 warn。实测 R5：把 89 条真实会话的 cloud 写成半截 JSON 后调 cmd_init(force=False)，load_cloud() 返回 {'sessions': []}，cmd_init 直接把文件覆盖成 5 个假会话，目录里没有任何 .corrupt-* 留档，89 条会话记录全部消失。manifest 同理会被 cmd_crawl（core.py:808+845）用空 dict 覆盖，状态机/deleted/unshareable 终态与 conversation_id 全丢；batch_state 同理（load_batch_state 裸 except 返回默认）。
- 触发条件：cloud_sessions.json 或 manifest.json 半截/损坏：被外部编辑器改坏、同步工具（OneDrive 等）写坏、磁盘错误、或双端（Node/Python 共用同一工作区）异常写入。Python 自身走 _atomic_write_json 原子写，不是自发崩溃场景，但工作区互通 + 手工编辑是真实入口。
- 根因：Workspace.load_json（core.py:293-310）对 JSONDecodeError 只 log.warn 后返回 dflt，不 rename 留档；pipeline.py:39 的防污染守卫因此把「读不出来」当成「0 个会话」，径直走样例注入覆盖。Node 版 loadJson（mjs:997-1016）已把这条列为「v1.0.0 审计确认的真实数据丢失路径」并改为先留档再回退、留档失败直接抛错；core.py:417-435 给 accounts.json 做了留档，却漏了 workspace 的 manifest/cloud/batch_state。
- 修复方案：把 load_registry 的留档逻辑下沉成 _load_json_archiving 供 Workspace.load_json / load_batch_state 复用：解析失败先 os.replace 成 .corrupt-<ms>[-n]（不撞名），留档失败直接 raise 阻止后续覆盖，并 log.error 提示；另外 cmd_init 的守卫应把「cloud 文件存在但读不出」也当成真实工作区（拒绝注入样例）。
- 回归验证：selftest 增断言：写半截 cloud_sessions.json → load_cloud() 后目录出现 .corrupt-* 且原内容可恢复；cmd_init(force=False) 不得改写该文件；同样覆盖 manifest 的留档分支。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因定位准确，R5 全流程实测复现（场景 A：89 条会话被 5 个假会话覆盖且零留档；场景 B：manifest 终态丢失；场景 C：batch_state 默认值回退）。补充：cmd_init 覆盖 cloud 的前置条件是 manifest.json 与 links.txt 均不存在（:27-30 有任一即 return 1）。
- 实施备注：已实施（[python 第1轮 py-core-F1]：load_json 留档 + cmd_init 守卫；实施记录确认 load_json 与守卫落地，batch_state 的留档复用未见明确条目）。

#### PYP-F4 · 驱动 produce_share_link 返回 None 时整轮采集中断（Node 契约防护未移植）
- 原始编号：py-pipeline-py-pipeline-F4
- 位置：doubao_gui/pipeline.py:114-116
- 类别：edge
- 严重度：medium
- 现象：drv.produce_share_link(session) 返回 None 时，下一行 result.get("ok") 直接抛 AttributeError: 'NoneType' object has no attribute 'get'，整轮自动采集中断——队列里后续会话全部采不到，异常一路冒到 GUI TaskRunner 记为「任务异常」。复核补充加重后果：崩溃发生在 :168 保存之前，同轮已成功采集的会话其 manifest/cloud/links.txt 也不会落盘（实测场景 B：manifest keys 为空、s1 链接未入 links.txt）。
- 触发条件：collector 是开放注入点（GUI 传 CdpCollector/MockCollector，二者所有分支都返回 dict，内置驱动不触发）；自定义/旧版/第三方驱动漏写 return 或 return 无值时触发。Node 版正是为这个真实事故加的契约防护（mjs:406-408 注释）。
- 根因：Python 移植时丢掉了 Node 的 `|| {ok:false, reason:'驱动未返回结果…'}` 兜底，直接信任驱动返回值。
- 修复方案：改为 `result = drv.produce_share_link(session) or {"ok": False, "reason": "驱动未返回结果（produce_share_link 返回了空值）"}`；顺手把异常也按失败结果处理（log.error 后 continue），避免单个会话击穿整轮。
- 回归验证：selftest 增 NoneDriver（produce_share_link 返回 None），断言 cmd_collect(auto=True) 返回 0、日志含「驱动未返回结果」、其余会话仍被正常采集。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（场景 A 全 None、场景 B 第 2 个 None 均在 :115 崩溃，produce_share_link 仅被调用 1 次；异常穿透 cmd_collect，save_manifest/save_cloud 与 links.txt 追加都不执行）。
- 实施备注：已实施（[python 第1轮 py-pipeline-F4]：or 兜底 + 包 try/except（异常按失败处理不击穿整轮），探针实测 NoneDriver 下整轮返回 0、其余会话照常采集、manifest/cloud/links 落盘）。

#### PYP-F5 · batch_no>0 的轮次 pending 为空时 batch[0] 抛 IndexError
- 原始编号：py-pipeline-py-pipeline-F5
- 位置：doubao_gui/pipeline.py:344-347
- 类别：edge
- 严重度：low
- 现象：batch_no>0 的轮次里 pending 为空时 batch=[]，:347 的 batch[0] 抛 IndexError: list index out of range，整条分批任务崩掉（不是优雅结束）。实测通过让本轮结束后白名单覆盖全部重试会话复现：第 1 轮正常跑完（终结 1 · 留待重试 3），第 2 轮直接 IndexError。Node 同结构不崩只是偶然——batch[0] 取到 undefined，然后靠 500 轮上限耗尽。
- 触发条件：本轮执行中 cloud.whitelist / current_session_id 增长把 retried 的会话全部挡掉（当前 GUI 单任务串行、白名单无进程内写入方，未找到自然触发路径）；另一入口是运行期手工编辑 batch_state.json 把全部 ID 记成 completed。
- 根因：循环顶部的 `if not pending: return 0` 只在 batch_no==0 生效（:341-343），后续轮次没有 `if not batch: break` 兜底；Python 的列表下标越界直接抛异常，JS 取越界元素得 undefined。
- 修复方案：在 :345 前加 `if not batch: log.info("没有待处理会话，分批任务结束。"); break`；同时把 :414 的结束判定抽成小函数，避免两份 pending 计算漂移。
- 回归验证：monkeypatch cmd_delete 在本轮把全部会话写入 whitelist，断言 cmd_batch 正常返回 0 且日志出现「没有待处理会话」而非 IndexError。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python 批 ①]：空批次 break）。

#### PYP-F6 · cloud 里 "sessions": null 时 cmd_batch 与 cmd_scan 双处崩
- 原始编号：py-pipeline-py-pipeline-F6
- 位置：doubao_gui/pipeline.py:334（cmd_scan 侧 239/246/263）
- 类别：edge
- 严重度：medium
- 现象：cloud_sessions.json 里 "sessions": null 时两处崩：cmd_batch 在 :334 抛 TypeError: 'NoneType' object is not iterable；cmd_scan 在 setdefault 之后迭代/append 同样抛 TypeError，被 :285 的 except 吞成一句「扫描失败: 'NoneType' object is not iterable」（连文件名都没有）。实测两种调用均复现（对照组 sessions 键缺失则正常，证明崩因是「值为 null」而非缺键）。
- 触发条件：手工编辑/外部工具把 sessions 写成 null（JSON 合法、语法没问题，只有值是 null），或旧版本/双端写入过该形态。Node 用 `(cloud.sessions || [])` 全文 20+ 处容忍，Python 只有 :369 加了 or []，同文件内两种写法不一致。
- 根因：用 cloud.get("sessions", []) / setdefault("sessions", []) 防「键不存在」，但防不住「键存在值为 null」。
- 修复方案：统一写成 `cloud.get("sessions") or []`（:334）与 `cloud["sessions"] = cloud.get("sessions") or []`（:239 替换 setdefault），并给 cmd_scan 的 except 补上文件路径与「sessions 不是数组」提示。复核建议在 load_cloud 统一归一化而非逐点打补丁（同模式还存在于 core.py:328 cloud_find、:362-363 cloud_upsert、mock.py:137 等）。
- 回归验证：save_cloud({"sessions": None}) 后分别调 cmd_batch(once=True) 与 cmd_scan（假驱动），断言都返回 0/正常结束而非 TypeError。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确，两条路径实测复现（settrace 定位 cmd_scan 首崩于 :246；load_cloud 对 JSON 合法的 null 值原样透传）。severity=medium 合理：需外部/手工把值写成 null 才触发，属崩溃+信息不足，未观测到数据损坏。
- 实施备注：已实施（[python 第1轮 py-pipeline-F6]：core.load_cloud 统一归一化（非 dict→{sessions:[]}、sessions 非 list→[]），cmd_scan or 形式双保险且 except 补工作区路径与「sessions 不是数组」提示，探针实测两调用均返回 0）。

#### PYP-F7 · dry_run=True 且未启用删除时预演文案误导
- 原始编号：py-pipeline-py-pipeline-F7
- 位置：doubao_gui/pipeline.py:487-488
- 类别：quality
- 严重度：low
- 现象：dry_run=True 且 auto_delete=False 时打印「DRY-RUN 预演模式：所有删除操作只列出、不执行」，但第⑤步实际打的是「清理层 —— 未执行（安全默认）」：一次删除都没列出，用户却以为已经预演过将删除清单。实测复现该误导文案。Node 版已修（mjs:3250-3255 对「未启用自动删除」单独告警）。
- 触发条件：以 dry_run=True、auto_delete=False 调 cmd_run_pipeline（当前 GUI 的 act_run/act_run_full 都不传 dry_run，只有脚本/测试/未来 CLI 能触发）。
- 根因：移植 Node cmdRun 时只搬了 dry_run 的第一种文案，漏了 3248-3255 的分支。
- 修复方案：dry_run 且 not eff_auto_delete 时 log.warn("DRY-RUN 只作用于删除层：本次未启用自动删除（auto_delete=False），不会产出「将删除清单」")。
- 回归验证：selftest 捕获日志断言两种组合的文案：auto_delete=False+dry_run=True 必含「只作用于删除层」，auto_delete=True+dry_run=True 必含「只列出、不执行」。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python 批 ②]：「DRY-RUN 只作用于删除层」点破分支）。

#### PYP-F8 · cmd_batch 收下 yes 参数但从未使用，live 删除无闸门
- 原始编号：py-pipeline-py-pipeline-F8
- 位置：doubao_gui/pipeline.py:320
- 类别：missing
- 严重度：medium
- 现象：cmd_batch 签名收下 yes=False 但函数体里一次都没用到：live=True 且 dry_run=False 时既不确认也不拒绝，直接对每批执行网页端真实删除（:357-358）。任何按文档以为 yes 是确认开关的调用方，不带 yes 也会照删。
- 触发条件：当前仓库内两个调用方都显式传 yes=True 且 GUI 上游有 DELETE 输入框 + askyesno 双闸，所以线上暂未爆；触发条件是未来 CLI/脚本/新 GUI 按钮直接调 cmd_batch。Node 版把它做成了硬闸门（mjs:3132-3136，注释记录了同型事故）。
- 根因：参数只解构不消费；Python 端没有 confirm 交互（同步函数跑在 GUI 工作线程里，input() 会挂住线程），移植时把整段闸门删掉了而不是换成「拒绝执行」。
- 修复方案：补非交互式闸门：`if live and not dry_run and not yes: log.error("即将执行网页端真实删除：请显式传 yes=True 确认（或先 dry_run=True 预演）"); return 1`。保持同步、不引入 input()。
- 回归验证：selftest 增断言：cmd_batch(live=True, dry_run=False, yes=False) 返回 1 且 manifest 无记录进入 deleted；yes=True 时仍返回 0。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 py-pipeline-F8]：非交互式 yes 闸门，实测 yes=False 拒绝且无记录进 deleted、yes=True 正常）。

#### PYP-F9 · Python 端没有增量水位线与 syncedTo（功能缺口）
- 原始编号：py-pipeline-py-pipeline-F9
- 位置：doubao_gui/pipeline.py:223-235（scan）、86-89（collect）
- 类别：missing
- 严重度：low
- 现象：Python 端没有 sync_state.json 增量水位线，也没有逐条 syncedTo：scan 每轮都全量枚举侧边栏/接口（cdp.py:660 的 list_sessions 根本不接 watermark 参数），collect 每轮对「已有链接且内容没变」的会话也照样重跑整套悬停→复制 GUI 循环。Node 端实测 1100+ 条增量轮从 22 次请求降到 1 次。另外 collect 的 auto 分支在拿到链接后不写 manifest 记录（Node :444-448 会写 srec.url/title/syncedTo），--only 命中数也不打日志。
- 触发条件：账号会话量大（数百以上）时每次 scan/collect 的耗时与风控成本随全量线性增长；属功能缺失而非崩溃。README.md:154 与 docs/USAGE-v1.0.0.md:197 当时已明确写「Python 端当前不写此文件」，属已知缺口而非回归。
- 根因：Python 移植时只搬了 failUpd 失败预算（:306-310、392-394），没搬 A1/A2 水位线一族；cdp.py:660 的驱动契约也没有 watermark 入参。
- 修复方案：core 增加 load/saveSyncState（只增不减、随业务数据一起清空），cdp.list_sessions 增加 watermark 参数并接枚举早停，collect 在成功拿到链接时写 rec.syncedTo 并跳过已同步会话（注意 Node B-02 的钳制：水位线不得越过尚未采到链接的会话）。
- 回归验证：移植 Node selftest A1/A2/A3 组 11 项断言（整页早停只翻 2 页、水位线高于首页最大值时第 1 页即停、syncedTo 落 manifest、sync_state.json 随清空删除、失败钳制分支）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第2轮 门禁反馈]：core load/save_sync_state+max_update_time（Node 同构格式/只增不减/原子写）；cdp recent_conv_enum_src watermark 早停+stoppedEarly、list_sessions_api 分列表 meta 防归档抬水位线；cmd_collect 全量对齐 Node（syncedTo 跳过/collect_only 标记/--only 命中日志/B-02 钳制/水位线推进）；cmd_scan 消费；sync_state 随清空删；selftest 新增步骤 19 水位线 A1/A2/A3）。遗留：README/USAGE 的「Python 端不写 sync_state」表述需文档方改为「双端均写」（实施记录连续三轮提及）。

#### PYP-F10 · 两处移植残留死代码（clipboard_retries / 无用 manifest 加载）
- 原始编号：py-pipeline-py-pipeline-F10
- 位置：doubao_gui/pipeline.py:77/118（clipboard_retries）、:332（manifest）
- 类别：quality
- 严重度：low
- 现象：两处死代码：clipboard_retries 在 :118 自增后再没被读过（Node 会经 statsSink 回给调用方，mjs:539）；:332 每轮都 load_manifest() 读一次文件但整段循环内从未使用 manifest 变量。
- 触发条件：读代码/维护时的噪音；每轮 batch 多一次无用的 manifest.json 读取（大 manifest 时是真实 IO）。
- 根因：移植 Node 时保留了 statsSink/统计字段的骨架，但 Python 端没有 statsSink 消费方；manifest 变量是从 Node 逐行照抄残留。
- 修复方案：删掉 :332 的 manifest 加载；clipboard_retries 要么并入完成日志（「剪贴板空串重试 N 次」），要么作为返回值/stats 字典吐出。
- 回归验证：a001 首读剪贴板为空的 mock 场景，断言完成日志里出现重试次数（或 cmd_collect 返回值含 clipboard_retries）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python 批 ③]：删无用 manifest 加载 + clipboard_retries 并入完成日志）。

## 九、py-publish —— publish_wp.py（12 条：中 5 · 低 7）

#### PYPUB-F1 · 表格列数不齐时渲染抛 IndexError，整篇发布失败
- 原始编号：py-publish-py-publish-F1
- 位置：doubao_gui/publish_wp.py:538-539（align 由分隔行 split_row 生成 :445-448）
- 类别：bug
- 严重度：medium
- 现象：Markdown 表格的列数不齐时，渲染 Gutenberg 表格抛 IndexError: list index out of range，该篇文档整篇发布失败并记入 result.failed，日志只有一句「发布失败: list index out of range」，看不出是表格格式问题；同批其它文档不受影响（异常被 :807 行的逐任务 try 吞掉）。分隔行比表头短（`| a | b |` + `| --- |`）在 :538 抛；数据行比分隔行宽（`| a |` + `| --- |` + `| 1 | 2 |`）在 :539 抛。Node 对同输入正常渲染（JS 越界得 undefined，cell() 兜底无 class）。
- 触发条件：用 file= 发布任何含「列数不齐」表格的 md。
- 根因：:538/:539 用 b["align"][j] 直接按下标取对齐，而 align 长度只等于分隔行的列数；表头/数据行列数多于分隔行时下标越界。这是 Python 移植时把 JS 的「越界得 undefined」当成「必然等长」造成的差异。
- 修复方案：取对齐时兜底：`b["align"][j] if j < len(b["align"]) else None`；或在 parse 生成 table 块时把 align 补齐到最大列数。
- 回归验证：selftest 步骤 15 增加两种越界用例，断言不抛且 HTML 正常。复核提醒：备选「align 补齐到 max」并非「与 Node 输出逐字对齐」（Node AST 的 align 保持短数组）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因判断准确；唯一不准确处是发现中第二条复现输入的写法（`| a |` + `| --- | --- |` + `| 1 | 2 |` 实测不抛——分隔行反而更宽），:539 的正确触发输入应为「数据行比分隔行宽」，上表已按实测修正。
- 实施备注：已实施（[python 第1轮 py-publish-F1]：align_at(j) 长度兜底，两种越界输入不抛且 <td>2</td> 正常）。

#### PYPUB-F2 · imageMaxBytes 写成 "20MB" 时 ValueError 穿透，发布入口不可用
- 原始编号：py-publish-py-publish-F2
- 位置：doubao_gui/publish_wp.py:97（爆点调用在 :693）
- 类别：bug
- 严重度：medium
- 现象：publish.json 的 imageMaxBytes 写成非数字字符串（如 "20MB"）时，load_publish_config 抛 ValueError，cmd_publish 直接向上抛异常而不是返回 fail0 结果；GUI 里 TaskRunner 只能显示「任务…异常: invalid literal for int() with base 10: '20MB'」，拿不到配置缺失时那段模板指引，发布入口整体不可用。
- 触发条件：publish.json 含 "imageMaxBytes": "20MB"（或任何 int() 吃不下的值）后点「发布到 WordPress」。
- 根因：:97 `max(1024, int(cfg.get("imageMaxBytes") or 20971520))` 对配置值硬转 int；且调用点 cmd_publish:693 位于逐任务 try（:736）之外，异常穿透所有错误处理。Node 用 Number(...) || 20971520 宽松兜底（mjs:88）。
- 修复方案：宽松解析：try int 否则回落默认并 log.warn；同时把 :693 的调用包进 try，失败走 fail0 而不是抛出。复核修正：`int(str(v))` 写法会引入轻微行为回归（float 1e7、True 的取值变化），应改为 `try: int(v or 20971520) except (TypeError, ValueError): 默认`。
- 回归验证：单测 load_publish_config 对 imageMaxBytes ∈ {"20MB","",None,"1024",1e7,true} 的返回值；断言 cmd_publish 在坏配置下返回 fail0 不抛。复核实测：'20MB'/'20 MB'/'20mb' 均 RAISED，其余正常。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（异常穿透路径与 GUI 报错链路逐行核实；imageMaxBytes 不在 _PUBLISH_ENV_MAP 中，环境变量无法覆盖它）。
- 实施备注：已实施（[python 第1轮 py-publish-F2]：imageMaxBytes 宽松解析 + warn 回落且 load_publish_config 调用包 try 走 fail0，六组取值与 Node Number() 语义一致实测）。

#### PYPUB-F3 · force 更新 PUT 恒带 status，静默改变文章可见性
- 原始编号：py-publish-py-publish-F3
- 位置：doubao_gui/publish_wp.py:785（下发点 :797）
- 类别：compat
- 严重度：medium
- 现象：force 更新（或 WP 同题命中后按 force 更新）走 PUT 时，请求体永远带 status：frontmatter 没写 status 就发 cfg.wpStatus（默认 publish），把 WP 里已是 draft/pending/private 的文章静默改成发布态；反过来若 publish.json 里 wpStatus 是 draft，会把已发布文章静默撤回草稿。文章可见性在用户无感知的情况下被改变。
- 触发条件：文章曾以草稿发布（frontmatter status: draft 或 cfg.wpStatus=draft），之后 frontmatter 去掉 status 行并勾选 force 重新发布（GUI 有「已发布过的更新原文（不新建）」勾选，路径可达）。
- 根因：:785 无条件构造 "status": meta.get("status") or cfg.get("wpStatus") or "publish"，:797 更新与新建共用 _build_post_fields。Node 的 wpUpdatePost（mjs:677-687）只在 fields.status !== undefined 时才带 status（即「新建兜底 publish、更新保持原状态」）；Python 把只属于新建的兜底也套到了更新路径上。
- 修复方案：把兜底下沉到新建分支：updating 为真时只有 meta.get("status") 才写 status；新建时才回落 cfg.wpStatus → "publish"（既保住 :783-785 注释里「新建不能默认成草稿、否则 REST search 同题幂等漏检」的修复，又不改变更新语义）。
- 回归验证：monkeypatch wp_api_request 捕获 PUT body：无 frontmatter status → body 不含 status；有 → 含；并与 Node 输出 diff。复核实测两侧对照完全一致。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确。补充观察：frontmatter status 为非合法值时 Python 与 Node 在新建路径还有一处细微分歧（Python 新建 body 无 status→WP 默认建草稿；Node 兜底成 publish），修复时可将 :785 取值与 _build_post_fields 的合法性校验一并收敛。现有 e2e 的 force 用例只断言「不新建/无重复」不断言 PUT body，掩盖该回归。
- 实施备注：已实施（[python 第1轮 py-publish-F3]：PUT 状态兜底下沉新建分支（updating 时仅 frontmatter 给了 status 才写））。

#### PYPUB-F4 · SSRF 只判第一跳 + 字面量缺口（与 Node 同款共有缺口）
- 原始编号：py-publish-py-publish-F4
- 位置：doubao_gui/publish_wp.py:305（判定实现在 129-150，取数在 :308）
- 类别：security
- 严重度：medium
- 现象：SSRF 防护只校验原始 URL 的第一跳 host，且只认点分十进制 IPv4 字面量：(a) urlopen 用默认 opener（含 HTTPRedirectHandler）自动跟随 30x，重定向目标不再过 is_private_host；(b) ::ffff:127.0.0.1、2130706433、0x7f.0.0.1、127.1、0177.0.0.1、100.64.0.1 全部判为公网放行。待发布文档里的图片 URL 会被打开发布，构成对内网 HTTP 服务（云元数据 169.254.169.254、内网 MinIO、WP 后台）的未授权请求通道。
- 触发条件：文档含一张指向公网 URL 的图片且该 URL 302 到内网；或直接使用上述非点分私网字面量。诚实说明（发现自带）：本机 getaddrinfo 不接受 2130706433/0x7f.0.0.1/127.1 等变体（gaierror 11001）、[::ffff:127.0.0.1] 无 IPv6 回环可连（WinError 10049），这些字面量未能打出成功绕过连接；「判定缺失」是代码事实（is_private_host 直测证实），「端到端可利用性」仅重定向路径在本机复现（本地 server 302→127.0.0.1 → resolve_image_bytes 返回下载成功；_http_raw 的 MinIO 探测/复核同样跟随）。
- 根因：:305 只对 urlparse(src).hostname 判一次；:308 urlopen 默认跟随重定向且对每一跳不重判；:129-150 手写正则只匹配点分 IPv4，无 IPv6 段、不用 ipaddress、不解析 DNS。Node 完全同款（mjs:290/293/100-113）——属两边共有的缺口，不是 Python 回归。
- 修复方案：用 ipaddress.ip_address()/ip_network() 判定（IPv4+IPv6 全段，含 ::ffff:0:0/96、fc00::/7、fe80::/10），并在跟随重定向前对每一跳 host 重判；有条件时先解析 DNS 校验落点 IP。需同步改 Node 版。复核补充：ipaddress.ip_address() 会拒绝 2130706433/0x7f.0.0.1 等形式（实测 ValueError），修复需同时覆盖（如 getaddrinfo 后校验 sockaddr IP），这恰好顺带堵上 DNS 缺口。
- 回归验证：单测 is_private_host 覆盖 ::1、::ffff:10.0.0.1、fc00::1、fe80::1、fd00::1、169.254.169.254、metadata.google.internal；本地 http.server 起 302→127.0.0.1 端点，断言 resolve_image_bytes 返回 error 而非字节（复核实测端到端下载成功=缺陷坐实，对照组直连被正确拒绝）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因描述准确，未发现夸大或缩水；severity=medium 合理（发布默认路径、GET 盲打为主，请求必然发出）。
- 实施备注：已实施（[python 第1轮 py-publish-F4]：is_private_host 重写为 ipaddress 全段判定（::ffff: 映射解映射、fc00::/7、fe80::/10、100.64/10、.internal、越界点分保守拒绝）+ assert_public_host getaddrinfo 逐 IP 复核堵 DNS 缺口，远程图改 _NoRedirect opener 自行逐跳 fetch 每跳重判 scheme+SSRF；selftest 步骤 15 增 12 组断言并探针实测）。

#### PYPUB-F5 · 「SVG 拒绝转存」死代码（与 WPE-F8 同款，Python 侧）
- 原始编号：py-publish-py-publish-F5
- 位置：doubao_gui/publish_wp.py:340（根因 :279，远程路径 :315-317）
- 类别：security
- 严重度：medium
- 现象：「SVG 拒绝转存」对本地文件是彻底死代码：_ext_from_url 的正则漏 svg，永远返回不了 "svg"，:340 的 if ext=="svg" 永假，任何本地 .svg（含 onload 脚本）都会被转存到 MinIO，Content-Type 记 image/png、Key 记 <hash>.png。实测 logo.svg → {ext:'png', contentType:'image/png'}（Node 同输入一致地失效）。远程路径只在服务端老实声明 image/svg+xml 时才拦得住；URL 无扩展名且服务端回 application/octet-stream 的 SVG 也被 :317 放行（实测 contentType image/jpeg）。
- 触发条件：待发布文档引用本地 .svg 图片，或一个不声明 image/svg+xml 的远程 SVG。落库对象带攻击者控制的 SVG 源码，且挂在匿名可读直链上。
- 根因：:279 扩展名 Alternation 漏 svg 使 :340 不可达；远程只信 Content-Type 且显式放行 application/octet-stream（:317），没有按魔数嗅探真实类型。
- 修复方案：把 svg 加进 _ext_from_url 让 :340 恢复可达，并改为按魔数嗅探（读前 512 字节，含 <svg 或 <?xml 即按 SVG 拒绝）；远程同样嗅探。Node 版同步修改。
- 回归验证：本地 .svg 与无扩展名 SVG 断言返回「SVG 图片拒绝转存」error；远程 application/octet-stream 的 SVG（本地 http.server）同样被拒。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（本地/远端/Python/Node 全部实测）。残留风险分级：对象以 image/* 内容类型落库，浏览器按内容类型渲染不会当 SVG 执行脚本，非立即可用 XSS；但注释宣称的「SVG 拒绝转存」安全边界实际不存在——一旦桶/CDN 改为按嗅探或扩展名提供、或对象被改名/转存为 image/svg+xml，脚本即会执行。
- 实施备注：已实施（[python 第1轮 py-publish-F5]：_ext_from_url 补 svg 分支使判定可达，本地/远程统一在读字节后 _sniff_reject 魔数嗅探（前 512 字节 <svg/<?xml → SVG 拒传、<!doctype html/<html → 伪装拒绝），实测 .svg/谎报扩展名输入拒传、PNG/JPEG 头放行；Node 侧同 WPE-F8）。

#### PYPUB-F6 · MinIO 复核 GET 的友好报错是死代码（urllib 异常模型不匹配）
- 原始编号：py-publish-py-publish-F6
- 位置：doubao_gui/publish_wp.py:236（同类死代码见 :207）
- 类别：bug
- 严重度：low
- 现象：MinIO 上传后匿名直链复核失败时，代码里那句带排查指引的 RuntimeError（「上传后匿名直链校验失败…检查桶策略是否覆盖 …」）永远打不出来；实际抛给调用方的是裸 HTTPError: HTTP Error 404: Not Found，operator 看不到桶策略提示。同类死代码 :207（if r.status not in (404,403) 在 urlopen 下不可达）。
- 触发条件：桶策略没覆盖 minioPrefix 前两段、或 minioPublicBase 配错，导致 PUT 成功后匿名 GET 返回 403/404。实测对 404 端点调 _http_raw → HTTPError 直接抛。
- 根因：:233-236 用「先拿响应再判 status」的写法，与 urllib 的异常模型不匹配——urlopen 只在 2xx 时返回响应，非 2xx 直接抛 HTTPError；Node 的 fetch 不抛、res.ok 判断才成立（mjs:216-219），移植时把 fetch 的语义照搬了过来。
- 修复方案：把复核 GET 包进 try/except urllib.error.HTTPError，在 except 里用 e.code 抛友好 RuntimeError；:207 的探测同理（保留 except 分支，删掉 try 内不可达的 status 判断）。
- 回归验证：起本地 server 对 public_url 返 404/403，断言 minio_upload_if_absent 抛出的消息含「匿名直链校验失败」和 prefix_scope。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python 批 ④]：MinIO 复核 GET 包 HTTPError 抛友好 RuntimeError）。

#### PYPUB-F7 · h1 标题只认 "# " 单一半角空格（与 Node 行为不一致）
- 原始编号：py-publish-py-publish-F7
- 位置：doubao_gui/publish_wp.py:600
- 类别：compat
- 严重度：low
- 现象：h1 标题行 "#" 后不是单个半角空格时取不到标题：split_md_title_and_body("#\tT\n\nbody") 返回 title=""，Node 同输入返回 "T"。文章标题随后退化成 manifest 里的 rec.title 或（file= 且无 post_title 时）文件名。
- 触发条件：手写/外部导入的 md 用 tab 作标题分隔并走 file= 发布（实测两侧输出对照成立）。GUI 批量路径会退回 rec.title，影响较小。
- 根因：:600 line.startswith("# ") 只认一种形态；Node 用 /^#\s+/（mjs:592）接受任意空白。
- 修复方案：改成 m = re.match(r"^#\s+", line)，标题取 re.sub(r"^#\s+", "", line).strip()，与 Node 逐字对齐。
- 回归验证：selftest 增加 "#\tT" 与 "#   T" 用例。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python 批 ⑤]：split_md_title_and_body 改 ^#\s+）。

#### PYPUB-F8 · MinIO PUT 用 120s 超时，与全模块 60s 口径不一致
- 原始编号：py-publish-py-publish-F8
- 位置：doubao_gui/publish_wp.py:227
- 类别：compat
- 严重度：low
- 现象：MinIO PUT 用 120s 超时，而同一模块其它出站请求（图片下载 60s:308、WP API 60s:620、MinIO 探测/复核 60s:190-196）与 Node 版全部出站请求都是 60s；一张接近 imageMaxBytes（默认 20MB）的图在慢速端点上最多能挂住发布任务 120s，与 Node 行为不一致。
- 触发条件：上传大图到慢速 MinIO 端点。
- 根因：:227 单独写死 timeout=120，且绕过了本模块的统一出口 _http_raw(:190-196)，全模块没有共用的出站超时常量。
- 修复方案：定义模块级 OUTBOUND_TIMEOUT=60，PUT 也走 _http_raw；若业务上确实需要更长，先提常量再同步改 Node 版。
- 回归验证：加一条检查所有出站调用点超时一致的单测（monkeypatch urlopen 捕获 timeout 实参），或静态检查 120 不再出现。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python 批 ⑥]：PUT 改 OUTBOUND_TIMEOUT=60 走 _http_raw）。

#### PYPUB-F9 · frontmatter 逗号切列表（与 WPE-F5 同款，Python 侧）
- 原始编号：py-publish-py-publish-F9
- 位置：doubao_gui/publish_wp.py:742（根因在 584-585）
- 类别：bug
- 严重度：low
- 现象：frontmatter 的 title/slug/status 值里含半角逗号时被解析成列表，随后 .strip() 抛 AttributeError: 'list' object has no attribute 'strip'，该篇发布失败，报错信息完全看不出与 frontmatter 有关。实测 extract_frontmatter("title: Hello, World") → ['Hello','World']，:742 链路抛 AttributeError。Node 同样崩（mjs:572 + :3401），两边一致地坏。
- 触发条件：文档 frontmatter 写 `title: Rust, Go 对比`（或 slug/status 带逗号）。
- 根因：:584-585 对「除 excerpt 外任何含逗号的值」一律按列表切分，不区分键的语义；:742 又假定 meta.get("title") 一定是字符串。
- 修复方案：只对 categories/tags 两个已知列表键做逗号切分，其余键保持字符串；或在使用处兜底 join。Node 版（mjs:572）同步修改。
- 回归验证：selftest 增加 frontmatter title 带逗号的用例，断言 extract_frontmatter 返回字符串且 cmd_publish 转换不抛。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 py-publish-F9]：frontmatter 逗号切列表只对 categories/tags 或 [...] 生效，title 带逗号保持字符串实测）。

#### PYPUB-F10 · 列表首项就比基准层级深时被静默丢弃（Node 侧是崩溃）
- 原始编号：py-publish-py-publish-F10
- 位置：doubao_gui/publish_wp.py:500（同根因另见 501）
- 类别：edge
- 严重度：low
- 现象：列表第一项就比基准层级深（文档以 2+ 空格缩进的列表项开头）时，该项被静默丢弃，发布出去是一个空 <ul class="wp-block-list">；Node 同输入直接 TypeError 崩掉、整篇发布失败（见 WPE-F1）。两者都错，Python 是静默丢内容。
- 触发条件：md 列表首行缩进 ≥2 空格（level ≥ 1）且前面没有同级项。实测 render_wp_blocks(parse_md_to_ast("    - deep\n- normal\n")) 只剩 normal 一项。
- 根因：:500 elif nodes: 在 nodes 为空时跳过深层级项（Node 的 nodes[nodes.length-1].children.push 无保护直接崩）；parse 阶段（:472）允许首项 level>0，渲染阶段却没有对应的兜底父节点。
- 修复方案：渲染前把 items 基准层级归一（base = items[0]["level"]，全部减去 base 后再 min(4,…)），或在 nodes 为空时补一个空父节点；与 Node 取同一种修法以保一致。
- 回归验证：单测断言 deep 项不丢，且与 Node 输出一致。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python 批 ⑦]：列表首项深层级补空父节点；Node 侧 [infra F1] renderList 分组递归 + 深层条目提升为本层节点，两端均不丢项）。

#### PYPUB-F11 · 未知块 JSON 救援正则要求键名后必须带引号（Node 可选）
- 原始编号：py-publish-py-publish-F11
- 位置：doubao_gui/publish_wp.py:243
- 类别：compat
- 严重度：low
- 现象：未知块 JSON 片段救援图片 URL 时，Python 要求 image 键后面必须带引号，Node 允许省略：{image:"https://x/download?id=1"}（键不带引号）Node 能救出 URL，Python 救不到 → 该图不转存、正文里留原链（很可能已是死链）。
- 触发条件：含未支持块的导出文档，其「原始片段」里出现非严格 JSON 的键名。真实导出路径 raw 恒为 JSON.stringify 输出（键必带引号，core.py:637），所以只有手写/外来 md 会踩到。
- 根因：:243 正则把键后的引号写成必需（\?\"），Node（mjs:237）是 \?"? 可选。
- 修复方案：把 \?\" 改成 \?"?，与 Node 一致。
- 回归验证：selftest 增加无引号键用例：collect_image_refs('原始片段：{image:"https://example.com/download?id=1"}') 应返回 1 条。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·python 批 ⑧]：_RAW_JSON_URL_RE 首个引号可选）。

#### PYPUB-F12 · 两处 REST 列表查询只取第一页且不翻页
- 原始编号：py-publish-py-publish-F12
- 位置：doubao_gui/publish_wp.py:644（同根因另见 657）
- 类别：edge
- 严重度：low
- 现象：两处 REST 列表查询都只取第一页且不翻页：同题判重 per_page=20（:644）、分类/标签解析 per_page=100（:657）。站点上同关键词文章超过 20 篇时，精确同题那篇可能落在第一页之外 → 判重漏检 → 重复发文；分类法词条超过 100 个时既有词解析不到 → 静默跳过关联（只留一条 warn，文章少挂分类/标签）。
- 触发条件：标题较短/关键词常见的站点积累到 20+ 篇同关键词文章后重跑发布；或 WP 分类/标签数超过 100。
- 根因：查询写死 per_page 且没有按 X-WP-Total/X-WP-TotalPages 翻页的循环；Node 同样（mjs:637、648）。
- 修复方案：同题检索把 per_page 提到 100 并按 X-WP-TotalPages 翻页（或改按 slug/精确标题查询）；wp_resolve_terms 同样翻页取全量词表。Node 版同步。
- 回归验证：monkeypatch wp_api_request 返回两页 posts，断言 wp_find_post_by_title 能翻到第二页的同题文章。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第2轮]：wp_find_post_by_title 翻页（100/页 + X-WP-TotalPages），selftest 步骤 19 含同题翻页断言；Node 侧同 WPE-F7）。

## 十、py-browser-cdp —— cdp.py / browser.py（11 条：中 4 · 低 7）

#### PBC-F1 · 读线程断线退出不置 closed，send 泄漏 pending 并抛原生异常
- 原始编号：py-browser-cdp-py-browser-cdp-F1
- 位置：doubao_gui/cdp.py:116-122（读线程退出路径）与 :145-154（send）
- 类别：bug
- 严重度：medium
- 现象：读线程判定真·断线退出时只唤醒在途请求并 clear pending，没有把 client.closed 置为 True。此后 CdpCollector.ensure()（:599-604）仍复用这条死连接，后续每次 send() 都在已断开的 socket 上抛 websocket-client 原生异常 WebSocketConnectionClosedException（不是约定的 RuntimeError("CDP 连接已关闭")），且 fut 在 self.ws.send() 抛异常之前已插入 self.pending（:153），没有任何 pop 路径 → pending 每次调用泄漏一条，无限增长。复现：断线后 client.closed=False，连发 3 次 send 后 len(client.pending)==3。
- 触发条件：采集/删除过程中 Chrome 进程退出、调试端口被其它程序占用后释放、网络中断——即读线程 recv 抛 WebSocketConnectionClosedException（:108-109 分支）。
- 根因：读线程的退出路径（:102/:107/:114 break）汇合到 :116-122 的清理代码，只处理 pending 不回写 client.closed；send() 对 self.ws.send() 无 try/finally，异常时 fut 残留在 pending 里。
- 修复方案：① reader 的退出清理改为 try/finally，finally 里 client.closed = True 再唤醒并 clear pending；② send() 入口先 if self.closed: raise RuntimeError("CDP 连接已关闭")；③ 把 self.ws.send(...) 包进 try，异常时 self.pending.pop(mid, None) 后抛同一个 RuntimeError。
- 回归验证：用 stub ws（recv 持续抛 WebSocketConnectionClosedException）跑真实 CdpClient.connect：断言 reader 退出后 client.closed is True、len(client.pending)==0、send() 抛 RuntimeError 且连发 3 次后 pending 仍为 0。复核实测 R1-R8 全命中（含 websocket-client 1.9.2 源码级核对：该异常非 RuntimeError 子类）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确；severity=medium 合理（不致数据损坏，但把约定错误换成原生异常直接透传，且死连接被 ensure() 复用时 pending 无限增长）。
- 实施备注：已实施（[python 第1轮 py-browser-cdp-F1]：reader 退出改 try/finally（先回写 closed 再唤醒清空 pending），send() 入口 closed 检查 + ws.send 包 try（异常 pop pending 后抛约定 RuntimeError）；三组 stub 断言进 selftest 步骤 14）。

#### PBC-F2 · ensure_chrome 异常只回收进程、不回收已建连的 CdpClient
- 原始编号：py-browser-cdp-py-browser-cdp-F2
- 位置：doubao_gui/cdp.py:264-268
- 类别：bug
- 严重度：medium
- 现象：ensure_chrome 的 except 分支只回收本次拉起的 Chrome 进程（spawned_pid），从不关闭已建连的 CdpClient。当调试端口本来就活着（spawned_pid is None，附着到既有 Chrome）时，connect 之后的任一步失败（_find_target 返回 None、Target.attachToTarget 失败、Page/Runtime/Network.enable 超时）→ client 既不 close 也不置 closed：websocket fd、守护读线程、client 对象在 GUI 进程生命周期内一直存活，反复重试持续累积。复现：cdp_alive=True + _find_target=None 时抛错后 reader 线程仍存活、ws.close() 调用 0 次；两轮后泄漏 client=2。
- 触发条件：配置端口已被其它 Chrome/程序占用（cdp_alive 为 True 故不 spawn），随后附着/启用域/查找 target 任一环节失败。
- 根因：:264-268 的异常处理只考虑进程回收，遗漏了连接回收；client 变量在 :241 已建连但 except 里没有引用它。
- 修复方案：except 分支里先 try client.close()（注意 client 未赋值情形），再按 spawned_pid 决定是否 close_chrome。
- 回归验证：stub 探针断言抛错后非主线程数为 0、假 ws.close_calls==1。复核实测：场景 A（附着分支）泄漏累积；场景 B（spawn 对照）进程回收生效但连接仍不回收——except 只回收进程。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因表述准确；severity medium 合理（非崩溃/数据丢失，但每次失败泄漏一个 fd + 一个 daemon 读线程，泄漏边界限于 GUI 进程生命周期，重试可累积）。
- 实施备注：已实施（[python 第1轮 py-browser-cdp-F2]：ensure_chrome except 先关已建连 client 再按 spawned_pid 收尸，并对非本次拉起的浏览器打附着告警；专用探针实测附着失败 close_calls==1 且无线程泄漏）。

#### PBC-F3 · 浏览器运行时「旧版本 GC」实际永不回收任何版本
- 原始编号：py-browser-cdp-py-browser-cdp-F3
- 位置：doubao_gui/browser.py:174-186（_register_version）配合 :151-171（_gc_stale_runtimes）
- 类别：missing
- 严重度：medium
- 现象：「旧版本 GC」实际永不回收任何成功安装过的版本：_register_version 只往 .runtime_links 追加、没有任何删除入口，而 GC 的保留集 keep_set = {新版本} ∪ .runtime_links 全部行 → 在册版本永久保留。实测连装 3 个版本后 .runtime_links 有 3 行、磁盘上 3 个 chrome-<ver>/ 目录，显式调用 GC 后 3 个目录依旧全在。每个 Chrome 运行时数百 MB，多次升级后 runtime 目录单调膨胀，与 :153 注释「其余删掉省磁盘」相反；GC 也只在安装成功后跑一次（:438），启动时不清理。
- 触发条件：用户升级浏览器运行时版本，或反复安装不同版本（含换安装根后重装）。
- 根因：缺少「解除注册/保留策略」：_register_version 只增不减，_gc_stale_runtimes 以 .runtime_links 全量为保留集，且无启动期清理、也不清理「在册但目录已不存在」的僵尸条目。
- 修复方案：引入保留策略：只保留 active.json 指向的版本 + 最近 N 个在册版本，安装新版本时把非 active 的旧条目移除后再 GC；GC 时同步清理 .runtime_links 中目录已不存在的行；并在应用启动时跑一次轻量清理。
- 回归验证：连装 3 个版本后断言磁盘目录数 == 保留策略允许数、.runtime_links 行数与实际目录一一对应。注意 dl_smoke.py:95 现有断言「旧版本应保留以便回滚」需按新策略改写。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第2轮 browser⑫]：_prune_registered_versions（active + 最近 N 保留 / 僵尸条目清理 / mtime 同键裁决），dl_smoke 场景三点五改为装第 4 版触发回收并核对清单目录一一对应；[补完·python ⑫] 探针实测连装 4 版本→仅存 3 目录（最旧 v1 回收）、.runtime_links 一一对应、active 指向最新；[补完·python] App._startup_runtime_sweep 启动轻量清理（.staging-* + 修剪清单，后台线程）补齐）。

#### PBC-F4 · 运行时幂等复用只查单一安装根，换根后重复下载 196MB
- 原始编号：py-browser-cdp-py-browser-cdp-F4
- 位置：doubao_gui/browser.py:365-371
- 类别：bug
- 严重度：low
- 现象：幂等复用只查 choose_install_root() 返回的这一个根。若同版本此前因应用目录只读装进了 %LOCALAPPDATA%，后来应用目录变可写（便携目录被移动、或以管理员身份运行了一次），安装根切回应用目录 → 判定「未安装」→ 重新下载 196MB 并解压出第二份。复现 copies=2。
- 触发条件：安装根随可写性变化（Program Files 下以管理员运行 / 绿色便携目录迁移 / 换磁盘）。
- 根因：:367 existing = _valid_runtime_dir(target_root, dir_name) 只覆盖单一 target_root，没有遍历 iter_runtime_roots()。
- 修复方案：existing 遍历 iter_runtime_roots()；命中则把 active.json 写回该版本所在根（或统一指针根）并返回 reused=True，避免重复下载。
- 回归验证：构造两个安装根，先装到 lad_rt 再把安装根切到 app_rt，断言第二次 download_runtime 返回 reused=True 且两份根下合计只有 1 个版本目录。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑬]：download_runtime 幂等复用遍历 iter_runtime_roots；[补完·python ⑬] 探针实测换根后二次下载 reused=True 且兜底根无第二份）。

#### PBC-F5 · CDP 超时环境变量在 import 期 float 硬转，非法值使 GUI/CLI 起不来
- 原始编号：py-browser-cdp-py-browser-cdp-F5
- 位置：doubao_gui/cdp.py:25-27
- 类别：edge
- 严重度：low
- 现象：CDP_SEND_TIMEOUT / RECENT_CONV_EVAL_TIMEOUT 在 import 阶段直接 float(os.environ.get(...))。环境变量填了带单位或格式不对的值（如 DOUBAO_CDP_TIMEOUT=60s）时，import cdp 即抛 ValueError，GUI/CLI 完全起不来，traceback 只指向 cdp.py:25，不提示是环境变量导致。已实测：set DOUBAO_CDP_TIMEOUT=60s && python -c "import cdp" → ValueError。
- 触发条件：用户按注释/文档误填 DOUBAO_CDP_TIMEOUT / DOUBAO_CDP_ENUM_TIMEOUT（带单位、中文逗号等非数字）。
- 根因：环境变量解析没有 try/except 兜底，异常发生在模块导入期，无法被调用方的错误处理覆盖。
- 修复方案：包一层 _env_float(name, default)：非法值 log.warn 提示并返回默认值。
- 回归验证：DOUBAO_CDP_TIMEOUT=60s python -c "import cdp" 应 warn 且退出码 0（当前非 0）；DOUBAO_CDP_TIMEOUT=abc 同理。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑭]：_env_float 宽容解析（子进程实测 60s 回落 / 0.5 生效）；[补完·python ⑭] 原样命令实测 WARN + 退出码 0；[门禁反馈轮] py-selftest 的 P8 断言口径按 "TO= 60" 整数回落格式修正后命中）。

#### PBC-F6 · acquire_share_url 的 dialog 通道缺 stale 过滤与路径限定
- 原始编号：py-browser-cdp-py-browser-cdp-F6
- 位置：doubao_gui/cdp.py:834-845
- 类别：bug
- 严重度：low
- 现象：acquire_share_url 的输入框通道（grab_dialog）只用 re.search(r"doubao\.com", from_dialog) 校验，没有和 baseline 比对 stale；而 clipboard(:849)、body(:854)、network(:859) 三个通道都做了 stale 过滤。上一次分享弹窗遗留的旧链接会被当成本次新链接返回 → 采集到陈旧/已分享过的链接入账。clipboard 通道还比 dialog 更严（要求 /thread|/share/ 路径），同一函数内三套标准不一致。
- 触发条件：上一次运行留下已打开的分享弹窗（或页面输入框残留旧分享链接），本次点击「复制分享链接」后对话框尚未刷新出新链接的窗口期内被轮询命中。
- 根因：:834-845 的 dialog 通道漏了 `and from_dialog not in stale`，正则也未限定 /thread|/share/ 路径。
- 修复方案：改为 if from_dialog and re.search(r"doubao\.com/(thread|share)/", from_dialog) and from_dialog not in stale，与其它三通道对齐。
- 回归验证：页面桩里放一个 value 为旧分享链接的 input，断言 acquire_share_url(baseline=[旧链接]) 在 8s 内不返回该链接。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑮]：acquire_share_url dialog 通道补 stale 过滤 + /thread|/share/ 路径限定）。

#### PBC-F7 · 不校验归属直接附着外来 CDP 端口；doubao.com 子串误判页面
- 原始编号：py-browser-cdp-py-browser-cdp-F7
- 位置：doubao_gui/cdp.py:211（_find_target 正则）与 :217（cdp_alive 即附着）
- 类别：security
- 严重度：medium
- 现象：只要配置端口上已有 CDP 在监听（用户自己的 Chrome 带了 --remote-debugging-port、或别的程序占用了该端口），ensure_chrome 不做归属校验直接附着（:217），并把 pages[0] 当作操作对象；随后若该页 URL 不含 doubao.com 就执行 Page.navigate 把用户当前页导航走（:259，可能丢未保存表单内容），删除会话等破坏性操作也可能落在用户日常 profile 上。另外 _find_target 用 re.search(r"doubao\.com", url) 未锚定主机，https://evil.example/?u=doubao.com 也会被判为豆包页从而跳过导航，之后在该页面上点击/输入/读剪贴板。
- 触发条件：配置的 CDP 端口被外来 Chrome 或其它程序占用；或待附着页面 URL 的 query/fragment 里含 doubao.com 字样。
- 根因：缺少「调试端口归属 + 页面主机」双重校验：cdp_alive 只判断端口能返回 /json/version，_find_target 的 doubao\.com 是子串匹配而非主机匹配。
- 修复方案：① _find_target 改用 ^https?://([^/?#]+\.)?doubao\.com/ 锚定主机；② 非本次 spawn 的附着前，用 /json/version 的 Browser 字段 + Target.getBrowserContexts/进程命令行确认归属，或至少在日志里明示「附着到已在运行的外部浏览器」并要求用户确认；③ 删除类操作前校验页面主机。
- 回归验证：假 CDP 实测（/json/version 任意 Browser、/json/list 返回 evil 伪装页）：cdp_alive→True；_find_target 选中 EVILTARGET（子串误判坐实）；ensure_chrome 附着且跳过导航；对照：普通外部页面被 Page.navigate 导航走。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确；severity=medium 合理（默认 9222 是常见调试端口，现实中用户自带 Chrome 开调试端口即可触发；后果为用户页被导航走/丢失未保存内容，或在含 doubao.com 字样的外部页上执行点击、输入、剪贴板与删除操作）。
- 实施备注：已实施（[python 第1轮 py-browser-cdp-F7]：_find_target 锚定 ^https?://([^/?#]+\.)?doubao\.com/，delete_session 前增 _assert_doubao_page，ensure_chrome 对非本次拉起的浏览器打附着告警；专用探针实测 evil 伪装 URL 不误命中）。

#### PBC-F8 · 版本键含 '+' 后缀时排序反而靠后
- 原始编号：py-browser-cdp-py-browser-cdp-F8
- 位置：doubao_gui/browser.py:195-199
- 类别：edge
- 严重度：low
- 现象：_runtime_version_key 对版本串任一分段非数字就整体返回 (0, ()) 排最后。而 VERSION_RE（browser.py:44）允许 '+' 等字符，于是 chrome-1.2.3+build1 的键是 (0,())，反而排在 chrome-1.2.2 之后（实测 True）。active.json 指针失效时的目录扫描（:219）会选不到真正最新的运行时，回退到旧版本。
- 触发条件：manifest 的 version 带 '+'/'-' 后缀（Chrome for Testing 正式版不会，自建镜像或内部构建可能）。
- 根因：:195-199 遇到非数字段直接判失败返回 (0,())，没有先剥离 build 元数据（'+' 之后部分）或把非数字段当作 0 处理。
- 修复方案：解析前先 v = v.split('+', 1)[0]；分段非数字时记 0（或跳过该段），保证同主版本号的构建号仍参与排序。
- 回归验证：断言 chrome-1.2.3+build1 > chrome-1.2.2，且 chrome-154 > chrome-99 仍成立（dl_smoke.py:39 已有后者）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑯]：先剥 "+" build 元数据再分段；[补完·python ⑯] 补 selftest P1-5 断言 + 探针双验证）。

#### PBC-F9 · 指定下载源名不存在时静默回退全部源
- 原始编号：py-browser-cdp-py-browser-cdp-F9
- 位置：doubao_gui/browser.py:349
- 类别：quality
- 严重度：low
- 现象：sources = [s for s in sources if s[0] == source_name] or sources —— 用户指定了某个源名但该源在 manifest 里不存在（mirrorSources 改名、旧配置残留）时，静默回退到全部源，实际从用户没选的源下载。实测 download_runtime(source_name='BOGUS-NAME') 返回 ok=True 且 source='MIRROR-A'。GUI（doubao_gui.py:230）把 source_name 原样传进来，用户以为只用了自己选的那个源。
- 触发条件：manifest 的 mirrorSources 名称变化后，用户仍选中了不存在的源名（或传入拼错的名称）。
- 根因：:349 用 `or sources` 兜底，把「没选中」当成「选全部」，没有区分显式指定失败与未指定。
- 修复方案：过滤为空时返回 {"ok": False, "error": "未找到名为 <name> 的下载源（可用: …）"}，不要静默回退；source_name 为 None 时才用全部源。
- 回归验证：download_runtime(source_name='BOGUS') 断言 ok=False 且 error 中含该名字；source_name=None 时仍按序尝试全部源。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑰]：source_name 匹配不到显式报错；[补完·python ⑰] 探针 BOGUS 实测 ok=False 含名字）。

#### PBC-F10 · 下载无磁盘空间预检；强杀进程留 .staging-* 永久占盘
- 原始编号：py-browser-cdp-py-browser-cdp-F10
- 位置：doubao_gui/browser.py:419-440（配合 :390 的 mkstemp）
- 类别：missing
- 严重度：low
- 现象：① 无磁盘空间预检：196MB zip 经 tempfile.mkstemp 落在 %TEMP%（可能与安装根不同盘），解压再占约 450MB，峰值约 650MB 无任何检查，解压到一半磁盘满才失败；② 残留清理只覆盖正常返回/异常路径（finally）：进程被强杀/断电时，root 下留下 .staging-chrome-<ver>-<pid> 与 chrome_rt_*.zip，而 _gc_stale_runtimes 的前缀过滤是 startswith("chrome-")（:156），扫不到以 "." 开头的 staging 目录，启动时也没有清理入口 → 永久占盘。
- 触发条件：磁盘剩余空间小于约 700MB；或下载/解压过程中强杀进程。
- 根因：安装流程只做「写失败后回滚」，没有「开始前预检」与「启动期清扫」两件事。
- 修复方案：解压前用 shutil.disk_usage 同时校验 %TEMP% 与 target_root（按 3 倍估算），不足即返回明确错误；在启动时清理 root/.staging-* 与超龄的 chrome_rt_*.zip。
- 回归验证：monkeypatch shutil.disk_usage 返回小剩余空间，断言 download_runtime 在下载前即返回空间不足错误；手动造一个 .staging-chrome-x-1 目录后调用启动清理，断言被删除。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑱]：磁盘预检 + 清理 .staging-*；[补完·python ⑱] 探针伪造 .staging-* 被回收）。

#### PBC-F11 · bundled_browser_path 死代码（已删除，取方案②）
- 原始编号：py-browser-cdp-py-browser-cdp-F11
- 位置：doubao_gui/browser.py:229-237
- 类别：quality
- 严重度：low
- 现象：bundled_browser_path() 定义了「随包捆绑运行时」解析逻辑，但全仓库无任何调用（findstr 全库仅命中定义处 :229）；连带 SOURCE_LABELS 里的 "bundled" 标签（:251）也成为不可达分支——find_browser 只会返回 env/runtime/chrome/edge/none。PyInstaller spec 若真捆绑了 runtime 目录，这段死代码会给维护者「已支持」的错觉。
- 触发条件：阅读/维护代码时误以为捆绑运行时已被 find_browser 覆盖；或将来按 spec 捆绑 runtime 却发现不会被解析。
- 根因：功能未接线：bundled_browser_path 没有进入 find_browser 的三级解析链，也没有被 GUI 引用。
- 修复方案：二选一：① 若 spec 确实捆绑 runtime，就在 find_browser 里把 bundled_browser_path() 作为 runtime 之前的优先来源；② 若不捆绑，删除该函数与 "bundled" 标签。
- 回归验证：grep 全库确认 bundled_browser_path 的调用点数与设计一致；若采用①，造假捆绑目录断言 find_browser 返回它且 source=='bundled'。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施，方案②（[python 第1轮 批 ⑲]：删除 bundled_browser_path 死代码并留理由注释 browser.py:282-283）。

## 十一、py-tests-support —— selftest / smoke_gui / dl_smoke / verify_real / E2E / mock（16 条：中 4 · 低 12）

#### PTS-F1 · 文档门禁计数与代码实测全面漂移
- 原始编号：py-tests-support-py-tests-support-F1
- 位置：doubao_gui/selftest.py:36-411
- 类别：quality
- 严重度：low
- 现象：文档门禁计数与代码实测全面漂移。README.md:201 写「Python 自测（14 步骤 70 断言）」、README:261-262 写「70 断言 / smoke_gui 8 项」、CHANGELOG.md:29/35-37 与 docs/PUBLISH.md:94 写「21 项断言」、CHANGELOG:35 把「块转换/SigV4 离线断言」归到「第 12 步」（与同文件 :28 的「第 15 步」自相矛盾）。实测 selftest：15 个步骤头、95 个 [OK]、0 FAIL；findstr 83 处 check(（其中 13 个 marker 循环展开，83 站点→95 次执行）；块转换/SigV4 实际在步骤 15，步骤 12 是 P8/N6/N9/browser；smoke_gui 实为 10 处 check 站点/9 次执行；doubao_gui 实为 13 个 .py；两套 E2E 各只有 19 处 check。
- 触发条件：任何人按 README/CHANGELOG 的门禁数字核对通过标准都会对不上；按 CHANGELOG:35 去第 12 步找 SigV4 断言会找不到。
- 根因：v1.1.0 期间断言与步骤扩容（新增步骤 15、marker 循环、发布控件断言、E2E 追加断言），文档侧计数没有同步更新，属数字漂移而非代码缺陷。
- 修复方案：把相关文档数字统一改成实测值；更稳妥是在 selftest 末尾打印真实断言计数，让文档数字可被一条命令复核。
- 回归验证：跑 selftest 后统计 [OK] 行数与文档数字一致；findstr 计数应为 83。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：README/CHANGELOG/PUBLISH/ARCHITECTURE/SECURITY 门禁数字订正为实测口径、删掉「第 12 步」表述；门禁行改为「以各自脚本输出为准」/报告生成，避免再次漂移）。

#### PTS-F2 · smoke_gui 声称「update 前取消引导定时」但从未实现
- 原始编号：py-tests-support-py-tests-support-F2
- 位置：doubao_gui/smoke_gui.py:29
- 类别：bug
- 严重度：medium
- 现象：注释写「构建耗时可能已超过 after(250/900) 定时, update 前先取消引导定时, 防止弹窗」，但 smoke_gui.py 全文没有一处 after_cancel。实测探针（复刻 smoke_gui 的打桩与调用顺序）：App 构建耗时 ~13.5s、root.update() ~44-72s，期间 _ensure_browser(+3.2s)、_first_run_hint(+3.5s) 被真实触发。本机装有系统 Chrome 故 _ensure_browser 提前 return；在没有 Chrome/Edge/已下载运行时的机器上会走 askyesno（被桩成 True）→ 进入 show_browser_download_dialog()：弹出 grab_set() 模态框（复核修正：不会自动开始下载 196MB——下载只在点击「开始下载」时启动；自动后果是模态对话框弹出并 grab + 输出污染）。
- 触发条件：App 构建耗时超过 250ms 即触发（本机实测 13.5s 属常态）；浏览器缺失的机器上还会触发模态下载对话框。
- 根因：注释声称的缓解措施（取消定时器）从未实现；定时器无取消入口（after 返回值未保存，全文件无 _guide_jobs）。复核修正：「update() 在定时器未到期时返回」的解释不成立（实测 update 会阻塞到定时器到期并执行回调）；「destroy 连带取消未决 after」未获支持（实测 destroy 后到期报 invalid command name 噪声）。
- 修复方案：① App.__init__ 保存 self._guide_jobs 并提供取消入口，smoke_gui 在 update() 前调用；② smoke_gui 把 _ensure_browser/_first_run_hint 打成 no-op（探针已证明可行）；③ ask* 桩改成返回 False，从根上杜绝「自动同意下载」。
- 回归验证：在无 Chrome/Edge 的干净容器跑 smoke_gui，同时 monkeypatch browser.download_runtime 计数，断言调用 0 次且未创建下载 Toplevel。
- 复核状态：已复核（verified）
- 复核结论：核心问题真实（缓解措施从未实现、引导定时器不可取消且会在 update() 期间真实触发、无浏览器机器上冒烟弹 grab_set 模态窗），但严重度应理解为「冒烟输出/UI 污染 + 注释误导」，不含「自动下载 196MB」。探针 B 复现模态框且 download_runtime 调用 0 次；体积数字属实（205,614,867 B ≈196.1MiB）。
- 实施备注：已实施（[python 第1轮 py-tests-support-F2]：App.__init__ 保存 _guide_jobs 并提供 cancel_guide_jobs()，smoke_gui update() 前调用且 _ensure_browser/_first_run_hint 打 no-op、ask* 桩返回 False、download_runtime 打桩计数断言冒烟期零下载）。

#### PTS-F3 · 版本断言名不副实（只比常量，不读 UI）
- 原始编号：py-tests-support-py-tests-support-F3
- 位置：doubao_gui/smoke_gui.py:37
- 类别：quality
- 严重度：low
- 现象：`check("状态条显示版本 v" + TOOL_VERSION, TOOL_VERSION == "1.1.0")`——断言名说「状态条显示版本」，条件却只是把 core 的 TOOL_VERSION 常量与字面量相比；状态条 Label（doubao_gui.py:418）的文本从未被读取，该 Label 也没存成属性可供断言。
- 触发条件：TOOL_VERSION 升版即让冒烟变红而 UI 实际正确；反之状态条文案坏了这条断言永远发现不了。
- 根因：断言写成「版本基线哨兵」却挂了「UI 显示」的名字；:418 的 Label 未暴露引用，想验也无从验。
- 修复方案：把 :418 的 Label 存为 self.version_label，断言改为 `f"v{TOOL_VERSION}" in app.version_label.cget("text")`；若本意就是版本基线哨兵，则把断言名改成「TOOL_VERSION 与发布基线一致」。
- 回归验证：临时改 TOOL_VERSION 跑 smoke：旧写法 FAIL、新写法 OK；再把状态条文案改坏，断言应变 FAIL。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑨]：版本哨兵读 Label 实文）。

#### PTS-F4 · safe_filename 断言输入选错，对 core.py:103 零覆盖
- 原始编号：py-tests-support-py-tests-support-F4
- 位置：doubao_gui/selftest.py:80
- 类别：quality
- 严重度：low
- 现象：`check("safe_filename 80 截断后尾部点/空格再清一次", safe_filename("a"*79 + ". ") == "a"*79)`。用与 core.py:92-104 等价的变体实测：该输入下带/不带 :103 的 rstrip 结果完全相同——因为 :96 的 strip 在截断前就已去掉尾部 ". "，:103 对该输入是 no-op。换成 "a"*79+" b"（81 字符）才 differs=True。
- 触发条件：常态运行即发生：该断言对 :103 这行 Windows 文件名收尾清理零覆盖，若该行被回退 selftest 仍全绿。
- 根因：断言输入选错：把「截断前就已被 strip 掉的尾部点/空格」当成了「截断后才产生的尾部点/空格」。
- 修复方案：输入改成 `"a" * 79 + " b"`（或补一条等价断言），让 s[:80] 的第 80 个字符落在空格上，真正触发 :103。
- 回归验证：临时把 :103 改成 `s = s[:80]`：新断言 FAIL、旧断言仍 OK（证明旧断言无效）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑩]：safe_filename 输入改 a*79+" b"）。

#### PTS-F5 · P8 环境变量覆盖与端口回退分支零断言
- 原始编号：py-tests-support-py-tests-support-F5
- 位置：doubao_gui/selftest.py:169（P8）、:143（port=None）
- 类别：missing
- 严重度：low
- 现象：① check("P8: 默认超时常量存在且可被环境变量覆盖", CDP_SEND_TIMEOUT > 0) 只验证常量 >0，从未设置 DOUBAO_CDP_TIMEOUT 再导入验证覆盖，cdp.py:25 的环境变量分支零覆盖；② selftest.py:143 只覆盖 port=None；cdp.py:39-45 的「手填非数字 port → warn + 回退默认端口」这条为修复真实崩溃而加的分支没有断言。
- 触发条件：常态运行即发生；改坏环境变量读取逻辑或端口回退分支，selftest 仍全绿。
- 根因：回归断言只取 happy path 的「常量存在」，把注释/文档承诺的行为（可覆盖、非法值回退）写进了断言名而不是断言体。
- 修复方案：环境变量覆盖用子进程验（子进程里设置 DOUBAO_CDP_TIMEOUT 后 assert 常量值）；非法端口补 port="9222a"/""/0/-1 等边界断言。
- 回归验证：把 cdp.py:25 改成硬编码 60，环境变量子进程断言 FAIL；把 port_n<=0 判断删掉，port=0 断言 FAIL。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑪]：P8 子进程验 + 端口回退边界；[python 第4轮] P8 断言在 ANSI 代码页父进程下 stdout=None 的编码 flake 已修（显式 encoding=utf-8））。

#### PTS-F6 · dl_smoke 宣称离线却真实请求官方源（最坏 360s）
- 原始编号：py-tests-support-py-tests-support-F6
- 位置：doubao_gui/dl_smoke.py:27
- 类别：flaky
- 严重度：medium
- 现象：docstring（:2/:31）写「file:// 小 zip, 不拉 196MB」，但 man 带了 `"version": "0.0-test"`，browser.py:304-305 的 iter_sources 会先 yield 官方源 https://storage.googleapis.com/…。实测第一次运行输出「[第1轮/官方 Chrome for Testing] HTTP Error 404」；换网络环境变成连接被重置——官方 https 源被真实请求过，只是靠随后的 file:// 源才拿到 "SHA256" 字样让断言通过。若出口防火墙是 DROP 而非 REJECT，browser.py:395 的 urlopen(timeout=60) 每次阻塞满 60s，3 轮 × 2 源最坏约 360s，「秒级冒烟」退化成分钟级甚至被 CI 判超时。
- 触发条件：任何运行环境；断网/受限网络 CI 最坏约 360s。
- 根因：测试夹具给 man 塞了 version，使官方源排在 mirrorSources 之前；而 _safe_source_url 只拦 scheme、不拦「测试不该外联」。
- 修复方案：把 iter_sources 打成只返回本地 file:// 镜像，或显式 DOWNLOAD_ROUNDS=1 并注释原因。复核修正：直接去掉 version 字段行不通——browser.py:352-354 要求 manifest 必须带 version，否则直接返回「缺少 version」错误，:44 的 'SHA256' in error 断言会失败；DOWNLOAD_ROUNDS=1 只减半不能根除（每次下载调用仍各产生 1 次官方源请求）。
- 回归验证：断网跑 dl_smoke 计时 <20s；monkeypatch urlopen 记录被请求 URL，断言不含 googleapis.com。复核实测：6 次请求中 3 次打向 googleapis，curl 实测该官方 URL 在本环境挂起（25-30s 无响应）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确。分类注意：不会造成假失败（404/URLError 后都会回落 file:// 源使断言通过），实质是「运行时长与输出随网络环境剧烈变化 + 无外网 CI 下有分钟级/超时风险」。完整端到端计时未跑成（沙箱内 urllib 访问该主机的进程被硬杀），360s 结论由已验证的尝试次数 × timeout 加实测挂起行为推得。
- 实施备注：已实施（[python 第1轮 py-tests-support-F6]：dl_smoke 把 iter_sources 打成只返回本地 file:// 源杜绝真实请求官方源；后续 dl_smoke 9 OK / DL-SMOKE PASS）。

#### PTS-F7 · 「缺 SHA256 拒绝安装」分支无用例触达（用例传的是错误值）
- 原始编号：py-tests-support-py-tests-support-F7
- 位置：doubao_gui/dl_smoke.py:43
- 类别：missing
- 严重度：low
- 现象：docstring 第 1 条写「缺 SHA256 拒绝安装」，实际 `download_runtime(dict(man, sha256="0"*64))` 传的是「存在但错误」的校验值，打印的也是「错误 SHA256 被拒绝」。browser.py:360-363 的 `if not expect` 分支（防 manifest 忘跑 make_browser_manifest.py 就分发）没有任何断言触达。
- 触发条件：常态运行即发生；把该守卫删掉，dl_smoke 仍 PASS（只是后面因校验失败而失败，报错信息完全不是预期那条）。
- 根因：用「错误值」代替「缺失值」写用例，文档描述与用例实体不一致。
- 修复方案：补一条 `download_runtime({k: v for k, v in man.items() if k != "sha256"})`，断言 not ok 且 "未提供 SHA256" in error；docstring 的「缺/错」分成两条写。
- 回归验证：删掉 if not expect 守卫，新断言 FAIL。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑫]：dl_smoke 补缺 SHA256 用例且场景四只桩 _is_writable）。

#### PTS-F8 · 场景四把被测函数也桩掉了，断言恒真
- 原始编号：py-tests-support-py-tests-support-F8
- 位置：doubao_gui/dl_smoke.py:101
- 类别：quality
- 严重度：low
- 现象：场景四先 `b._is_writable = lambda d: ...`(:101)，紧接着 `b.choose_install_root = lambda: b.iter_runtime_roots()[-1]`(:102)——后者正是 browser.py:87-93 的被测函数。于是断言 `r.get("installRoot") == ladir`(:104) 恒真：installRoot 由 lambda 决定，与 _is_writable/choose_install_root 的真实实现无关；.writable_probe 落盘探测与「逐个 root 试可写、全不可写退 roots[-1]」逻辑一次都没执行。
- 触发条件：常态运行即发生；把 browser.py:87-93 的实现改坏（顺序反了、循环 break 写错），dl_smoke 仍 PASS。
- 根因：测试同时桩掉了输入（可写性）和被测函数（选择逻辑），只剩一条恒真断言。
- 修复方案：只保留 _is_writable 的桩，删掉 :102 对 choose_install_root 的替换，让真实实现跑；更真的做法是把 app_rt 用 os.chmod 设成只读目录，连 _is_writable 都不桩。
- 回归验证：把 browser.py:90-92 的循环改成「只查第一个 root 就返回」：新写法 FAIL、旧写法仍 PASS。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑫]：场景四只桩 _is_writable）。

#### PTS-F9 · mock 夹具从 Node 手抄时被简化（think 块与双重编码 text 丢失）
- 原始编号：py-tests-support-py-tests-support-F9
- 位置：doubao_gui/mock.py:89
- 类别：missing
- 严重度：low
- 现象：mock.py:89-97 的 b002 的 m2 只有一条纯文本；Node 版（mjs:1848-1864）的 b002 m2 是 think(...) + tb(JSON.stringify({content:…, source:…}))——即「text 字段本身又是一层 JSON 字符串」（对应原文踩坑 #4）。另外 mock.py:98-103 的 c003 只有 1 条消息，Node 是 2 条。其余夹具与 Node 逐字一致。Python 侧样例链路因此不再触达 core.py:169-179 text_of 的 dict→json.dumps 分支与 deep_json_loads 的「文本再解一层」；b002 思考块在样例渲染链路也无覆盖。
- 触发条件：常态运行即发生。
- 根因：Python 夹具从 Node 版手抄时被简化，两侧没有夹具一致性测试兜底。
- 修复方案：把 Node 版 b002/c003 的 message_list 原文搬回 mock.py（保留 think 块与 JSON.stringify({content, source}) 形态），并补一条断言把第二层解码钉成活回归。
- 回归验证：把 deep_json_loads 的循环改成只解 1 层：新断言 FAIL、当前用例全绿。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑬]：mock.py 搬回 Node 版 b002/c003 夹具（think+双重编码）并补 selftest 断言。实施偏差（如实转录）：断言按字面「'内部调参手册 v3' in 渲染出的 md」必失败——渲染层 dig→deep_json_loads→text_of 只取 content、source 元数据不进 md（与 Node 一致，Node selftest 断言的也是 content「批量大小建议从 8 开始」），故断言改为 content 并在 selftest 注释说明；夹具变更后 b002/c003 的导出消息数与截断失败行为经复核探针确认不变）。

#### PTS-F10 · 三个门禁脚本的临时目录均不清理（%TEMP% 持续堆积）
- 原始编号：py-tests-support-py-tests-support-F10
- 位置：doubao_gui/selftest.py:27、smoke_gui.py:27、dl_smoke.py:21
- 类别：quality
- 严重度：low
- 现象：selftest.py:27、smoke_gui.py:27、dl_smoke.py:21 的 mkdtemp 均无 try/finally / atexit 清理，脚本末尾直接 return/sys.exit。实测（跑过一轮 selftest + 一轮 smoke_gui + 两轮 dl_smoke 后）%TEMP% 下残留：doubao_py_selftest_* 17 个、gui_smoke_* 6 个、dl_test_* 5 个；而 test_publish_e2e.py:218 有 shutil.rmtree，其目录 0 残留。
- 触发条件：每跑一次门禁就留一套含样例页/导出/zip 的目录；CI 每次构建都会堆积，且 selftest 的目录里含完整导出 HTML/MD。
- 根因：三个脚本没有统一的临时目录生命周期约定，只有 test_publish_e2e 写了 finally。
- 修复方案：统一加 try/finally shutil.rmtree；若要失败留现场，就照 test_publish_e2e 的「失败才保留并打印路径、成功必删」策略。
- 回归验证：跑完三个脚本后 %TEMP% 对应前缀增量应为 0。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑭]：三脚本 atexit 清理临时目录）。

#### PTS-F11 · verify_real 未登录/超时也退出码 0（门禁无法区分成败）
- 原始编号：py-tests-support-py-tests-support-F11
- 位置：doubao_gui/verify_real.py:31
- 类别：bug
- 严重度：medium
- 现象：verify_real.py:24 只是 print `[2] 登录态: loggedIn=...`，loggedIn=False、hasChatInput=False、wait_ready() 20s 超时返回空字典全都不会改变控制流；脚本末尾 :31 print("VERIFY_DONE") 后正常结束 → 退出码 0。全文只有「账号不存在」（:16）会 sys.exit(1)。已实测导入面正常，问题在结果判定面。覆盖面也窄：只验「附着 + 登录态 + recent_conv URL 捕获」三步，不覆盖采集/导出/发布任一环节。
- 触发条件：未登录、登录态失效、profile 被锁等「连上了但没登录」场景，人工验收或脚本化门禁都会拿到退出码 0 + VERIFY_DONE，与真正通过无法区分。
- 根因：工具把「连通性」当结论输出，没有把三步结果汇总成布尔、也没有 exit code 契约；顺带 :28-30 先 close_chrome(spawned_pid) 杀浏览器再 drv.close() 关 CDP 客户端，顺序与 cdp.py:919 注释契约（先关 websocket+读线程，再按需回收 Chrome）相反。复核修正：「同一 pid 会被 taskkill 两次」在该调用路径不成立（CdpCollector 构造未传 headless 时 close() 只在 spawned 且 kill/headless 时才再杀）；顺序问题是契约违背与健壮性缺陷，非死锁（close() 有 join 超时）。
- 修复方案：记录 ok = bool(m and m.get("loggedIn"))，末尾 print("VERIFY:" + ("PASS" if ok else "FAIL")) + sys.exit(0 if ok else 2)；把 [3] 的 recent_conv 结果纳入 ok；finally 改为先 drv.close() 再 close_chrome(...)。
- 回归验证：未登录 profile 跑 verify_real，断言退出码非 0 且输出含 loggedIn=False；登录态正常时断言退出码 0。复核以桩模块实跑真实脚本源码验证：三种场景（None 结果/无 chatInput/正常）全部退出码 0，缺陷坐实。
- 复核状态：已复核（verified）
- 复核结论：问题真实、主根因准确（severity=medium 定级合理）。
- 实施备注：已实施（[python 第1轮 py-tests-support-F11]：verify_real 重写——ok 纳入 loggedIn+recent_conv、VERIFY:PASS/FAIL + sys.exit(0/2)、finally 先 drv.close() 再 close_chrome）。

#### PTS-F12 · E2E 配置不完整时 TypeError 穿透（只早退「文件缺失」一种情况）
- 原始编号：py-tests-support-py-tests-support-F12
- 位置：doubao_gui/test_publish_e2e.py:60
- 类别：bug
- 严重度：medium
- 现象：:54-58 的「缺配置」早退只覆盖「DOUBAO_WP_URL 未设 且 doubao_workspace/publish.json 不存在」一种情况。若 publish.json 存在但缺项（如缺 minioSecretKey）或只设了部分 DOUBAO_* 环境变量，load_publish_config 返回 None，:61 的 check 记一条 FAIL 后继续往下跑：cmd_publish 返回 fail0 → 到 :108 wp_api_request(cfg, ...) 时抛 TypeError: 'NoneType' object is not subscriptable，异常最终逃出 main() → traceback + 退出码 1，而不是可操作的「缺哪一项配置」提示。该早退分支还会漏删 tmp 目录。
- 触发条件：最常见的配置错误形态：文件在、键不全；或只导了部分 DOUBAO_* 环境变量。
- 根因：只有「文件缺失」一种早退路径，没有对 cfg is None（配置不完整）做早退；check() 只记账不中断。
- 修复方案：cfg = load_publish_config(tmp) 之后立即 `if cfg is None: 打印缺项清单; rmtree; return 2`。
- 回归验证：造一个只含 wpUrl/wpUser 的 publish.json 跑一次，断言输出含「配置不完整」、退出码 2、无 Traceback。复核实跑真实脚本复现 traceback + exit 1。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确。两处小出入不影响结论：抛异常的首个下标是 cfg['wpUser']（publish_wp.py:612，f-string 从左到右求值），非发现写的 cfg['wpUrl']；本次实跑 created_posts 为空，finally 的 DELETE 循环未执行（该描述为条件性成立）。
- 实施备注：已实施（[python 第1轮 py-tests-support-F12]：补 cfg is None 早退（可读清单 + rmtree + return 2）与富文档段前闸门）。

#### PTS-F13 · 富文档段链式取值，前置失败即 IndexError traceback
- 原始编号：py-tests-support-py-tests-support-F13
- 位置：doubao_gui/test_publish_e2e.py:155
- 类别：quality
- 严重度：low
- 现象：:153 check("富文档发布成功", r4["ok"] and len(r4["published"]) == 1, ...) 失败后不返回，:155 立刻 `rich = r4["published"][0]` → IndexError（被 finally 接住后同样以 traceback 收场）。同类脆点：:82 post.get(...)（GET 抛异常时直接逃出 try）、:108-110 依赖 lst 结构。selftest.py:31-34 的 check 同样「只记账」，但 selftest 各步骤相互独立且实测全绿，风险远小于这里链式耦合的富文档段。
- 触发条件：富文档发布任一步失败（WP 权限、MinIO 桶策略、图片防盗链）即触发，而真实 E2E 的外部依赖多，属高发路径。
- 根因：验收脚本把「记录型断言」用在了「强依赖前一步产物」的链式流程上，没有不可恢复失败早退。
- 修复方案：在富文档段前加 `if fails: print("E2E FAIL — 前置断言未通过，跳过富文档段"); return 2`（保留 finally 清理）；或把 :155 改成 `(r4["published"] or [{}])[0]` 空值短路。
- 回归验证：把 MinIO 桶策略临时改成拒绝匿名读跑一次：应输出「前置断言未通过」并退出码 2、无 IndexError traceback。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 py-tests-support-F13]：富文档段前 if fails: return 2 闸门）。

#### PTS-F14 · E2E 不清理富文档上传的两张图片对象
- 原始编号：py-tests-support-py-tests-support-F14
- 位置：doubao_gui/test_publish_e2e.py:182
- 类别：quality
- 严重度：low
- 现象：docstring（:11）写「清理: 删除本轮创建的文章与 MinIO 测试对象」，但 minio_test_keys 只收录了 :182 显式造的 run_tag 一个 key；:152 富文档发布时由 publish_wp.py:359-361 上传的两张图（key 形如 <minioPrefix>/<sha16>.<ext>）从未进入清理列表，finally（:197-218）也不会碰它们。
- 触发条件：每跑一轮真实 E2E 就在桶里永久留下 2 个对象（key 含内容哈希不会无限增长，但永不回收；若 prefix/桶策略调整，这些对象即成孤儿）。
- 根因：cmd_publish 的 result["published"] 只回传 len(images)（publish_wp.py:805-806），不回传 key 列表，E2E 侧拿不到该删哪些 key。
- 修复方案：让 publish_wp 在 published 项里带上 imageKeys（manifest 的 rec["publish"]["images"] 已有 key，只是没冒泡），E2E 收进 minio_test_keys；或退一步：富文档用独立 prefix，finally 里按前缀列桶批量删。
- 回归验证：跑一轮 E2E，前后对 cfg['minioPrefix']/ 列桶比对象数，断言差值为 0（文章也已删净）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第2轮 ④]：E2E published 带 imageKeys 供 finally 清理）。

#### PTS-F15 · E2E 远程图写死公网第三方资源（百度 logo）
- 原始编号：py-tests-support-py-tests-support-F15
- 位置：doubao_gui/test_publish_e2e.py:143
- 类别：flaky
- 严重度：low
- 现象：富文档里写死 `![远程图片](https://www.baidu.com/img/flexible/logo/pc/result.png)`。远程图由 publish_wp.py:307-308 以 60s 超时抓取；百度改版/海外网络不可达时这轮发布被拖慢（最坏 +60s），且 resolve_image_bytes 失败只会保留原 URL，:170 的「提取到 MinIO 直链 ≥1 张」仍能被本地图满足——即覆盖静默降级而断言不报警。
- 触发条件：非中国大陆网络、百度更换 logo 路径、或该 URL 被防盗链挡掉（UA 为 doubao-session-tool-publish/1.0）。
- 根因：用公网第三方资源当测试夹具，没有自包含的远程图来源。
- 修复方案：改成 E2E 自起 http.server serve 那张 1x1 PNG，URL 用 http://127.0.0.1:<port>/remote.png；同时把 allowPrivateImages 置 true（顺带覆盖显式放开分支）。
- 回归验证：在无外网的环境跑 E2E，断言 :170 的 urls 数 == 2（两张图都转存成功）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑮]：E2E 远程图改本地 http.server + allowPrivateImages）。

#### PTS-F16 · 包/平铺双语义混用，`-m` 方式运行必坏
- 原始编号：py-tests-support-py-tests-support-F16
- 位置：doubao_gui/__init__.py:1
- 类别：compat
- 严重度：low
- 现象：__init__.py 仅两行 docstring、无任何 re-export；包内模块一律 sys.path.insert + 平铺 `from core import ...`。于是 `import doubao_gui` 的含义取决于调用方式：`py -X utf8 doubao_gui\smoke_gui.py`（sys.path[0]=包目录）解析到 doubao_gui.py，冒烟通过；`py -X utf8 -m doubao_gui.smoke_gui` 解析到包 __init__.py，实测在 smoke_gui.py:16 直接 AttributeError。`-c "import doubao_gui"` 同样解析到空包。dl_smoke 因只依赖 sys.path 注入，-m 方式可正常运行。
- 触发条件：用 python -m、被其它代码 import doubao_gui.xxx、或按「这是个包」的直觉组织测试/CI 时必坏；只有「脚本方式」这一种用法能 work。
- 根因：目录既是「包」（有 __init__.py）又是「平铺脚本目录」（靠 sys.path 注入互相导入），两种语义混用；spec 的 pathex/hiddenimports 同样按平铺布局假设。
- 修复方案：二选一并写进约定：① 保持平铺——__init__.py 显式说明运行方式（或删除）；② 做真包——re-export 公共符号、相对导入、spec 同步。
- 回归验证：修好后 `-m doubao_gui.smoke_gui` 与脚本方式都应 GUI SMOKE PASS；`-c "import doubao_gui; print(doubao_gui.__file__)"` 的解析结果与约定一致。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[python 第1轮 批 ⑯]：__init__.py 平铺约定显式化；[补完·python] smoke_gui.py -m 与平铺两方式行为一致化（importlib 路径加载兜底），两种方式各 22 OK / GUI SMOKE PASS）。

## 十二、infra-scripts-docker-config —— 部署与脚本（14 条：中 6 · 低 8）

#### INF-F1 · compose 把 INSECURE_NO_AUTH/TRUST_PROXY 硬编码为字面量，DOUBAO_* 全部进不了容器
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F1
- 位置：docker-compose.yml:37,44
- 类别：bug
- 严重度：medium
- 现象：.env 里设置 INSECURE_NO_AUTH=1 / TRUST_PROXY=1 / DOUBAO_WP_* / DOUBAO_MINIO_* 全部不生效：compose 把前两者硬编码为字面量 "0"，environment 段也没有 DOUBAO_* 条目。entrypoint.sh:163-170 的两个透传分支因此永远走不到——.env.sample:20-23 与 compose 文档化的「反代终止 TLS 时 TRUST_PROXY=1」部署模式无法通过 .env 开启；发布配置 env 覆盖同样进不了容器，只能靠卷内 publish.json。这正是 entrypoint.sh:120-122 注释自己警告的「.env 里写了但 compose 没引用的变量根本进不了容器」陷阱。
- 触发条件：按 .env.sample 注释在 .env 写这些变量，然后 docker compose up。
- 根因：compose environment 对这些变量用字面量 "0" 而非 "${VAR:-0}" 替换，且整个 environment 段未引用发布相关变量。
- 修复方案：改为 "${VAR:-0}" 插值，并补 DOUBAO_WP_URL/USER/APP_PASSWORD/STATUS 与 DOUBAO_MINIO_ENDPOINT/BUCKET/AK/SK/PREFIX/PUBLIC_BASE 的 "${VAR:-}" 透传条目（复核补充：还应含 EDITOR_TYPE/CATEGORIES/TAGS 三个工具实际支持的变量）。
- 回归验证：docker compose config 核对 env 值随 .env 变化；启动后 entrypoint:123 的「生效配置」行显示 TRUST_PROXY=1；容器内 env | grep DOUBAO_WP 非空。复核说明：本机未安装 docker，回归未执行；以最小复现脚本按 compose 插值语义模拟，结论有引擎无关的直读证据（字面量 "0" 不存在替换来源、environment 段本就不含 DOUBAO_* 键）。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确；severity medium 合理——静默破坏两个已文档化部署模式（反代终止 TLS 与容器 env 发布配置），有改 compose/用 publish.json 的绕行手段，非安全漏洞。
- 实施备注：已实施（[infra 第1轮 F1]：插值化 + 15 个 DOUBAO_* 透传（静态断言 23 键全部 ${VAR:-} 形式、.env.sample 对齐）；[补完·infra ④] 补齐图片管线 3 键（DOUBAO_IMAGE_TARGET/DOUBAO_MINIO_PRIVATE_BUCKET/DOUBAO_MINIO_PRESIGN_EXPIRES_SEC）共 18 键透传）。

#### INF-F2 · VNC_PASSWORD 已设但 storepasswd 失败时无兜底，放开 NOVNC_BIND 即无口令可交互暴露
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F2
- 位置：docker/entrypoint.sh:78-80
- 类别：edge
- 严重度：medium
- 现象：VNC_PASSWORD 已设置但 x11vnc -storepasswd 失败时只打印警告（:79），VNC_AUTH 保持 :70 的 "-nopw"；:82 的自动生成/只读兜底块因 VNC_PASSWORD 非空被整体跳过 → NOVNC_BIND 放开（0.0.0.0）时 6080 暴露的是「无口令、可交互」桌面。违反 :68 自述的「绝不以无口令可交互暴露桌面」，也与 .env.sample:29-30「仅当口令生成/落盘失败才退回 -viewonly」不符（该兜底只在 82-107 自动生成路径生效，显式口令路径没有）。
- 触发条件：.env 设 VNC_PASSWORD=<口令> 且 NOVNC_BIND=0.0.0.0，同时 storepasswd 失败（/tmp 不可写、磁盘满等）。
- 根因：73-81 分支的失败路径没有回退赋值，与 82-107 的兜底逻辑互斥（VNC_PASSWORD 非空即跳过兜底块）。
- 修复方案：在 :79 的 else 分支里显式回退：VNC_VIEWONLY="-viewonly" 并打印安全闸日志（或清空 VNC_PASSWORD 让 :82 块接管自动生成）。
- 回归验证：以只读 /tmp 或打桩 x11vnc 使 storepasswd 失败、NOVNC_BIND=0.0.0.0 启动 → 日志出现强制 -viewonly，websockify 会话只读。
- 复核状态：已复核（verified）
- 复核结论：问题真实、现象/根因/触发条件均准确（分支逻辑转写复现：场景 A 无口令可交互暴露=True；场景 C 空口令+生成失败→'-nopw -viewonly' 兜底生效；场景 D 口令已设+失败+回环→属 .env.sample 载明的可接受设计）。加重细节：场景 A 中 NOVNC_NOTE 保持为空，启动日志无任何异常提示，仅剩 :79 一条通用警告。未执行项：未在真实容器内启动验证（本机无 docker/POSIX shell），复现为分支逻辑转写而非原脚本实跑；触发需 storepasswd 失败，常规容器 /tmp 可写，确为 edge 级。
- 实施备注：已实施（[infra 第1轮 F2]：显式口令 storepasswd 失败分支强制 VNC_VIEWONLY="-viewonly" + 安全闸日志（保持 VNC_PASSWORD 非空防自动生成分支绕闸）；[补完·infra ④] 转写复跑三态全过）。

#### INF-F3 · .zcodeignore「同步自 .gitignore」段漂移，凭据对工具链可见
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F3
- 位置：.zcodeignore:8
- 类别：missing
- 严重度：medium
- 现象：头部注释（:14）声称「以上同步自 .gitignore」，实际只同步了 4 条且 chrome-profile 被窄化：.gitignore:5 的 **/chrome-profile/（任意层级、含多账号目录）在 .zcodeignore:8 变成只匹配 doubao_workspace/chrome-profile/。.gitignore 里的 data/、.console_auth.json、.env、.vnc_password、runtime/、doubao_gui/dist/ 与 build/、*.bak* 全部缺失 → docker compose 生成的 ./data 卷内登录 Cookie、控制台口令哈希、VNC 口令对 ZCode 工具链完全可见。
- 触发条件：在项目内跑过 docker compose（生成 data/doubao_workspace/chrome-profile、.console_auth.json、.vnc_password）后，ZCode 侧检索/索引/读取把这些凭据当普通文件。
- 根因：.zcodeignore 的「同步自 .gitignore」段是手工快照，.gitignore 后续新增的凭据规则没有回流。
- 修复方案：按 .gitignore 重新同步该段。
- 回归验证：diff 两文件同步段规则集为空；在 data/ 放一个 .console_auth.json 确认搜索不到。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮 F3+F4+F5]：.zcodeignore 同步段按 .gitignore 重写（60 条规则集模拟 diff 为空、17 个点名残留全命中、正式文件零误伤）；[安全·infra S1] 同步段与 .gitignore 非取反规则集 parity 66 条 diff 为空（含并行实施员新增的 reports/）；[补完·infra ⑤] 补 !/requirements.txt 豁免并同步口径注释）。

#### INF-F4 · release/（212MB 含官方 Chrome 包）无 .gitignore 规则
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F4
- 位置：.gitignore:24
- 类别：missing
- 严重度：medium
- 现象：release/ 目录（实测 8 个文件共 222,379,602 字节，其中 chrome-win64-154.0.8037.92.zip 单独 205,614,867 字节）没有任何 .gitignore 规则覆盖——findstr 只能命中 :37 注释中的「RELEASE」字样。对照：.dockerignore:16 有 release/ 规则，make_release.mjs:6 也明确「不收 release/（发布产物自身，含 218MB chrome 包）」。一次 git add -A 就会把 212MB 发布产物连同官方 Chrome-for-Testing 二进制提交进库。
- 触发条件：git add -A / git add . 或任何全量暂存。
- 根因：.gitignore 漏写 release/；构建产物段只覆盖 runtime/、doubao_gui/dist/、build/、__pycache__。
- 修复方案：在 .gitignore 构建产物段补 release/ 规则（与 .dockerignore:16 对齐）。
- 回归验证：git status --porcelain release/ 为空；git add -A --dry-run 不出现 release/ 条目。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮 F3+F4+F5]：.gitignore 补 release/）。

#### INF-F5 · 调研残留排除规则未随新增文件更新（约 154MB 暴露、build 上下文多传 65MB+）
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F5
- 位置：.gitignore:46
- 类别：missing
- 严重度：medium
- 现象：.gitignore 41-71 行的调研残留清单停留在上一轮（/cfx_*、/nk_* 等），且多为根目录锚定。新增残留没有任何规则匹配：steel.tgz（65,213,032 B）、steel-src/（81,740,700 B，第三方 steel 项目完整源码）、根目录 steel_*.ts / steel_dockerfile / steel_streamer.ejs、ab_tree.json;、8}、-p/、.dig/、.research/（21 个探测脚本）、.tmp_research/、.tmp_elog/、.tmp_summary/、tmp-repo-research/、_scratch_archive/（5,933,059 B，README:212 自述「非交付物」），合计约 154MB。.dockerignore 同样漏掉多项 → 每次 docker build 都要多传 65MB+ 构建上下文。
- 触发条件：git add -A；或任意 docker build。
- 根因：残留排除规则未随新增调研文件更新；旧规则是根目录锚定形态，文件被移进 _scratch_archive/ 后反而全部失配。
- 修复方案：.gitignore 增加 _scratch_archive/、steel*、.research/、.tmp_*/、.dig/、tmp-repo-research/ 等（或把残留整体移出仓库）；.dockerignore 同步补齐。
- 回归验证：git status --porcelain 不再出现这些路径；docker build 的「Sending build context」大小下降约 150MB。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮 F3+F4+F5]：.gitignore 补 steel*、154MB 调研残留与 publish.json.enc，.dockerignore 同步；[补完·infra ⑤] du 实测被排除的 release/ 212.6MB + steel-src/ 78MB + steel.tgz 65.2MB 等 ≈359.5MB 不进构建上下文（无 docker build 实测，du 替代口径））。

#### INF-F6 · 容器以 root + --no-sandbox 运行持登录态 Chromium（NOTE 自述分期实施但未修）
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F6
- 位置：Dockerfile:59（NOTE 自述）；:37（chrome-wrapper 强制 --no-sandbox）
- 类别：security
- 严重度：medium
- 现象：镜像以 root 运行 Chromium（无 USER 指令，基础镜像默认 root），chrome-wrapper 强制 --no-sandbox，而浏览器里是已登录的豆包账号会话——不可信页面拿到渲染进程代码执行即等同 root+无沙箱，可读 /data 卷内全部凭据（chrome-profile Cookie、.console_auth.json、导出结果）。:59-61 的 NOTE 已将此列为「已知风险、分期实施」，但至今未修。
- 触发条件：容器内打开不可信分享页/外链页面（CDP 自动化只 attach doubao.com 页，但该持久化 profile 的 Chromium 是用户经 noVNC 操作的完整浏览器，打开任意不可信页面属真实攻击面）。
- 根因：迁移 USER node 需要 chown /data 卷、按非 root 调整 chromium 沙箱参数并在容器内实测 login/scan/delete 全流程（无容器验证环境），被显式延期。
- 修复方案：按 NOTE 分期实施：改 USER node + 启动时 chown /data，或至少以非 root 用户跑 Chromium；短期可加纵深防御（seccomp/apparmor profile、只读根文件系统、最小 capabilities）。
- 回归验证：docker run --rm <image> id 输出非 root；容器内 ps -o user 显示 chromium 属主非 root。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因描述准确（六项代码事实逐一核实：无 USER 指令、--no-sandbox、持久化 profile、/data 三类敏感对象可读、NOTE 承认延期、根因自述一致）。未执行的检查：docker run 未运行（本机无 docker），但「以 root 运行」已由 Dockerfile 无 USER 指令静态确证。
- 实施备注：已实施（[infra 第1轮 F6+③]：Dockerfile/entrypoint.sh 改为「root 阶段仅 chown -R node:node /data + 清 X 锁 + exec setpriv 降权到 node(UID 1000)」，chrome-wrapper 增 CHROME_SANDBOX=1 真实沙箱路径（setuid 助手 chmod 4755，默认仍 --no-sandbox 并注明 Docker seccomp 禁 userns 的原因）；容器内实测（id/ps/login→scan→delete/compose config）持续标注待有 docker 环境补测，结构 lint 与静态断言已做）。

#### INF-F7 · fe_idcheck 文档「实测」数字整体过期 2
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F7
- 位置：README.md:262
- 类别：quality
- 严重度：low
- 现象：README:261-262「门禁全绿（本次实测）」写 fe_idcheck **134** 键，CHANGELOG:128 写「IDS **134** 键」，README:193 同样写 134。本次实测 `node scripts/fe_idcheck.mjs` 输出「html ids: 141 el refs: 130」与「IDS listed: 136」——门禁本身全绿（ALL_EL_REFS_RESOLVE / ALL_IDS_RESOLVE），但文档「实测」数字整体过期 2。
- 触发条件：前端 CONSOLE_HTML 新增元素后未回填文档数字。
- 根因：文档里的「实测」数字是手工快照，无自动校验机制。
- 修复方案：三处（README:193、README:262、CHANGELOG:128）更新为实测值，或改为不带具体数字的表述。
- 回归验证：跑 node scripts/fe_idcheck.mjs 后把输出数字与三处文档逐项对比。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：README/CHANGELOG 数字订正为实测口径；此后 IDS 随 CONSOLE_HTML 模板化改为构建器自动生成（141 键，两处手写不一致的结构性成因消除），门禁行改为「以脚本输出为准」）。

#### INF-F8 · README 目录树 scripts 计数与清单缺漏
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F8
- 位置：README.md:187
- 类别：quality
- 严重度：low
- 现象：目录树写「scripts/ # 构建 / 冒烟 / 前端校验（10 个）」，实际 scripts/ 有 13 个文件；树里缺 smoke_publish_serve.mjs、test_publish_e2e.mjs、test_traversal_guard.mjs 三个发布门禁脚本（CHANGELOG:35-36 把它们列为验收门禁）。
- 触发条件：读者按 README 目录树了解脚本构成时漏掉发布测试。
- 根因：文档未随 scripts/ 增补更新。
- 修复方案：树补三条脚本并计数改 13。
- 回归验证：ls scripts 计数与 README:187 声明一致。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：README 目录树 scripts 订正为实测个数（后续随模块化拆分再加 src/ 与 build_concat 行））。

#### INF-F9 · make_release 收录范围与头注不符（三个发布门禁脚本不进 zip）
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F9
- 位置：scripts/make_release.mjs:36-42
- 类别：missing
- 严重度：low
- 现象：头部注释（:2-3）宣称收录「scripts 冒烟套件」，INCLUDE_FILES 只收 7 个脚本。实测跑 make_release 得 57 条目，scripts/ 下仅 smoke_serve、smoke_tenant、fe_idcheck、fe_tabcheck、make_browser_manifest、build_exe、make_release 七个；smoke_publish_serve/test_publish_e2e/test_traversal_guard 三个发布门禁不进 zip。zip 里带了 wordpress_publish.mjs 和 docs/PUBLISH.md，却不带它们的 Node 侧测试（Python 侧 test_publish_e2e.py 反而收了）。
- 触发条件：从 release zip 解压后想跑发布 E2E/路径穿越门禁 → 脚本不存在。
- 根因：INCLUDE_FILES 列表未随发布功能门禁增补，与注释宣称的范围不一致。
- 修复方案：把三个发布门禁脚本加入 INCLUDE_FILES，或修改注释承认只收离线可跑的冒烟子集。
- 回归验证：解包 zip 后 ls scripts 包含 smoke_publish_serve.mjs / test_publish_e2e.mjs / test_traversal_guard.mjs。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮 scripts 门禁批]：INCLUDE_FILES 收入 4 个发布门禁脚本 + docs_truth_check；[补完·infra F9 收口] 实跑 make_release 后零依赖解析 zip 中央目录断言全部门禁产物入包、无 selftest_result 泄漏）。

#### INF-F10 · selftest_result.txt 被打进正式发布件
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F10
- 位置：scripts/make_release.mjs:52
- 类别：quality
- 严重度：low
- 现象：DIR_EXCLUDE 只排 dist/build/__pycache__/runtime/工作区/IDE/release/*.bak，不排 selftest_result.txt——而 .gitignore:74 是排它的。实测生成的 zip（57 条目）里含 doubao_gui/selftest_result.txt（32,701 B），把一次 Python 自测的输出日志打包进正式发布件。
- 触发条件：跑过 Python selftest（生成该文件）后再执行 make_release。
- 根因：目录递归排除规则与 .gitignore 的自测产物规则不一致。
- 修复方案：DIR_EXCLUDE 正则增加 selftest_result\.txt（可同时加 .gh_test\.json）。
- 回归验证：生成的 zip 条目里 grep selftest_result 为空。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮]：DIR_EXCLUDE 增 selftest_result\.txt；[补完·infra F9 收口] 植入同名文件实测零泄漏后删除）。

#### INF-F11 · E2E 三条断言硬编码 MinIO 直链前缀（换配置即假阴性）
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F11
- 位置：scripts/test_publish_e2e.mjs:138
- 类别：flaky
- 严重度：low
- 现象：三条断言（:138、:144、:154）把期望的 MinIO 直链前缀硬编码为 "/developer/dev/202610/blog/"，而该前缀实际来自配置（wordpress_publish.mjs:40,83-84 的 cfg.minioPrefix）。只要换前缀（换 publish.json 或用 env 覆盖），发布本身成功这三条也 FAIL——假阴性；且与默认值 "dev/202610/blog" 捆绑，默认值一改测试就红。
- 触发条件：用非默认 minioPrefix 跑 E2E。
- 根因：断言用字面量而非从 cfg 推导期望值。
- 修复方案：用 cfg 拼期望前缀，如 `/${cfg.minioBucket}/${cfg.minioPrefix}/`，替换三处硬编码。
- 回归验证：以 DOUBAO_MINIO_PREFIX=dev/209901/blog 跑 E2E，三条断言随配置通过。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮 scripts 门禁批]：test_publish_e2e 三处前缀断言改由 cfg 拼接、清理改 minioObjectUrl+pathAlreadyEncoded；[补完·infra ②] 以 dev/209901/blog 实跑 16 OK/3 FAIL——三条 FAIL 根因是桶匿名读策略不含该前缀（PUT 成功但匿名 GET 403，引擎如实拒绝），同时证明断言随 cfg 变化不再硬编码假阴性；对照默认前缀 22/22 全绿）。

#### INF-F12 · 两个门禁脚本缺 publish.json 存在性守卫（全新克隆直接 ENOENT 崩栈）
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F12
- 位置：scripts/smoke_publish_serve.mjs:11
- 类别：edge
- 严重度：low
- 现象：smoke_publish_serve.mjs:11 与 test_traversal_guard.mjs:11 都无条件 fs.copyFileSync(ROOT/doubao_workspace/publish.json, ...)；publish.json 被 .gitignore:18 忽略、doubao_workspace/ 被 make_release.mjs:52 的 DIR_EXCLUDE 排除，全新克隆或解包 release zip 后直接 ENOENT 崩栈。而 test_publish_e2e.mjs:44-47 对同一情况有友好提示并 exit 2——三个脚本处理不一致。
- 触发条件：在没有 doubao_workspace/publish.json 的环境跑这两个脚本。
- 根因：缺少存在性检查与指引：复制了 E2E 的配置加载步骤却没复制它的兜底。
- 修复方案：复制前加 existsSync 检查，缺失时打印与 test_publish_e2e.mjs:45 一致的指引并 exit 2。
- 回归验证：临时移除 publish.json 后跑两个脚本 → 退出码 2 + 指引文案，无 ENOENT 栈。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮 scripts 门禁批]：smoke_publish_serve/test_traversal_guard 增 publish.json 存在守卫（缺失 exit 2 + 指引）；[补完·infra ②] 临时移除实测 exit 2 + 指引、无 ENOENT 栈）。

#### INF-F13 · fe_debug 仍用已退役的 ].join( 界标
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F13
- 位置：scripts/fe_debug.mjs:9
- 类别：quality
- 严重度：low
- 现象：仍用已退役的界标 src.indexOf("].join(", s) 截取 CONSOLE_HTML；fe_idcheck.mjs:5-7 明确记录该界标会因前端脚本内部出现 ].join( 而误判截断。当前主文件有界区间内恰好只有一个 ].join(（实测偏移 106776，行 1633），所以今天能跑通（EVAL_SOURCE_OK）；但前端一旦出现嵌套数组 join，fe_debug 会静默截短 eval 源、报出错误的语法错误位置。
- 触发条件：前端脚本里新增 ].join( 字样后用 fe_debug 定位语法错误。
- 根因：fe_idcheck 迁移到 //__CONSOLE_HTML_END__ 注释界标（fe_idcheck.mjs:10,15,23）时没有同步更新 fe_debug。
- 修复方案：fe_debug 改用同一界标：先找 //__CONSOLE_HTML_END__，再在区间内 lastIndexOf("].join(")。
- 回归验证：在 FE 脚本里插入 ].join( 后对比 fe_debug 与 fe_idcheck 抽取的区间长度一致。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮 scripts 门禁批]：fe_debug 改 //__CONSOLE_HTML_END__ 界标（实跑 EVAL_SOURCE_OK，毒化 ].join( 数据后区间不截短的对比检查通过）；[补完·infra ②] 抗污染实测：插入样本后两者抽取区间长度（111157）与命中位置一致）。

#### INF-F14 · HEALTHCHECK 硬编码回环地址，与可配置的 BIND_HOST 脱节
- 原始编号：infra-scripts-docker-config-infra-scripts-docker-config-F14
- 位置：Dockerfile:57
- 类别：edge
- 严重度：low
- 现象：HEALTHCHECK 固定探 127.0.0.1:8788，而 serve 监听地址由 BIND_HOST 决定（entrypoint.sh:147-148 传 --bind）。BIND_HOST 填具体网卡 IP（如 192.168.1.5，非 0.0.0.0）时进程只绑该地址，健康检查连 127.0.0.1 被拒 → 服务正常但容器长期 (unhealthy)，depends_on: condition: service_healthy 的下游永远起不来。Dockerfile:55 只提醒了「改端口要同步覆盖 healthcheck」，没想到绑定地址这一维。
- 触发条件：.env 设 BIND_HOST=<具体内网 IP>（文档只推荐 0.0.0.0，但 compose:26 与 entrypoint 不限制取值）。
- 根因：健康检查硬编码回环地址，与可配置的 --bind 不同源。
- 修复方案：在 entrypoint 校验/文档中把 BIND_HOST 限定为 127.0.0.1 或 0.0.0.0（具体 IP 时健康检查必然误报），或把 healthcheck 地址参数化并在 Dockerfile:55 的注释里同步说明。
- 回归验证：BIND_HOST=192.168.1.5 启动复现 unhealthy；限定取值后 docker ps 显示 healthy。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[infra 第1轮 F1/F11/F14]：HEALTHCHECK 探测地址运行期跟随 BIND_HOST（0.0.0.0/localhost→回环，具体 IP→该 IP）；docker compose config 实跑未执行（本机无 docker），以插值模拟断言 + environment 键静态断言替代）。

## 十三、docs-consistency —— 门面文档一致性（17 条：中 5 · 低 12）

#### DOC-F1 · 五处「权威版本号」行的行号与值双双过期
- 原始编号：docs-consistency-docs-consistency-F1
- 位置：README.md:4（同源：SECURITY.md:8、docs/README-v1.0.0.md:7、docs/RELEASE-v1.0.0.md:3、docs/DEPLOY-v1.0.0.md:3）
- 类别：quality
- 严重度：low
- 现象：README.md:1 标题写 v1.1.0，但 README.md:4 的「权威版本号」写 `doubao_session_tool.mjs:40` 与 `doubao_gui/core.py:21` 的 `TOOL_VERSION = "1.0.0"`。实测（排查时点）：`:55` 与 core.py:21 均为 "1.1.0"——行号与值双双停留在 v1.0.0，README 内部即自相矛盾；SECURITY.md:8 与三篇 docs 版本文档照抄同一句。
- 触发条件：任何人按 README:4 / SECURITY.md:8 的指引去代码里核对「权威版本号」，会跳到 doubao_session_tool.mjs:40（serve 段注释区）并读到 "1.0.0"。
- 根因：v1.1.0 发布时只更新了标题与「版本」小节，五处「版本事实源」行未同步；且该行同时固化了两项易腐化信息（绝对行号 + 版本值）。
- 修复方案：五处统一改为符号定位（`const TOOL_VERSION` 所在行）以免再次漂移。
- 回归验证：`grep -n 'TOOL_VERSION'` 与文档一致；`grep -rn 'mjs:40' *.md docs/*.md` 应为空。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：README 版本事实行改符号定位）。注：撰写本清单时实测 TOOL_VERSION 已随新周期演进为 0.1.0（mjs:55 / doubao_gui/setting.py:34），符号定位表述仍成立。

#### DOC-F2 · 主文件/前端规模数字全部停留在 v1.0.0 手抄快照
- 原始编号：docs-consistency-docs-consistency-F2
- 位置：README.md:10、:177、ARCHITECTURE.md:4/10/51/353/396、docs/README-v1.0.0.md:68、scripts/make_release.mjs:92
- 类别：quality
- 严重度：low
- 现象：文档写主文件「490.6 KB / 8762 行」、内嵌前端「62128 字符 / 数组 1619 行」。实测（排查时点）：9095 个 LF 行、520,687 字节；CONSOLE_HTML 数组 1631 元素、拼接后 98,592 字符、前端 JS 62,455 字符（check_fe 实跑输出一致）。ARCHITECTURE.md:396 的「已知架构债务 #1 单文件 8762 行」以现在时陈述现状；make_release.mjs:92 还写「36KB 内嵌前端」。
- 触发条件：读者据此估算文件规模、判断模块化拆分批次大小；或按「8762 行」交叉验证时对不上。
- 根因：v1.1.0 新增发布引擎与 selftest 第 12 步后，没有任何一处规模数字被刷新；这些数字全部是 v1.0.0 定稿时手抄的快照。
- 修复方案：用零依赖脚本从文件实测生成这四个数字并引用，或至少标注「实测于 <版本/commit>」。
- 回归验证：统计行数/字节数 + check_fe 实跑，与各文档逐项比对。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：README/ARCHITECTURE 规模数字订正并标注口径；[补完·infra ①] 主文件改为 src/ 30 文件构建产物（build_concat 幂等构建、构建后自动回写 README/ARCHITECTURE 的 @scale 事实行）；撰写本文档时实测 11,703 行 / 691,949 字节）。

#### DOC-F3 · 路由计数「37 条」过期（实为 40 条）
- 原始编号：docs-consistency-docs-consistency-F3
- 位置：README.md:14、ARCHITECTURE.md:50
- 类别：quality
- 严重度：low
- 现象：文档称「HTTP 端到端 37 条路由（serveRouteInner 29 + authHandleRouteInner 8）」。实测（排查时点）serveRouteInner（:8035-8548）有 32 条路径（含 /download/ 与 /api/admin/ 前缀路由），authHandleRouteInner（:6762-6983）有 8 条，合计 40 条，其中含 v1.1.0 新增的 /api/publish。
- 触发条件：读者按 37 条做路由清单核对，或按 docs/SECURITY-v1.0.0.md §1.2 的枚举面做覆盖面比对时会漏 3 条。
- 根因：v1.0.0 之后 serveRouteInner 增加了 3 条路径（含 /api/publish），README:14 与 ARCHITECTURE:50 的 37/29 未更新。
- 修复方案：改为 40 条；更稳的做法是让数字由从 `p === "…"` / `p.startsWith("…")` 提取去重的脚本生成，文档只写结论。
- 回归验证：脚本提取两个函数体内的路径比较表达式去重计数，断言等于文档值。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：README/ARCHITECTURE 标注 40 条口径（判定分支去重口径，与「唯一路径串」39 不得混用——docs_truth_check 输出明示）；docs_truth_check 支持 routes_total=40 断言）。

#### DOC-F4 · 「门禁全绿（本次实测）」一整组数字过期
- 原始编号：docs-consistency-docs-consistency-F4
- 位置：README.md:29/193/201-203/261-262、SECURITY.md:34-42、CHANGELOG.md:125-133、docs/README-v1.0.0.md:120、docs/RELEASE-v1.0.0.md:83-89、docs/USAGE-v1.0.0.md:13,179、docs/DEPLOY-v1.0.0.md:232-233、docs/BUGFIX-v1.0.0.md:359,382、ARCHITECTURE.md:284
- 类别：quality
- 严重度：low
- 现象：README:261 以「门禁全绿（本次实测）」给出的一整组数字全部过期：① Node selftest 写 184 项——实测 check( 调用点 193 处，实跑 211 个 [OK]、0 个 [FAIL]、exit 0；② Python selftest 写 14 步骤 70 项——实测 15 个步骤（步骤 15 为发布引擎）、83 处 check( 调用点，实跑 95 个 [OK]；③ check_fe 写 62128 字符/数组 1619 行——实跑 62455/1631；④ fe_idcheck 写 134 键——实跑 IDS 136（html ids 141 / el refs 130）；⑤ smoke_gui 写 8 项——实跑 9 个 [OK]（10 处 check 站点）；⑥ dl_smoke 写 6 场景——实跑 7 个 [OK]（2 条是无场景名的前置断言）。仍准确的只有 fe_tabcheck 20 项、smoke_tenant 35 项、CLI 17 子命令。
- 触发条件：读者按 README:261 的数字建立回归基线；任何「改动前后断言数应一致」的对比都会误报；BUGFIX-v1.0.0.md:382 还据此宣称「本文档只报 184 项断言」。
- 根因：v1.1.0 给两个 selftest 各加了一步并扩充断言、前端 IDS 涨到 136、smoke_gui 加了发布控件断言，但所有门禁数字表停留在 v1.0.0 快照，且数字是手抄而非由门禁自身输出。
- 修复方案：以实跑输出为准更新全部 14 处；并把「门禁数字表」改为引用命令输出，文档不再硬编码。
- 回归验证：依次实跑九个门禁脚本，把输出计数与文档逐项对齐。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：全部门禁数字订正为实测口径，README 门禁行改为由报告生成（scripts/feature_manifest.mjs + feature_runner.mjs 三态套件与覆盖率报告）；docs_truth_check 支持运行时实测。实施记录末轮口径：Node selftest 357 OK / Python selftest 267 OK，见文末撰写时实测）。

#### DOC-F5 · 主文件头注释「四层」「恒放行」表述过期（实为五层、L3 已生效）
- 原始编号：docs-consistency-docs-consistency-F5
- 位置：doubao_session_tool.mjs:4508、:4515、:6729、:4046
- 类别：quality
- 严重度：medium
- 现象：serve 段文件级总览注释 :4508 写「访问控制（四层…）」并只列 L0 绑定 / L1 同源 / L2 鉴权 / L3 租户 ACL，漏掉 v0.2.2 引入的 L4 /api/admin/* 白名单管理员闸（实现就在同文件 :6738-6747，挂在 :8314 分支）。同时 :4515、:6729（正挨着 serveAclAllow 实现）、:4046（selftest 11.9 注释）三处都写 L3「本轮恒放行，SaaS 阶段按 owner 收窄」；而 serveAclAllow（:6731-6736）在 accountIds 为数组时按账号收窄、resolveAccountId（:7947-7952）真的抛 403，selftest 断言「收窄为账号列表后越权即拒绝」、smoke_tenant 实测跨账号 403。README.md:15、ARCHITECTURE.md:162-170、SECURITY.md:18,233 都写 L0–L4 五层。
- 触发条件：维护者读主文件注释判断访问控制层数与租户隔离是否生效：按「四层」补文档/补测试会漏 L4；按「恒放行」理解会以为多租户隔离尚未实现而重复施工。
- 根因：v0.2.2 加 L4、v0.2.0 让 L3 真实生效时，只更新了 README/ARCHITECTURE/SECURITY 与局部注释，文件级总览注释和三处 L3 注释没跟着改。
- 修复方案：:4508 改为「访问控制（五层 L0–L4）」并补 L4 条目；三处「本轮恒放行」改为「admin/owner 为通配，普通用户按 identity.accountIds 收窄（v0.2.0 起真实生效）」。
- 回归验证：现有门禁已覆盖（selftest 后台权限组 + ACL 收窄 + smoke_tenant 403）；再补一条静态断言：主文件注释中 L0..L4 编号连续、且与 SERVE_ADMIN_ROLES 的存在性一致。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[node 第1轮 serve 小修批 ⑨]：文件头注释改五层 L0–L4 补 L4 并更正 serveAclAllow/11.9 注释；[补完·node ②] grep L0..L4 编号连续验证通过；[补完·infra ⑥] SECURITY §1.1 同步五层）。

#### DOC-F6 · ARCHITECTURE 指向的 SECURITY §1.1 与实际层数不符
- 原始编号：docs-consistency-docs-consistency-F6
- 位置：ARCHITECTURE.md:406
- 类别：quality
- 严重度：low
- 现象：ARCHITECTURE.md:405-406 写「安全面的风险清单与渗透实测不在本文重复，权威版见 docs/SECURITY-v1.0.0.md（访问控制 L0–L4 逐层说明在其 §1.1…）」。但 SECURITY §1.1（:11-18）开头是「访问控制**三层**：L1 同源守卫 → L2 鉴权 → L3 租户 ACL」，既没有 L0 绑定闸门也没有 L4 后台管理组。
- 触发条件：读者想按 ARCHITECTURE 的指引去权威安全报告查 L0/L4 的逐层说明，在 §1.1 找不到。
- 根因：v0.2.2 新增 L4 后 ARCHITECTURE 补了指针，但 docs/SECURITY-v1.0.0.md §1.1 停留在更早的「三层」描述，两边未对齐。
- 修复方案：SECURITY §1.1 补 L0 与 L4 两层；或把 ARCHITECTURE:406 改成「L1–L3 在 §1.1，L0/L4 见本文件 §4.6」。
- 回归验证：grep 两文档对层数与层名的表述一致。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：SECURITY §1.1 三层→五层 L0-L4 符号定位）。

#### DOC-F7 · 「按实际文件」的目录计数与清单缺漏（10/10 实为 13/13）
- 原始编号：docs-consistency-docs-consistency-F7
- 位置：README.md:187-196、:197-208、ARCHITECTURE.md:276-293
- 类别：quality
- 严重度：low
- 现象：README.md:187 写「scripts/ …（10 个）」，实际 scripts/ 有 13 个文件；README:188-196 的清单漏了 smoke_publish_serve.mjs、test_publish_e2e.mjs、test_traversal_guard.mjs。README:197 写「doubao_gui/（10 个 .py + spec）」，实际有 13 个 .py；README:198-208 与 ARCHITECTURE.md:276-293 的结构清单都漏了 publish_wp.py（Python 发布引擎）和 test_publish_e2e.py。
- 触发条件：读者按「按实际文件」的目录清单找发布相关脚本/模块会找不到；按「10 个」核对交付物完整性会漏文件。
- 根因：v1.1.0 新增 3 个 scripts 与 2 个 doubao_gui 模块后，两处声明「按实际文件」的清单未更新。
- 修复方案：计数改为 13/13，并把 5 个漏项补进两份清单。
- 回归验证：目录计数与文档比对；清单中每个文件名都能在磁盘上找到（反向 grep）。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：README 目录树 scripts 18 个与 gui 15 个 .py 订正（该轮时点口径）、清单补漏；此后又加 pure_crypto.py、src/ 与 build_concat 等）。

#### DOC-F8 · ARCHITECTURE.md 整体停留在 v1.0.0（发布链路整块缺失）
- 原始编号：docs-consistency-docs-consistency-F8
- 位置：ARCHITECTURE.md:1、:20-21、:50、:276-293、:327
- 类别：missing
- 严重度：medium
- 现象：ARCHITECTURE.md 标题仍是 v1.0.0，:327 写「模块化拆分一路顺延至今（v1.0.0 仍未做）」；全文没有 v1.1.0 新增的 wordpress_publish.mjs 引擎、publish CLI 子命令、POST /api/publish 路由、Python 端 publish_wp.py、GUI「05 · 发布」页；§2 只列 14 个命令，漏 account/serve/publish；§5 Python 端结构漏 2 个模块。而根 README.md:214 把它当现行架构文档索引、README:15 让读者「详见 ARCHITECTURE.md」。
- 触发条件：新维护者以 ARCHITECTURE 为架构事实源，会完全看不到发布链路这一整块功能（v1.1.0 的主体新增）。
- 根因：v1.1.0 只刷了 README/CHANGELOG/docs/SECURITY-v1.1.0.md，ARCHITECTURE.md 未排期更新，版本抬头、章节内容、命令清单、Python 结构四处一起停留在 v1.0.0。
- 修复方案：ARCHITECTURE 增补 v1.1.0：§1 形态图加 wordpress_publish.mjs；§2 加「发布层」并把命令清单补齐；§4 加发布链路设计一节；§5 Python 结构补两模块；§10 债务表刷新行数；抬头改。
- 回归验证：grep -c publish ARCHITECTURE.md 应 > 0；§2 命令清单与 main() switch 的 case 逐一比对。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：ARCHITECTURE v1.1.0 抬头 / §2 加发布层 / 新增 §4.9 发布链路设计 / §5 补 setting.py+publish_wp.py+test_publish_e2e.py / 债务表刷新（容器 root 已修）；[补完·infra ①] §7 重写为模块化拆分第一期落地 + 实际 30 文件结构图 + 闸门序列加 build_concat）。

#### DOC-F9 · USAGE §6 命令一览表没有 publish（v1.1.0 主体新增在权威表里「不存在」）
- 原始编号：docs-consistency-docs-consistency-F9
- 位置：docs/USAGE-v1.0.0.md:159-179
- 类别：missing
- 严重度：medium
- 现象：§6「CLI 命令一览表（以 usage 文本与实际解析为准）」列了 17 行（help/init/collect/crawl/export/verify/report/delete/run/batch/login/probe/scan/serve/account/reset/selftest），没有 publish 及其 --all/--id/--file/--dry-run/--force 参数。而 main() 的 switch 有 18 个 case（含 help）、usage 文本有完整 publish 段。README.md:169 让读者「完整字段说明见 USAGE 第 7 节」、README:229 把它列为「CLI/数据文件参考」。
- 触发条件：用户以 USAGE 为权威查 CLI 用法，会发现发布功能「不存在」；按表里的命令集写自动化脚本会漏 publish。
- 根因：publish 是 v1.1.0 新增，USAGE-v1.0.0.md 未随之更新（文档标题/抬头也仍标 v1.0.0）。
- 修复方案：补 publish 行（参数与 usage 文本逐字对齐），并把标题/抬头改为覆盖 v1.1.0 或在表内标注「v1.1.0 新增」。
- 回归验证：脚本从 main() 的 case 提取命令集，与 USAGE 表第一列逐一比对，缺失即失败。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：USAGE §6 补 publish 行）。

#### DOC-F10 · DEPLOY §3.4 升级文件清单漏 wordpress_publish.mjs，跨版本升级构建必失败
- 原始编号：docs-consistency-docs-consistency-F10
- 位置：docs/DEPLOY-v1.0.0.md:181-187
- 类别：bug
- 严重度：medium
- 现象：§3.4「替换源文件」的 for 列表只有 10 项（doubao_session_tool.mjs check_fe.mjs README.md CHANGELOG.md ARCHITECTURE.md SECURITY.md requirements.txt Dockerfile docker-compose.yml .env.sample），没有 v1.1.0 新增的引擎文件 wordpress_publish.mjs；而 Dockerfile:44 有 `COPY wordpress_publish.mjs /app/…`。按该流程从 v1.0.0 升级到 v1.1.0 并执行第 ④ 步 `docker compose up -d --build`，会因 COPY 找不到文件而构建失败；若服务器上残留旧版该文件，则发布用的是旧引擎，与文档宣称的版本不一致。
- 触发条件：运维按 DEPLOY §3.4 从 v1.0.0 升级到 v1.1.0。
- 根因：v1.1.0 把发布引擎拆成独立文件并写进 Dockerfile 与 make_release 的 INCLUDE_FILES，但 DEPLOY 的手工拷贝清单是 v1.0.0 时代写死的，没有同步。
- 修复方案：for 列表加 wordpress_publish.mjs；更稳的做法是改成「整包解压后只排除 .env 与 data/ 再构建」，或让 make_release 导出一份 MANIFEST、DEPLOY 引用它而不是手写清单。
- 回归验证：静态断言 DEPLOY 的文件列表是 INCLUDE_FILES 的子集（复核复现：解析三方清单输出 `COPY wordpress_publish.mjs -> MISS`，退出码 2）；有条件时在干净目录按 §3.4 ③④ 走一遍 docker build。
- 复核状态：已复核（verified）
- 复核结论：问题真实、根因准确（版本溯源成立：v1.0.0 zip 抽出的 Dockerfile 只有两条 COPY、v1.1.0 zip 含该文件）。附带发现：INCLUDE_FILES 根级文件中还有 HANDOVER.md、.gitignore、.gitattributes、.dockerignore 也不在 §3.4 清单里，但只有 wordpress_publish.mjs 被 Dockerfile COPY，只有它影响构建。未运行项：本机无 docker CLI，实际 docker build 未执行，以静态断言 + 源码/zip 核对替代。
- 实施备注：已实施（[补完·infra ⑥]：DEPLOY 补 wordpress_publish.mjs 等 5 个根级文件；docs_truth_check 新增 DEPLOY 文件列表 ⊆ INCLUDE_FILES 静态断言）。

#### DOC-F11 · compose 缺 DOUBAO_* 透传且两份文档误导（与 INF-F1 同源）
- 原始编号：docs-consistency-docs-consistency-F11
- 位置：.env.sample:37-50、docs/PUBLISH.md:50-53、docker-compose.yml:22-52
- 类别：missing
- 严重度：medium
- 现象：.env.sample 以「docker compose 本地环境变量样例」的身份给出 DOUBAO_WP_*/DOUBAO_MINIO_*，PUBLISH.md:51-53 也写「同名环境变量可逐项覆盖（容器部署用）」；代码确实读这些变量（wordpress_publish.mjs:48-60 的 ENV_MAP）。但 docker-compose.yml 的 environment 只透传 TZ/BIND_HOST/ALLOW_HOST/DOUBAO_CONSOLE_PASSWORD/INSECURE_NO_AUTH/TRUST_PROXY/NOVNC_BIND/VNC_PASSWORD，没有任何 DOUBAO_WP_*/DOUBAO_MINIO_*。容器里 publish 只能靠工作区 publish.json，用户照 .env.sample 填的环境变量不会进容器、也不报错。另外代码还支持 DOUBAO_WP_EDITOR_TYPE/CATEGORIES/TAGS，两处文档都未列。
- 触发条件：服务器部署时按 .env.sample / PUBLISH.md 配环境变量而不放 publish.json，控制台发布时报「发布配置缺失（publish.json / 环境变量）」。
- 根因：v1.1.0 加了引擎侧环境变量与 .env.sample 段落，但 compose 的 environment 透传清单没加，两份文档也没说明「容器内只认 publish.json」。
- 修复方案：二选一——(a) docker-compose.yml environment 增加全部 DOUBAO_* 透传；(b) 把 .env.sample 与 PUBLISH.md 相关段落改成「容器部署请用 publish.json，环境变量仅本机 CLI/GUI 有效」。同时把 EDITOR_TYPE/CATEGORIES/TAGS 补进文档。
- 回归验证：docker compose config 输出里能查到这些 key；或容器内 env | grep DOUBAO_WP 有值。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施，方案 (a)（[infra 第1轮 F1]：compose 插值化 + 15 个 DOUBAO_* 透传 + .env.sample 对齐；[补完·infra ④] 补齐图片管线 3 键共 18 键；同 INF-F1）。

#### DOC-F12 · BUGFIX-v1.0.0 差异台账未再复核（/11 已修、184/14 已过期）
- 原始编号：docs-consistency-docs-consistency-F12
- 位置：docs/BUGFIX-v1.0.0.md:382
- 类别：quality
- 严重度：low
- 现象：「文档与代码的差异」第 5 条写「Node selftest 步骤编号自身不一致（标题写 /11 但末步是 11/12…）…本文档只报『184 项断言』…Python 端是干净的 14 步骤」。实测（排查时点）：主文件所有步骤标题分母都是 12（已无 /11）；断言是 193 处调用点 / 211 次实跑，不是 184；Python 端是 15 个步骤，不再是「干净的 14 步骤」。
- 触发条件：读者把该行当作「已知未修差异」台账，会误以为编号问题仍在，并继续沿用 184 / 14 两个错数字。
- 根因：这是 v1.0.0 定稿时的差异台账，其中「/11 编号不一致」在定稿前已修掉，而 184/14 两个数字在 v1.1.0 又变了，该行本身没有再复核。
- 修复方案：改为「已消除：v1.0.0 定稿前步骤编号已统一为 /12」；184→193/211、Python 14→15 同步到全部门禁数字（见 DOC-F4）。
- 回归验证：grep 主文件步骤分母一致；selftest 实跑计数与文档一致。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：OPTIMIZATION/BUGFIX 差异台账订正 2/3/5 条并加「v1.0.0 时点实测」口径声明）。

#### DOC-F13 · HANDOVER 横幅照抄了会漂移的死行数
- 原始编号：docs-consistency-docs-consistency-F13
- 位置：HANDOVER.md:7
- 类别：quality
- 严重度：low
- 现象：HANDOVER.md:3-14 的过期横幅写「本快照里的…『代码地图（约 2900 行）』早已变成 8762 行单文件 + …」，但主文件实际是 9095 行（排查时点）。该横幅是 v1.0.0 时补的更正说明（不是 2026-09-27 交接原文），数字同样停留在 v1.0.0。
- 触发条件：读者读这份「仅存史」文件时看到 8762，与其他文档的 9095 不一致，反而无法判断哪个对。
- 根因：补横幅时照抄了当时 README/ARCHITECTURE 的 8762，未从文件实测。
- 修复方案：改为实测行数；或删掉具体行数只写「已长成约九千行单文件 + …」，避免再次过期。
- 回归验证：与 DOC-F2 使用同一处实测数字，一次统计多处对齐。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：HANDOVER 横幅补 v1.1.0 并去掉会漂移的死行数——取「删具体行数」方案）。

#### DOC-F14 · release/ 描述缺 v1.0.0/v1.1.0 两个包
- 原始编号：docs-consistency-docs-consistency-F14
- 位置：README.md:210
- 类别：quality
- 严重度：low
- 现象：README 目录结构写「release/ # 历史发布 zip（v0.1.0–v0.2.2 + 官方浏览器包）」，实际目录有 8 个 zip：v0.1.0/v0.1.1/v0.2.0/v0.2.1/v0.2.2/v1.0.0/v1.1.0.zip + chrome-win64-154.0.8037.92.zip。
- 触发条件：读者据此判断发布资产范围，会以为没有 v1.0.0/v1.1.0 的包（DEPLOY §3.4/§3.5 恰好要用它们）。
- 根因：v1.0.0/v1.1.0 打包后未更新该行。
- 修复方案：改为「历史发布 zip（v0.1.0–v1.1.0 + 官方浏览器包）」。
- 回归验证：Get-ChildItem release 与文档描述比对。
- 复核状态：待验证（unconfirmed）
- 实施备注：实施记录未见明确对应条目（README 订正清单未点名此行；建议按当前 release/ 实际内容复核订正）。

#### DOC-F15 · 文档索引表与版本演进总览缺 v1.1.0 两篇/一行
- 原始编号：docs-consistency-docs-consistency-F15
- 位置：README.md:225-234（并见 README.md:209）
- 类别：missing
- 严重度：low
- 现象：README「文档索引」表列了 8 篇，没有 docs/SECURITY-v1.1.0.md 与 docs/同类项目可借鉴要点清单-v1.1.0.md；而 README:252 明确引用后者、README:254 链接前者。README:209 的「docs/ # v1.0.0 七篇正式文档 + 历史版本文档」也没提 v1.1.0 文档。另外 docs/RELEASE-v1.0.0.md:10-17 的「版本演进总览」表同样缺 1.1.0 行，而 README:233 把它列为「版本演进与升级指引」。
- 触发条件：读者按索引表/演进表找 v1.1.0 的安全审查、借鉴清单与版本记录，会漏掉。
- 根因：v1.1.0 新增两篇文档后只更新了正文引用，没更新索引表与演进总览。
- 修复方案：索引表补两行；README:209 改为「v1.0.0 七篇 + v1.1.0 两篇 + 历史版本文档」；RELEASE 总览表补 1.1.0 行（或抬头注明「v1.1.0 段见 CHANGELOG.md」）。
- 回归验证：脚本比对 README 索引表链接与 docs/ 下实际 .md；正文中出现的 docs/xxx.md 都应能在索引表或目录清单里找到。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：索引表补 v1.1.0 两篇、RELEASE 演进总览补 1.1.0 行）。

#### DOC-F16 · 两份文档对根 README 的定位完全相反
- 原始编号：docs-consistency-docs-consistency-F16
- 位置：docs/README-v1.0.0.md:98（对照 README.md:218）
- 类别：quality
- 严重度：low
- 现象：docs/README-v1.0.0.md:98 在目录结构里写「README.md # 旧版入口文档（v1.0.0 起以 docs/*-v1.0.0.md 为准）」；根 README.md:218 写「README.md # 本篇（门面；权威细节以 docs/*-v1.0.0.md 为准）」，且 README:1 已升级为 v1.1.0 门面。两份文档对根 README 的定位完全相反。
- 触发条件：读者同时看两份文档，无法确定根 README 是现行门面还是旧文档。
- 根因：v1.0.0 时根 README 曾被降级为「旧版入口文档」，v1.1.0 又重新拿回门面地位，但 docs/README-v1.0.0.md 里的定位没改。
- 修复方案：docs/README-v1.0.0.md:98 改为「README.md # v1.1.0 门面（本篇为 v1.0.0 时点的项目介绍）」。
- 回归验证：grep 确认只有一处权威表述。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：docs/README 定位改 v1.1.0 门面）。

#### DOC-F17 · 各文档的「文件:行」引用整体右移（主文件涨了约 333 行）
- 原始编号：docs-consistency-docs-consistency-F17
- 位置：docs/BUGFIX-v1.0.0.md:16,21,27,32,38,49,54,60；docs/OPTIMIZATION-v1.0.0.md:11,12,22,27,33,35,39,53,62,63,74,76,77,86,96,98,99,113；docs/SECURITY-v1.0.0.md:13,14,62-77；docs/USAGE-v1.0.0.md:4,26,64,65,71,114,119,121,138,146,185；docs/DEPLOY-v1.0.0.md:3,23-26,50,52
- 类别：quality
- 严重度：low
- 现象：这些「文件:行」引用全部指向 v1.0.0 时刻的主文件，现已整体右移约 333 行。实测偏差例：OPTIMIZATION:11 说 serveRequireAdmin() 在 :6470-6479，实际该函数在 :6743（:6470-6479 落在前端字符串里）；OPTIMIZATION:86 说界标在 :6219，实际 //__CONSOLE_HTML_END__ 在 :6487；OPTIMIZATION:27 说 LOG_RING_MAX 在 :4271，实际 :4527；BUGFIX:21 说 confirm() 在 :1565-1578，实际 :1580（:1565-1578 是删除安全网的白名单/verified 复检）；BUGFIX:16 说 batch 闸门在 :3113-3121，实际该区间是 loadBatchState/saveBatchState。BUGFIX:3 与 OPTIMIZATION:3 有「行号为撰写时实际行号」的免责，但 SECURITY §3 的「位置（文件:行）」列与 USAGE/DEPLOY 的引用没有。
- 触发条件：读者/维护者按行号跳转核对代码，落到完全不相干的代码行，可能据此得出错误的结论。
- 根因：主文件从 8762 行涨到 9095 行，所有绝对行号引用整体右移；文档没有随代码滚动更新，也没有用符号名代替行号。
- 修复方案：把这些行号改成符号定位（函数名/常量名/路由字符串）；确需行号处加「实测于 v1.0.0」标注。
- 回归验证：脚本抽取文档中的 :NNNN 引用，检查该行文本是否包含邻近文字提到的符号名，不匹配即报错。
- 复核状态：待验证（unconfirmed）
- 实施备注：已实施（[补完·infra ⑥]：OPTIMIZATION/BUGFIX 行号引用加「v1.0.0 时点实测」口径声明并订正 :11；本清单（BUGFIX-v0.1.0.md）沿用同款免责——行号为排查时点快照，定位以符号名为准）。

---

## 与实施记录的对照

本周期在排查清单之外共留下 **30 轮实施记录**（[node]×8、[python]×11、[infra]×9、[视觉重构·node/python]×2），按「初始修复轮 → 门禁反馈轮 → 专项轮（账号租约 / 会话持久化 / 三态账本）→ 补完轮 → 视觉重构轮 → 安全轮」推进。各条目的「实施备注」为实施记录对应内容的**摘录转录**（供对照，本文档未逐条重跑验证）；写「实施记录未见明确对应条目」的条目，表示在全部 30 轮记录中未检索到直接对应的改动描述，不做推断。

实施记录自报的门禁口径（本文档仅实跑了 Node/Python 两条 selftest，见下节；其余为转录）：

| 门禁 | 实施记录自报口径 |
|---|---|
| `node doubao_session_tool.mjs selftest` | 基线 211 OK → 租约轮 313 → 持久化轮 317 → 补完轮 331/341 → 安全轮 355/357，全程 0 FAIL |
| `python -I doubao_gui/selftest.py` | 基线 95 OK → 第 1 轮 258 → 补完轮 259/260 → 三态账本轮 267，全程 0 FAIL |
| `doubao_gui/smoke_gui.py` | 22 OK / GUI SMOKE PASS（平铺与 -m 两方式一致） |
| `doubao_gui/dl_smoke.py` | 9 OK / DL-SMOKE PASS |
| `node scripts/test_publish_unit.mjs` | 96 → 100 → 105 → 108 → 123 / 123（含 SSRF/魔数/钉建连安全断言） |
| `node scripts/test_traversal_guard.mjs` | TRAVERSAL TEST PASS（含 cwd=秘密目录用例） |
| `node scripts/docs_truth_check.mjs --assert` | 3/3 ASSERT PASS（版本/规模/路由 40） |
| `node scripts/fe_idcheck.mjs` | ids 141 / refs 130 / IDS 141 全解析（模板化后由构建器生成） |
| `node scripts/fe_tabcheck.mjs` | TABCHECK_OK 20 项 |
| `node scripts/make_release.mjs` | RELEASE_OK v1.1.0（68 条目，含 7 个发布门禁产物、零 selftest_result 泄漏） |

实施记录自报的主要遗留（left，如实转录，未在本清单逐条映射）：

1. 统一 apply_cfg 入参表未建——归一化能力（account regex+ACL、mode 枚举、confirm 强校验、purge/live/dry_run 严格布尔、limit clamp、scope 白名单）已在各路由落实并有 selftest 断言，且以 serveTruthyBool 收敛布尔口径，但「一张集中式 spec 表」属高风险大重构，判定为语义满足、字面未建。
2. /api/logs 的拉模型根因改造（NSC-F5 仅以 selftest 钉住判定，回放/游标结构未重构）。
3. 真机核对 message_count_per_conv 置 1 是否返回计数（NCP-F4 方案①；本机无豆包登录环境，按计划保持未做）。
4. 容器内实跑验证（INF-F6 非 root 改造的 login→scan→delete 冒烟、compose config；本机无 docker/POSIX shell）。
5. test_publish_e2e / smoke_publish_serve 需真实 WP+MinIO 外网环境（沙箱无外网时仅语法检查；补完轮已在有真网环境实跑 22/22 全绿并清理残留测试文章/对象）。
6. DataPacket 与 Node 抓包的字段级双端核对，依赖 Node 侧 ⑨G1 抓包实现落地。
7. 模块化拆分第二期（一功能域一目录 + 分层三件套）未做——第一期已落地 src/ 30 文件区块级等价切分 + build_concat fail-closed 构建闸门。
8. ~~README/USAGE 中「Python 端不写 sync_state.json」的表述待改「双端均写」~~（**已解决**，2026-11-08 文档修订轮：docs/USAGE-v0.1.0.md §10 数据文件表已改为「双端均写」并给出 Python 侧写点 `doubao_gui/db/__init__.py:320`、`pipeline.py:309`；Python 端自第 1 轮起写该文件，原表述为文档范围遗留）。

---

## 撰写时实测（2026-11-08）

以下命令为撰写本文档时实际执行，其余数字均为材料转录（已在正文标注）：

1. `node doubao_session_tool.mjs selftest` → **SELFTEST PASS，357 [OK] / 0 [FAIL]，exit 0**。
2. `python -I doubao_gui/selftest.py` → **SELFTEST PASS，267 [OK] / 0 [FAIL]，exit 0**（与实施记录末轮口径一致）。
3. 主文件现状实测：`doubao_session_tool.mjs` **11,703 行 / 691,949 字节**，`:55` 为 `const TOOL_VERSION = "0.1.0";`；Python 版本事实源 `doubao_gui/setting.py:34` 为 `TOOL_VERSION = "0.1.0"`。即排查发现中的「v1.1.0 / 9096 行」等数字均为排查时点快照，当前代码已多轮演进。
4. 未实跑（如实说明）：smoke_gui/dl_smoke（需桌面会话/下载器隔离环境）、test_publish_e2e 与 smoke_publish_serve（需真实 WP+MinIO）、docker compose config 与容器实跑（本机无 docker）、make_release 重打包——相关条目的实施状态以实施记录转录为准，未在本轮复验。


---

## 增补轮三（2026-11-17，同版本 v0.1.0）· 28 项审计修复全记录

> 本节为 2026-11-17 增补轮三双端全量审计的修复记录（审计方式：两个独立只读审计代理全文通读 + 12 项定点实测复现，
> 其中 2 项以独立进程复现后修复）。行号为 2026-11-17 时点快照（主文件 12,626 行 / 759,855 字节，`TOOL_VERSION = "0.1.0"`），
> 检索以函数名/常量名/路由字符串定位。问题闭环的工程过程记录见 [开发日志.md](./开发日志.md)。
> 结果：**Node 12 项（D1-D12：0 P0 / 3 P1 / 9 P2）+ Python 16 项（PY-01..08 + PY2 系：0 P0 / 8 P1 / 8 P2），
> 全部修复落地**；回归覆盖：Node selftest +12 静态锚点、Python selftest 新增步骤 24 +20 项行为断言，
> 实跑 396 / 292 项全过（详见 CHANGELOG 增补轮三条目门禁表）。逐条「现象/触发/根因/修复」全文见
> [CHANGELOG.md](../CHANGELOG.md) 增补轮三节（同日同一工作区一次成文，此处不重复展开，避免两处口径漂移）。

| 编号 | 端 | 级 | 位置（函数/路由） | 一句话结论 |
|---|---|---|---|---|
| D1 | Node | P1 | serveReadBody / serveJson | 413 分支 Promise 永不 settle 内存放大 → settle 唯一出口 + close 兜底 + serveJson 防二次响应 |
| D2 | Node | P1 | CdpClient.connect | WS 握手无超时挂死任务链 → 8s 竞速超时 + 主动 close |
| D3 | Node | P1 | cmdExport（旧编号 N6 的 Node 端残留） | 目录冲突单层回退可覆盖他人导出 → 循环回退 + 逐候选归属复核 |
| D4 | Node | P2 | /api/workspace/package | 忽略 body.account 恒打 default → 读体透传（首版漏读体被 tenant 冒烟当场捕获，见开发日志 L5） |
| D5 | Node | P2 | /api/auth/register | 建账号绕过 registryWrite → 包进重读-改-写 |
| D6 | Node | P2 | collect/publish/probe/reset/admin 布尔入参 ×7 | "false" 字符串被当真 → 统一 serveTruthyBool |
| D7 | Node | P2 | cmdBatch / updateBatchState | 账本 peek→save 跨进程窗口 → cmdBatch 全程持账号租约 |
| D8 | Node | P2 | registerRate | 限流 Map 无上限（IPv6 轮换无界增长）→ 10000 上限淘汰 |
| D9 | Node | P2 | pwTickets / /api/reset | 票据宣称 300s 却不校验时限 → issuedAt + 时限强校验，过期即焚 |
| D10 | Node | P2 | cmdScan | 驱动 Chrome/重写云端缓存却不取租约 → 补 "scan" 租约 |
| D11 | Node | P2 | loadTasks | 损坏 tasks.json 静默清零 → 留档 .corrupt-<ts> + error |
| D12 | Node | P2 | /api/report、/api/package | 未接 serveSubmitBlocked（reset 中写回/打残包）→ 两路由补闸 |
| PY-01 | Py | P1 | publish_wp.s3_authorization_header | SigV4 对已编码路径二次编码（403）→ path_already_encoded 参数 |
| PY-02 | Py | P1 | inspect_image_bytes（新） | 图片无魔数白名单（任意二进制进匿名桶）→ 三层 fail-closed（SVG/可执行标记/魔数白名单） |
| PY-04 | Py | P1 | collect_image_refs | 链接型 .png URL 误收为图片引用 → 链接上下文排除 |
| PY-05 | Py | P1 | _render_list | 首项缩进空弹点 / 跳级丢项 → 按 Node renderList 同形重写（minLevel 归一） |
| PY-06 | Py | P1 | wp_api_request | POST/PUT 200 无 id 被吞成发布成功 → 强校验抛错 |
| PY-07 | Py | P1 | CdpClient.connect | host 写死 127.0.0.1（远端接管必失败/错附）→ host 参数透传 |
| PY-08 | Py | P1 | resolve_image_bytes | UNC 先 isfile 后校验（SMB 凭据外泄）→ 入口双重 UNC 拒绝 |
| PY2-01 | Py | P2 | auto_port | bind 成功仍删占位标记（防并发重选失效）→ 成功保留 |
| PY2-02 | Py | P2 | CdpCollector.close / export_session | 收尾导出经 ensure 可能重连 → conn 直连参数 |
| PY2-03 | Py | P2 | 出站超时 ×3 | 全 60s 一档与 Node 分叉 → GET 60 / PUT 180 双档 + 配置覆盖 |
| PY2-04②③ | Py | P2 | load_publish_config / publish_config_template | 预签名下限 1s→60s；模板真实基础设施值换占位符 |
| PY2-05 | Py | P2 | _fm_scalar（新）/ cmd_publish title+status | frontmatter 数组污染兜底不完整 → 双处归一（对齐 Node publish-F10） |
| PY2-06 | Py | P2 | _decode_wp_text | 缺 &apos; 解码（同题幂等失败重复发文）→ 补映射 |
| PY2-07 | Py | P2 | inline_md_to_html | stash 下标越界 IndexError → 校验后还原 |
| PY2-08 | Py | P2 | network.resolve_source | 相对 token 不存在回落 CWD 解析（越 S6 不变量）→ 不存在即判不可抓取 |
| IMG（Node 反向） | Node | P1 | wordpress_publish.inlineMdToHtml | img src 无 scheme 闸 → 与 Python _img_src_allowed 逐分支对齐 |

**登记不修（本轮审计确认的残留，均低危且有功能降级兜底）**：~~N10（tryFetch 对确定性 404/403 重试 5 轮）~~
（✅ 已修复：2026-11-18 增补轮七 B1，借鉴 crawlee 错误分类——确定性错误 1 次即抛，见 CHANGELOG 增补轮七与
清单-增补-20261118-2 §2-B1；selftest 双端各 +3 断言钉住）、
S4-MD 半边（blocksToMd 原样写 URL，主流渲染器消毒）、P8-Node（CDP 全量枚举单次 evaluate 60s 超时后有 DOM 滚动回退）、
PY-03（Python 侧 SSRF 校验与建连两次 DNS 解析的 rebinding 时间窗，Node 端为 pinned IP）、
A1/A2/A3/A9（结构性遗留，维持原排期）。详见 docs/RELEASE-v0.1.0.md 遗留事项。
