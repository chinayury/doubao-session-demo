# v0.1.0 验收记录（2026-11-08）

> 验收对象：**v0.1.0**（权威版本号以 `TOOL_VERSION` 常量为准，见 README 约定）
> 验收日期：**2026-11-08**
> 材料口径：门禁脚本**实际运行**返回的 JSON 结果（按门禁名去重后的最新一轮），每项含 `ok` 布尔与捕获的 `note` 文本；本记录「结果」列即该 `ok` 值。撰写者另做的同机复核见第三节，与门禁判定分开列示。
> 上一份同型验收（2026-10-06 交付时点口径的 legacy 版）已随 v0.1.0 基线清理移除。

---

## 〇、汇总

| 项 | 结论 |
|---|---|
| 门禁总数 | **15 项**（去重后） |
| 通过 | **15 / 15，通过率 100%**（全部 `ok=true`） |
| 门禁构成 | 语法/静态 4 项 · 端到端自测 3 项 · 冒烟 4 项 · 真实网络端到端 2 项 · 构建/产物 2 项 |
| 日期佐证 | publish-e2e-py 捕获内嵌本地 http.server 访问日志 `[08/Nov/2026 17:03:55]`；构建产物 `doubao_gui\dist\DoubaoSessionTool.exe` 文件时间戳 `2026/11/08 17:44`（dir 实测） |
| 版本锚点 | Node `TOOL_VERSION = "0.1.0"`（`doubao_session_tool.mjs:55`）；Python `TOOL_VERSION = "0.1.0"`（`doubao_gui/setting.py:34`）；exe `--version` 实测输出 `doubao_session_tool python-gui v0.1.0`（输出格式见 `doubao_gui.py:1384`），两端常量与产物输出一致 |
| 已知瑕疵 | 部分捕获流含 Windows 控制台编码伪影（UTF-8 输出按 GBK 显示）；判定标记（`OK` / `PASS` / 退出码）均为 ASCII，不受影响。已用编码往返实测证实伪影成因（见 1.7 / 1.9 注） |

> **清单取舍口径（2026-11-08 修订轮补，防误读）**：上表「15/15 通过率 100%」**仅指验收运行器当轮实际执行
> 并留有捕获输出的这 15 项**，它不是 v0.1.0 门禁全集。已知不在清单内：`node scripts/build_concat.mjs
> --check`（docs/RELEASE-v0.1.0.md 门禁表实测 ❌ BUILD FAIL：9 个 src 文件与主文件不一致——
> **2026-11-08 收尾轮 `--split` 同步后已闭环转绿 ✅**，见 RELEASE 门禁表「构建同步校验」行）、
> `node --check` 主文件语法、`node scripts/test_publish_unit.mjs`、`node scripts/smoke_publish_serve.mjs`、
> `doubao_gui/dl_smoke.py`、`node scripts/docs_truth_check.mjs`（§四.1 自认「本轮均未执行/清单未含」）。
> 其中部分项在 RELEASE / SECURITY / CHANGELOG 撰写会话实跑并记 PASS（见各文门禁表与 §4.2）。
> 阅读时请勿把本记录的「验收 100%」读成对门禁全集的质量背书——全量门禁状态（含 ❌ 与未运行项）
> 以 docs/RELEASE-v0.1.0.md 门禁表及其口径注为准。

---

## 一、门禁逐条记录（15 项，顺序与材料一致）

### 1.1 node-selftest

- **命令**：`node doubao_session_tool.mjs selftest`
- **结果**：✅ PASS（`ok=true`）
- **关键输出（捕获）**：`PASS`
- **代码依据**：自测入口 `cmdSelftest`（`doubao_session_tool.mjs:4324`，撰写时点；2026-11-09 收尾轮重建后 :4499），断言助手定义于 `:4328`（收尾轮 :4503），成功末行固定为 `SELFTEST PASS — 全部断言通过`（`:6434`，收尾轮 :6769；失败则打 `SELFTEST FAIL — N 项未通过` 并以退出码 2 结束）。源码内 `check()` 断言调用点共 **339 处**（全部位于 `cmdSelftest` 函数体内，撰写时统计；收尾轮 351 处），步骤横幅实测 19 个（编号至 `步骤 12/12`，含 8.5/8.7/8.8/8.9/9.5/11.5/12.2 子步）。
- **注**：捕获仅含 `PASS` 标记，逐项断言输出未随材料归档（撰写时已同机重跑补齐，见 3.5）。

### 1.2 py-selftest

- **命令**：`py -X utf8 doubao_gui/selftest.py`
- **结果**：✅ PASS（`ok=true`，捕获摘要写作 `PASS（7 项 OK）`）
- **关键输出（捕获）**：`PASS（7 项 OK）`
- **代码依据**：`doubao_gui/selftest.py`，断言助手定义 `:35`，成功末行固定为 `SELFTEST PASS — 全部断言通过`（`:1768`，撰写时点；2026-11-09 收尾轮实测 :1806）。源码内 `check()` **调用点 255 处**、步骤组 **23 个**（撰写时统计；收尾轮调用点 259）。**口径注（2026-11-08 修订轮）**：`node scripts/docs_truth_check.mjs` 报 `py_selftest_checks: 256`（撰写时点；收尾轮 260），两数并存系口径差——门禁按 `\bcheck(` 出现次数统计，**把 `:35` 的 `def check(` 定义行也计入（256）**；「调用点」口径剔除定义行（255）。本记录 1.1 的 Node 侧 339 恰为调用点口径（其助手是 `const check = (` 定义、不含 `check(` 字样），两侧无矛盾，引用时注明口径。修订会话实跑：267 行 [OK] / 0 FAIL（见 3.4；收尾轮 271 行）。
- **注**：`7 项 OK` 这一数字在脚本输出（末行只有 PASS 标语）与源码断言量（255 处）中均无对应，判断为运行器对截断捕获的自拟摘要；按材料原样记录、**不作为计数口径采信**。撰写时已同机重跑补齐逐项结果（见 3.4）。

### 1.3 check-fe

- **命令**：`node check_fe.mjs`
- **结果**：✅ `FRONTEND_SYNTAX_OK 62998 chars (数组 1767 行)`
- **关键输出（捕获）**：`FRONTEND_SYNTAX_OK 62998 chars (数组 1767 行)`
- **代码依据**：`check_fe.mjs:66` 的输出格式（JS 字符数 + CONSOLE_HTML 数组行数）；该脚本另含「CONSOLE_HTML 内禁 ASCII 单引号」闸（`:49-60`）。含义：从主文件抽取的内嵌前端 JS 通过 `node --check`（`:65`）。
- **撰写时复核**：同机重跑输出与捕获**逐字一致**（见 3.1）。

### 1.4 fe-idcheck

- **命令**：`node scripts/fe_idcheck.mjs`
- **结果**：✅ PASS
- **关键输出（捕获）**：`html ids: 141  el refs: 130` ／ `ALL_EL_REFS_RESOLVE` ／ `IDS listed: 141` ／ `ALL_IDS_RESOLVE`
- **代码依据**：`scripts/fe_idcheck.mjs:46-58`——校验前端 JS 里每个 `el.xxx` 引用与 `var IDS` 数组的每个键都能解析到 HTML 中的同 id 元素；出现缺失会打印 `MISSING HTML IDS:` / `IDS entries missing in HTML:`。141 ids / 130 refs、双向全解析 = 无缺失。
- **撰写时复核**：同机重跑输出与捕获**逐字一致**（见 3.2）。

### 1.5 fe-tabcheck

- **命令**：`node scripts/fe_tabcheck.mjs`
- **结果**：✅ PASS
- **关键输出（捕获）**：`nextDanger` ／ `OK  两条流程条（作业台 + 后台管理）` ／ `OK  下一步按钮/流程条共用 data-go / data-next` ／ `OK  IDS 全部 141 键都能解析到 DOM（未解析: 无）` ／ `TABCHECK_OK`
- **代码依据**：`scripts/fe_tabcheck.mjs`——本地起真实 serve、以服务端渲染 HTML 断言分页/权限骨架；共 **20 处 `ck()` 断言**（`:63-96`），捕获的 3 条 OK 分别对应 `:87`、`:88-89`、`:96`；末行 `TABCHECK_OK` 表示 0 FAIL（`:100`）。捕获首部的 `nextDanger` 是 `:85` 那组断言名的截尾片段。
- **注**：捕获仅含末尾 3/20 项断言行，逐项输出未随材料归档。撰写时**未重跑**（需起 serve 子进程），判定采信 `ok=true` + `TABCHECK_OK`。

### 1.6 py-compileall

- **命令**：`py -3.14 -m compileall -q doubao_gui`
- **结果**：✅ OK
- **关键输出（捕获）**：`OK`（`-q` 静默模式下无输出即成功）
- **撰写时复核**：同机重跑退出码 0（见 3.3）。

### 1.7 smoke-gui

- **命令**：`py -X utf8 doubao_gui/smoke_gui.py`
- **结果**：✅ PASS
- **关键输出（捕获）**：捕获流含 GBK 乱码，可辨认的 `[OK]` 行经编码往返逐字验证对应 `smoke_gui.py` 的以下断言（脚本源码即原文）：
  - `[OK] 第二个 App 实例化后 log.subscribers 仍为 1（不随实例累积）`（`smoke_gui.py:173`）
  - `[OK] 第二个 App shutdown 后线程数回落`（`smoke_gui.py:182`）
  - `[OK] 冒烟期下载器零调用（收尾复核）`（`smoke_gui.py:187`）
  - 末行 `GUI SMOKE PASS`（`smoke_gui.py:193`；失败路径为 `GUI SMOKE FAIL — N 项未通过` + 退出码 1）
- **编码佐证**：实测 `"第二个 App 实例化后 log.subscribers 仍为 1（不随实例累积）".encode("utf-8").decode("gbk")` 与捕获乱码片段逐字相同，证实为 UTF-8 输出按 GBK 显示的伪影，非脚本异常。
- **代码依据**：该冒烟共 **25 处 `check()` 断言**（撰写时统计），覆盖 root.update、工作区生效、版本哨兵、下载器零调用、App 生命周期（订阅者不累积 / gc / 线程回落）等。
- **注**：撰写时**未重跑**（需弹出 Tk 窗口），判定采信 `ok=true` + `GUI SMOKE PASS`。

### 1.8 traversal-guard

- **命令**：`node scripts/test_traversal_guard.mjs`
- **结果**：✅ PASS
- **关键输出（捕获）**：`ish.json.enc` ＋ `[publish] 提示: publish.json 目前是明文凭据（WP 应用密码 / MinIO Secret Key）。设置环境变量 DOUBAO_PUBLISH_MASTER_KEY 后再运行一次 publish，即自动迁移为加密的 publish.json.enc`
- **代码依据**：
  - 提示行即 `wordpress_publish.mjs:220` 的明文凭据迁移提示（`publish.json.enc` 为其结尾，捕获首片段 `ish.json.enc` 是**上一条相同提示**的截尾——该提示在流程中会打印两次，撰写时重跑同样出现两连提示，见 3.7）；
  - 判定标准在 `scripts/test_traversal_guard.mjs:37-54`：md 引用工作区外文件（相对路径 `../secret.txt` 与 `file:///` 绝对路径）必须各报 ≥1 处「本地图片越界」（共 ≥2）、输出不得含「已上传」或 MinIO 直链、且从秘密文件所在目录作为 cwd 运行时**同样拒绝**（引擎可信根只认 baseDirs，不隐式并入 cwd）；全部满足打印 `TRAVERSAL TEST PASS`（`:56`）并以退出码 0 结束。
- **注**：捕获未含 `TRAVERSAL TEST PASS` 行；撰写时已同机重跑补齐（见 3.7）。

### 1.9 smoke-serve

- **命令**：`node scripts/smoke_serve.mjs`
- **结果**：✅ PASS
- **关键输出（捕获）**：`0 路 authRequired=false` ＋ `[smoke] OK: SSE 鏂...`（乱码）＋ `[smoke] #1 閫氳繃: serve 鍙...`（乱码）
- **乱码还原（已实测验证）**：分隔符「·」的 UTF-8 字节 `C2 B7` 按 GBK 显示为「路」，故片段 `0 路 authRequired=false` 是 `smoke_serve.mjs:157` 健康检查 OK 行（`OK: GET /api/health → 200 · ok=true · tool=… · version=… · authRequired=…`）的尾段；`authRequired=false` 说明该轮 serve 以**默认无口令模式**启动。乱码行分别对应：
  - `[smoke] OK: SSE 断线补发（id: seq + Last-Event-ID 游标回放 + resumed 回执）`（`smoke_serve.mjs:111`）
  - `[smoke] #1 通过: serve 可启动、/api/health 正常、子进程已结束`（`smoke_serve.mjs:175`）
- **代码依据**：该脚本真实起 serve 子进程，断言 `/api/health` 200 且 `ok=true`（`:146-157`）、SSE 首连回放/`Last-Event-ID` 游标补发/`resumed` 回执共 **7 处 `ck()` 断言**（`:87-110`）；最多换 3 个端口重试（`:179-182`），任一轮通过即退出 0。
- **注**：捕获仅含结论行，SSE 7 项断言明细未随材料归档。撰写时**未重跑**（需起 serve 子进程）。

### 1.10 smoke-tenant

- **命令**：`node scripts/smoke_tenant.mjs`
- **结果**：✅ PASS
- **关键输出（捕获）**：捕获流含 GBK 乱码，可辨认片段对应 `scripts/smoke_tenant.mjs` 的收尾断言：
  - `…性临时密码`（「一次性临时密码」截尾，对应 `:147`「管理员建用户: 返回一次性临时密码」或 `:182`「管理员重置: 一次性临时密码」）
  - `[OK] 会话撤销: 重置后 bob 旧会话失效`（`:184`）
  - `[OK] auth/status: tenantMode=true 且未登录不含用户信息`（`:188`）
  - `[tenant-smoke] TENANT SMOKE PASS — 租户端到端全链路通过`（`:204`）
- **代码依据**：真实起 serve（显式口令 → `authRequired=true`），走完整 HTTP 流程共 **36 处 `check()` 断言**（撰写时统计；2026-11-08 修订会话复测：源码 `\bcheck(` 出现 37 处——含 `:33` 的 `function check(` 定义行，调用点 36；运行时 `[OK]` 行数 35、`TENANT SMOKE PASS`，即**源码调用点数 ≠ 运行时 [OK] 行数**。docs/DEPLOY-v0.1.0.md §6「35 项全过」是运行时口径，本处 36 是源码调用点口径，两口径并存；CHANGELOG 历史节 [0.2.0] 记 36、[0.2.1]/[1.0.0] 记 35，系当时版本的运行记录，随脚本演进）：admin 口令平移、自助注册绑定账号、租户隔离 403、账号列表收窄、工作区整包下载、审计 scope 收窄、管理员建用户/重置密码（一次性临时密码 → 强制改密闸）、防枚举一致响应等（`:78-188`）。
- **注**：捕获仅含尾部数行，逐项输出未随材料归档。撰写时**未重跑**（需起 serve 子进程）。

### 1.11 publish-e2e-mjs

- **命令**：`node scripts/test_publish_e2e.mjs`（真实 WP+MinIO，运行后自清理）
- **结果**：✅ PASS（`ok=true`）
- **关键输出（捕获）**：
  - `[publish] 提示: publish.json 目前是明文凭据（WP 应用密码 / MinIO Secret Key）。设置环境变量 DOUBAO_PUBLISH_MASTER_KEY 后再运行一次 publish，即自动迁移为加密的 publish.json.enc`（即 `wordpress_publish.mjs:220` 的明文凭据迁移提示）
  - `[ERROR] [c003] 导出失败（已重试 2 次，登记失败队列）: 未找到可解析的 message_snapshot（页面可能被截断或结构变更）`
- **[ERROR] 行的性质（有代码依据，非缺陷）**：`c003` 是离线样例中的**截断页**，解析层按设计抛 `ParseError("未找到可解析的 message_snapshot（页面可能被截断或结构变更）")`（`doubao_session_tool.mjs:967`）；导出层重试 2 次后登记失败队列并打 `[ERROR] [c003] 导出失败（已重试 2 次，登记失败队列）`（`:4072`，重试次数来自 `test_publish_e2e.mjs:58` 的 `cmdExport(ws, { retries: 2 })`）。Node selftest 有同源断言「c003 截断页进入失败队列（报锚点缺失）」（`:4371`）。e2e 闸门对导出篇数的要求是 `exported.length >= 2`（`test_publish_e2e.mjs:61`），该预期失败不影响判定。
- **代码依据**：该 e2e 共 **19 处 `check()` 断言**（撰写时统计；2026-11-08 修订会话复测与现版本源码一致——其助手是 `const check = (` 定义、不含 `check(` 字样，19 即纯调用点）。**口径注**：docs/RELEASE-v0.1.0.md 门禁表与 CHANGELOG 记「21 项」、BUGFIX 清单记「22/22」，为历史轮次（v1.1.0 引入时 / 补完轮真网时点）的脚本断言数，脚本演进后与当前源码 19 不同——引用数字须注明口径与版本时点），覆盖配置加载、样例导出、`publish --all` 与 WP 回读、重跑幂等跳过、WP 侧同题幂等、`--force` 更新不新建、富文档发布（wp:image/table/code/list 块 + MinIO 直链 + 匿名 GET 200 + permalink 200）、MinIO 首传新建/二传复用（`test_publish_e2e.mjs:52-166`）；成功末行为 `E2E PASS — 发布功能端到端验收全部通过…`（`:177`）。
- **注**：捕获未含逐项断言明细与 `E2E PASS` 收尾行，通过判定采信运行器 `ok=true` 与脚本退出码语义；撰写时**未重跑**（会向真实 WordPress/MinIO 写入并自清理，避免外部副作用）。

### 1.12 publish-e2e-py

- **命令**：`py -3.14 doubao_gui/test_publish_e2e.py`（真实 WP+MinIO，运行后自清理）
- **结果**：✅ PASS
- **关键输出（捕获）**：
  - `d928376a946640.png）`——「匿名 GET 图片直链 → 200（…png）」断言行的截尾（`doubao_gui/test_publish_e2e.py:212`）
  - `[OK] 文章 permalink 页面 200 且含图片`（`:216`）
  - `[OK] MinIO 幂等: 首传新建、二传复用（不覆盖）`（`:225`）
  - `E2E PASS — Python 发布引擎端到端验收全部通过`（`:234`）
  - `127.0.0.1 - - [08/Nov/2026 17:03:55] "GET /e2e_remote_test.png HTTP/1.1" 200 -`——富文档「远程 URL → MinIO」段所起本地 http.server 替身的访问日志（`:131-139`），时间戳与验收日期吻合
- **代码依据**：与 Node 版对齐的 Python 发布引擎 e2e，共 **19 处 `check()` 断言**（撰写时统计），覆盖配置加载、样例导出、publish 全部/幂等/同题幂等/force 更新、富文档块结构与图片转存、匿名直链 200、permalink 200、MinIO 幂等（`test_publish_e2e.py:70-227`）。
- **注**：捕获未含全部断言行；撰写时**未重跑**（同 1.11，避免真实网络写入副作用）。

### 1.13 exe-build

- **命令**：`cmd /c scripts\build_exe.bat`
- **结果**：✅ PASS（捕获标记 `BUILD_OK`）
- **代码依据**：`scripts/build_exe.bat:15` 执行 `py -3.14 -m PyInstaller --noconfirm --clean DoubaoSessionTool.spec`（spec 为唯一构建配置源，`:8-9`；前置条件与「必须用常规 `py -3.14`，free-threaded 3.14t 无 PyInstaller 支持」见 `:5-6`）；成功行固定为 `[build_exe] done: dist\DoubaoSessionTool.exe`（`:20`）。`BUILD_OK` 为运行器判定标记，非脚本原文。
- **产物佐证（dir 实测）**：`doubao_gui\dist\DoubaoSessionTool.exe`，12,109,516 字节，时间戳 `2026/11/08 17:44`——与验收当日吻合，且后续 exe-version/exe-selftest 两门禁即对该产物运行成功。
- **注**：撰写时**未重跑**（完整 PyInstaller 重建耗时且有覆盖产物的副作用）。

### 1.14 exe-version

- **命令**：`DoubaoSessionTool.exe --version`
- **结果**：✅ `doubao_session_tool python-gui v0.1.0`
- **代码依据**：输出格式见 `doubao_gui.py:1382-1385`（无 GUI 子命令的打包冒烟入口，打印 `{TOOL_NAME} python-gui v{TOOL_VERSION}`）；`TOOL_NAME`/`TOOL_VERSION` 来自 `doubao_gui/setting.py:33-34`（`"doubao_session_tool"` / `"0.1.0"`）。
- **撰写时复核**：对同一产物重跑，输出与捕获一致、退出码 0（见 3.8）。

### 1.15 exe-selftest

- **命令**：`DoubaoSessionTool.exe --selftest`
- **结果**：✅ PASS
- **关键输出（捕获）**：`[OK] A3 静态: update_time 字段名多形态探测（update_time/updated_at/updateTime/mtime）` ／ `[OK] list_sessions 收 watermark 参数（增量枚举入口在位）` ／ `SELFTEST PASS — 全部断言通过`
- **代码依据**：exe 无控制台的 `--selftest` 入口在 `doubao_gui.py:1386` 起（缓冲捕获 stdout 后返回码），实际执行 `doubao_gui/selftest.py`；捕获的两条断言名与 `selftest.py:1758`、`:1760-1762` 逐字对应；末行 `SELFTEST PASS`（`:1768`）。
- **撰写时复核**：对同一产物重跑，退出码 0，**251 行 [OK] / 0 行 [FAIL] / 2 行 [SKIP]**；2 处 SKIP 均为「冻结环境无源码树」的静态源码断言（`selftest.py:1471` spawn 参数源码断言、`:1479` 分包静态断言），行为断言照常执行（见 3.9）。

---

## 二、基线对照（Node 192 项 check / Python 95 项 OK —— 以实际输出为准）

| 口径 | Node selftest | Python selftest |
|---|---|---|
| 给定基线说法（材料附注） | 192 项 check | 95 项 OK |
| 本轮门禁捕获输出 | 仅 `PASS`，**无逐项计数** | 摘要 `PASS（7 项 OK）` |
| 代码实测（撰写时统计） | `check()` 调用点 **339 处**（全部位于 `cmdSelftest`，`doubao_session_tool.mjs:4324` 起；docs_truth_check 同值 339，口径见 1.2 注。2026-11-09 收尾轮实测：调用点 351、入口 :4499） | `check()` 调用点 **255 处**、23 个步骤组（`doubao_gui/selftest.py`；docs_truth_check 报 256 系把 `:35` 的 `def check(` 定义行计入，口径注见 1.2。收尾轮实测：调用点 259 / 门禁口径 260） |
| 撰写时同机复核实跑 | 退出码 0，**357 行 [OK] / 0 行 [FAIL]**（部分调用点在循环内按项执行，如限流组 `doubao_session_tool.mjs:4954`、后台权限组 `:5356`/`:5363`——撰写时点行号，收尾轮重建后限流组现于 :6520 附近，故运行时 OK 行数 > 源码调用点数。收尾轮复跑 369 行 / 0 FAIL） | 退出码 0，**267 行 [OK] / 0 行 [FAIL]**（收尾轮复跑 271 行 / 0 FAIL） |

**结论**：`192` / `95` 两个基线数字在本轮捕获输出、当前代码统计、复核实跑计数中**均未出现且对不上**（Python 侧捕获摘要「7 项 OK」同样无出处），疑为历史轮次或不同口径的残留数字。按材料要求「以实际输出为准」，本验收记录**不采信**这两个基线数，逐项计数以捕获输出缺失事实与本记录复核实测为准；差异如实记录在案，不虚构调和。

---

## 三、撰写时同机复核（2026-11-08，本记录新增实测，非材料原文）

以下命令由本记录撰写者在同一工作区实际执行，用于交叉验证材料捕获的可复现性：

| # | 命令 | 实测结果 | 与材料对照 |
|---|---|---|---|
| 3.1 | `node check_fe.mjs` | `FRONTEND_SYNTAX_OK 62998 chars (数组 1767 行)` | **逐字一致** |
| 3.2 | `node scripts/fe_idcheck.mjs` | `html ids: 141  el refs: 130` / `ALL_EL_REFS_RESOLVE` / `IDS listed: 141` / `ALL_IDS_RESOLVE` | **逐字一致** |
| 3.3 | `py -3.14 -m compileall -q doubao_gui` | 退出码 0，无输出 | 一致（OK） |
| 3.4 | `py -X utf8 doubao_gui/selftest.py` | 退出码 0，267 行 `[OK]` / 0 行 `[FAIL]`，末行 `SELFTEST PASS — 全部断言通过` | 一致（PASS；补齐了逐项计数） |
| 3.5 | `node doubao_session_tool.mjs selftest` | 退出码 0，357 行 `[OK]` / 0 行 `[FAIL]`，末行 `SELFTEST PASS — 全部断言通过` | 一致（PASS；补齐了逐项计数） |
| 3.6 | —（对 `doubao_gui\dist\DoubaoSessionTool.exe`）`--selftest` | 退出码 0，251 行 `[OK]` / 0 行 `[FAIL]` / 2 行 `[SKIP]`（SKIP 为冻结环境无源码树的静态断言，`selftest.py:1471`/`:1479`） | 一致（PASS；补齐了逐项计数） |
| 3.7 | `node scripts/test_traversal_guard.mjs` | 退出码 0，`TRAVERSAL TEST PASS（工作区引用与 cwd 引用都被拒绝，无上传，死链图片块已丢弃）`；明文凭据提示打印两次（与材料捕获的两段式提示吻合） | 一致（PASS；补齐了判定行） |
| 3.8 | `doubao_gui\dist\DoubaoSessionTool.exe --version` | 退出码 0，`doubao_session_tool python-gui v0.1.0` | **逐字一致** |

**未重跑的 7 项**（判定仅采信材料 `ok=true` 与捕获片段）：`fe-tabcheck`、`smoke-gui`、`smoke-serve`、`smoke-tenant`、`publish-e2e-mjs`、`publish-e2e-py`、`exe-build`。原因：前四者需起 serve 子进程或 Tk 窗口；两个 publish e2e 会向真实 WordPress/MinIO 写入（虽有自清理）；`exe-build` 为完整 PyInstaller 重建（约 11MB 产物覆盖）。

---

## 四、未覆盖项（如实记录）

1. **本轮门禁清单之外的能力**（legacy 验收报告 2026-10-06 复验含其中部分，本轮均未执行）：
   - `node --check doubao_session_tool.mjs` 主文件整体语法检查；
   - `py -X utf8 doubao_gui/dl_smoke.py` 浏览器运行时懒下载冒烟（哈希拒绝/双源切换/安装位回退）；
   - `node scripts/test_publish_unit.mjs`（发布引擎离线单元断言）与 `node scripts/smoke_publish_serve.mjs`（发布 serve 冒烟）——脚本在库，本轮清单未含；
   - Docker Compose 服务器部署验证（容器 running/healthy、镜像 md5 一致性）；
   - 真实豆包登录态下的全量枚举/采集/删除端到端（selftest 与冒烟全部基于离线样例与 mock 驱动）。
   > **口径注（2026-11-08 修订轮）**：上述「未执行」是**本验收运行器清单**的口径，不等于套件内无人跑过：
   > RELEASE / SECURITY / CHANGELOG 撰写会话实跑过其中 `node --check`、`test_publish_unit`（123 项）、
   > `smoke_publish_serve`、`dl_smoke` 并记 PASS（见 docs/RELEASE-v0.1.0.md 门禁表口径注与
   > docs/SECURITY-v0.1.0.md §4.2）；2026-11-08 修订会话复核 `node --check` / `test_publish_unit` /
   > `dl_smoke` 亦 PASS。**Docker 部署验证与真实豆包登录态端到端至今无任何会话实跑**，仍为未覆盖项。
2. **捕获不全**（通过判定成立，但逐项明细未随材料归档）：`fe-tabcheck`（20 项断言仅末尾 3 项入捕获）、`smoke-serve`（SSE 7 项断言仅结论行）、`smoke-tenant`（36 项断言仅尾部数行）、`smoke-gui`（25 项断言仅尾部 3 项）、`publish-e2e-mjs`（19 项断言明细与 `E2E PASS` 收尾行均未入捕获，含一条预期内的 `[ERROR] [c003]` 日志，性质见 1.11）。
3. **计数口径缺口**：`py-selftest` 捕获摘要「7 项 OK」与基线「192 项 / 95 项」均无法从输出或代码核实（详见第二节），本轮实际计数以第三节 3.4/3.5/3.6 的重跑实测为准。
4. **编码伪影**：`smoke-gui`、`smoke-serve`、`smoke-tenant`、`py-selftest` 四个门禁的捕获流含 GBK×UTF-8 显示伪影；已实测证实成因（UTF-8 输出按 GBK 解码），判定标记均为 ASCII 不受影响，但乱码行的逐字审阅以本记录还原文本为准。

---

## 五、验收结论

- **15/15 门禁全部通过（通过率 100%）**，覆盖语法/静态一致性、双端端到端自测、GUI/serve/租户/路径穿越冒烟、真实 WordPress+MinIO 发布端到端（Node 与 Python 双引擎）、PyInstaller 构建与产物冒烟。
- 版本一致性成立：Node/Python `TOOL_VERSION` 常量与构建产物 `--version` 输出均为 **v0.1.0**。
- 遗留记录项（不阻断验收）：基线数字 192/95 无法核实（以实际输出与复核实测为准）；7 个门禁的逐项断言输出未随材料完整归档；真实豆包登录态端到端、Docker 部署验证、懒下载冒烟等本轮未覆盖，建议后续轮次补入门禁清单。

---

## 六、增补轮三验收记录（2026-11-17，同版本 v0.1.0）

### 6.1 验收口径

本记录为 2026-11-17 增补轮三（视觉体系 v3 改版 + 双端审计修复）收尾会话的实跑验收，全部数字为当次实跑输出，未实跑项如实标注（见 6.3）。

### 6.2 实跑结果（全绿）

| 门禁 | 结果 |
|---|---|
| `node --check doubao_session_tool.mjs` / `wordpress_publish.mjs` | SYNTAX_OK ×2 |
| `py -X utf8 -m py_compile`（publish_wp / cdp / network / core / doubao_gui / selftest） | COMPILE_OK |
| `node doubao_session_tool.mjs selftest` | **396 [OK] / 0 FAIL**（19 步；含增补轮三 12 项静态锚点） |
| `py -X utf8 doubao_gui/selftest.py` | **292 [OK] / 0 FAIL**（步骤 1–24；含新增步骤 24 的 20 项行为断言） |
| `node check_fe.mjs` | FRONTEND_SYNTAX_OK（68,264 字符 / 1,882 行；无 ASCII 单引号校验内含） |
| `node scripts/fe_idcheck.mjs` | ALL_EL_REFS_RESOLVE + ALL_IDS_RESOLVE（151 键全解析） |
| `node scripts/fe_tabcheck.mjs` | TABCHECK_OK（20 项：八页分区 / 闸门三态 / 流程条 / IDS 解析） |
| `node scripts/test_publish_unit.mjs` | PUBLISH UNIT PASS（131 项，离线 fake） |
| `node scripts/smoke_serve.mjs` | PASS（health 200 version=0.1.0 + SSE 断线补发） |
| `node scripts/smoke_tenant.mjs` | TENANT SMOKE PASS（租户端到端：隔离/ACL/打包/审计/强制改密） |
| `py -X utf8 doubao_gui/smoke_gui.py` | GUI SMOKE PASS（8 项） |
| `py -X utf8 doubao_gui/dl_smoke.py` | DL-SMOKE PASS（错误哈希拒绝 + 双源切换 + 落位标记） |
| `node scripts/docs_truth_check.mjs` | DOCS TRUTH OK（事实表与本文数字一致） |
| 视觉验收 | 本地 serve（127.0.0.1 高位端口 + 临时工作区）实测截图：01 账号接入 / 02 流水线作业（含管理区开闸态）/ 08 系统管理 / 登录遮罩——排版对齐统一、文字完整无截断、按钮/选择项/输入框排列整齐、新旧视觉差异显著；测试后进程与临时工作区已清理 |

### 6.3 未实跑项（如实）

- `test_publish_e2e.mjs` / `test_publish_e2e.py` / `smoke_publish_serve.mjs`：需真实 WordPress + MinIO 外网环境（沿用 RELEASE 门禁表既有 PASS 记载）。
- `test_traversal_guard.mjs`：需发布配置（publish.json / DOUBAO_WP_*）。
- Docker 容器实跑、PyInstaller exe 重打包：本机不具备（docker 未安装 / 打包耗时项未触发）。

### 6.4 验收结论

增补轮三交付项（视觉重构 · 28 项审计修复 · 借鉴落地 6 条 · 回归断言 32 项 · 全套文档对齐）在可实跑范围内全部通过；
版本保持锁定 v0.1.0；功能零变更约束（151 id / 锚点 / 契约）经门禁证实。**验收通过**。
