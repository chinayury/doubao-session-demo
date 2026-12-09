# 安全审查报告

> **当前发布版 v0.1.0（2026-11-18 全新基线）**；本文件主体为历史安全轮（2026-10-16）的摘要与台账，各周期状态补注见文中标注。审查范围：Node 端 serve + Python GUI + Docker 部署配置
>
> 本文件为安全审查的**摘要与残留风险台账**。**v0.1.0 周期的完整审查报告（21 条发现：20 修复 / 1 部分修复，残留风险台账 R-1～R-10 见其 §5）以 [docs/SECURITY-v0.1.0.md](./docs/SECURITY-v0.1.0.md) 为权威版**；
> 163 条排查修复见 [docs/BUGFIX-v0.1.0.md](./docs/BUGFIX-v0.1.0.md)。（历史轮完整报告——v1.0.0 的 11 类动态渗透实测/漏洞清单与 32 项修复明细、v1.1.0 的发布面审计——已随 v0.1.0 基线清理移除，其结论性修复均已并入本文件与 BUGFIX-v0.1.0。）
> 版本事实源：`TOOL_VERSION` 常量——Node `doubao_session_tool.mjs`、Python `doubao_gui/setting.py`（`doubao_gui/core.py` 从其 `import`），均为 `"0.1.0"`（实测 `node scripts/docs_truth_check.mjs`：tool_version_mjs=0.1.0 / tool_version_py=0.1.0；按符号定位，勿按行号找）。

---

## 一、审计范围与方法

### 范围

| 组件 | 审查内容 |
|---|---|
| `doubao_session_tool.mjs` | 访问控制层（L0–L4）、鉴权、限流、Cookie、会话管理、删除安全网、高危重置 |
| `docker/entrypoint.sh` | noVNC 安全参数、凭据权限收紧、后台进程校验、退出收尸、日志脱敏 |
| `Dockerfile` | 运行时用户、HEALTHCHECK、构建产物 |
| `docker-compose.yml` | 网络模式、卷挂载、环境变量、端口暴露 |
| `doubao_gui/`（Python 端） | CDP 驱动资源生命周期、注册表/导出/账本读写、运行时安装 |

### 方法

1. **代码走查**：逐模块审查访问控制逻辑、会话管理、凭据处理
2. **架构验证**：`node --check doubao_session_tool.mjs` + `node doubao_session_tool.mjs selftest` + `node check_fe.mjs` + `node scripts/smoke_serve.mjs` + `node scripts/smoke_tenant.mjs`
3. **动态探测**：`smoke_serve.mjs` 起真实 serve 子进程，断言 `/api/health` 200 + ok=true + SSE 断线补发
4. **Python 验证**：`py -X utf8 doubao_gui/selftest.py` 全 70 项断言通过
5. **静态复核**：`entrypoint.sh` 逐行复核 + 结构自检、`.gitignore` 检查

**验证结论（v1.0.0 轮本次实跑，历史时点数字）**：

- `node doubao_session_tool.mjs selftest`：SELFTEST PASS（**184** 项断言，0 失败）
- `py -X utf8 doubao_gui/selftest.py`：SELFTEST PASS（14 步骤，**70** 项断言，0 失败）
- `node check_fe.mjs`：FRONTEND_SYNTAX_OK（**62128** 字符，数组 1619 行）
- `node scripts/fe_idcheck.mjs`：ALL_IDS_RESOLVE（**134** 键）
- `node scripts/fe_tabcheck.mjs`：TABCHECK_OK（**20** 项，0 失败）
- `node scripts/smoke_serve.mjs`：health 200 + version=1.0.0 + SSE 断线补发
- `node scripts/smoke_tenant.mjs`：TENANT SMOKE PASS（**35** 项）
- `py -X utf8 doubao_gui/dl_smoke.py`：DL-SMOKE PASS（6 场景）
- `py -X utf8 doubao_gui/smoke_gui.py`：GUI SMOKE PASS（8 项）

**验证结论（v0.1.0 轮，2026-11-10 重钉复核按当前构建实跑，替代 2026-11-08 文档对齐会话时点数字；11-08 时点值的旧→新映射见 CHANGELOG [Unreleased] 重钉记录）**：

- `node --check doubao_session_tool.mjs`：SYNTAX_OK
- `node doubao_session_tool.mjs selftest`：SELFTEST PASS（**384** 项 [OK] / 0 FAIL，12 大步 + 7 子步 19 个 step 横幅，静态口径 365 断言见 docs_truth_check）
- `py -X utf8 doubao_gui/selftest.py`：SELFTEST PASS（**271** 项 [OK] / 0 FAIL，23 步骤，静态口径 260 见 docs_truth_check）
- `node check_fe.mjs`：FRONTEND_SYNTAX_OK（**68151** 字符，数组 **1875** 行）
- `node scripts/fe_idcheck.mjs`：ALL_IDS_RESOLVE（**151** 键）
- `node scripts/fe_tabcheck.mjs`：TABCHECK_OK（**20** 项）
- `node scripts/smoke_serve.mjs`：health 200 + **version=0.1.0** + SSE 断线补发
- `node scripts/smoke_tenant.mjs`：TENANT SMOKE PASS（运行时 [OK] **35**；源码 36 处 `check()` 调用点，口径见 docs/RELEASE-v0.1.0.md 门禁表注）
- `node scripts/test_publish_unit.mjs`：PUBLISH UNIT PASS（**131** 项）
- `node scripts/test_traversal_guard.mjs`：TRAVERSAL TEST PASS
- `node scripts/docs_truth_check.mjs`：DOCS TRUTH OK（routes_total=42：serve 34 + auth 8，口径「路径判定分支去重」）

---

## 二、发现与处置

### 高风险（已全部修复）

#### S1 — noVNC 无口令桌面暴露全网段 ✅ 已修复（v0.1.0 修复，v1.0.0 行为再核实）

**发现**：compose 默认 `BIND_HOST` 未指定，无口令 VNC 可从局域网直接访问已登录豆包桌面。

**处置**：
- `BIND_HOST` 显式默认为 `127.0.0.1`，放开改为 `.env` 显式开启
- `NOVNC_BIND` 与控制台 `BIND_HOST` 解耦，默认 `127.0.0.1`
- `NOVNC_BIND` 放开（非回环）且 `VNC_PASSWORD` 为空时：entrypoint **自动生成 8 位口令**（字符集去掉 0/O/1/I/l 等易混字符）——启动日志只显前 3 位 + `***`（`mask_secret`），完整口令落 `<workspace>/.vnc_password`（600，重启不变，非空即复用）；**仅当口令生成/落盘失败才退回 `-viewonly`**（只读兜底）

> 历史注记：2026-10-05 按用户要求把「强制 -viewonly」改为「自动生成口令默认可交互」，旧文「强制 -viewonly」表述已作废。

**验证**：`entrypoint.sh:69-107` 逐行确认（口令生成/复用/落盘/失败兜底四分支齐全）。

#### S2 — trust-proxy 下 XFF/XFH 伪造绕过限流与同源守卫 ✅ 已修复（v0.1.0 首修，v1.0.0 根治）

**发现**：直接取 `X-Forwarded-For` / `X-Forwarded-Host` 全值，可伪造任意 IP/Host 绕过限流与同源守卫。

**处置**：
- v0.1.0：`authClientIp` / `serveEffectiveHost` 改取最右可信段；`authState.attempts` 加 10000 条目上限
- **v1.0.0（B-09）根治**：限流与锁定一律改用**不可伪造的直连 IP**（`req.socket.remoteAddress`，`authDirectIp`）——最右可信段仍是请求头里的值，任何能直连后端的客户端都能自写；XFF 只进审计（`直连IP|反代报告IP` 双记，便于识别伪造）
- `TRUST_PROXY=1` 前提写入 compose 注释与 README 安全说明

**验证**：selftest 登录限流 4 项（以直连 IP 为键）+ 同源守卫默认不采信 XFH；渗透实测 trust-proxy 下连发 12 次伪造 XFF 失败登录按直连 IP 正常锁定。

#### S3 — chrome-profile/ 凭据静态保护缺失 ✅ 已修复

**发现**：`.gitignore` 未覆盖 `data/`、`chrome-profile/`、`.console_auth.json`、`.env`，Cookie 可被提交入库；容器以 root 运行且无权限收紧。

**处置**：
- `.gitignore` 增加 `data/`、`**/chrome-profile/`、`.console_auth.json`、`.env`
- `entrypoint.sh` 起始处 `chmod 700 chrome-profile/`、`chmod 600 .console_auth.json`
- compose volumes 注释与 README 安全说明补充「目录内容等同凭据」警示

**验证**：`entrypoint.sh` 静态确认；`.gitignore` 行数检查通过。

#### A7 — 注册表非原子写 + 损坏静默回退 ✅ 已修复

**发现**：`accounts.json` 写非原子，损坏时静默回退 default，多账号配置可被静默清空。

**处置**：
- 新增模块级 `atomicWriteJson`（tmp + rename）
- `loadRegistry` 损坏时 rename 留档 `accounts.json.corrupt-<ts>`，`log.error` 后回退，留档失败直接 throw 阻止覆盖
- **v1.0.0（B-07）同构补全**：Python 端同样「损坏留档 + 抛错 + `mkstemp`+`os.replace` 原子写」

**验证**：对含半截 JSON 的 accounts.json 执行 `node doubao_session_tool.mjs account list` → 文件被留档，响亮报错；Python selftest P1-1 六项断言。

---

### 高风险 — v1.0.0 新增修复（越权 / 绕过 / 数据丢失）

| 编号 | 问题 | 严重度 | 处置 | 验证 |
|---|---|---|---|---|
| B-04 | 普通用户发 `{account:"all"}` 可重置全部账号（水平越权） | 高 | `wantsAll` 同时认 `account/target/all`；普通用户强制钳到自己账号并删除 `all/target` | selftest「钳到自己账号」「重置范围只有一个账号」 |
| B-05 | 深度重置所有账号的口令复核可被 API 客户端绕过 | 高 | 服务端一次性 `verifyTicket` 强校验（按用户绑定、用掉即焚、上限 200 条），缺票/假票 403 `verify_password_required` | selftest 口令复核 6 项（错误 401/正确 200/票据签发/留痕/不带票 403/伪造票 403） |
| B-06 | `account remove --purge` 无路径收容器校验（注册表被改坏即删库） | 高 | 待删路径不得等于注册表根/文件系统根、必须是 `<root>` 严格子路径 | 错误信息即自文档 + selftest remove 正常路径 |
| B-03 | `manifest.json`/`cloud_sessions.json` 损坏时静默回退空状态（数据静默丢失） | 高 | 先改名留档再回退；**留档失败直接抛错**阻止用空状态覆盖 | Node 原子写断言 + Python P1-1 六项 |
| B-02 | 增量水位线把采集失败过的会话永久跳过（数据不可达） | 高 | 水位线钳在「未采到链接会话的最小 update_time」之下 | selftest A1/A2/A3 组 11 项 |
| B-01 | `batch --collector cdp` 不带 `--yes` 也真实删除（死参数） | 高 | `--yes` 变真闸门：不带且 live 非预演 → 交互确认（键入 DELETE），非交互环境拒绝 | selftest batch 组 + `confirm()` 非 TTY 拒绝语义 |

---

### 高风险 — 架构层（已记录，待后续迭代）

#### A10 — 部署规范（4/5 项已修复）

| 项 | 状态 | 验证方式 |
|---|---|---|
| HEALTHCHECK | ✅ 已加 | 读 Dockerfile 静态确认 |
| 后台进程存活校验 | ✅ 已加 `bg_must_live` | 读 entrypoint.sh 静态确认 |
| .gitattributes + 移除 sed | ✅ 已完成 | 读 Dockerfile + .gitattributes 静态确认 |
| ALLOW_HOST 入 .env | ✅ 已完成 | 读 .env.sample 静态确认 |
| USER node + Chromium 沙箱 | ✅ **已修（分期实施落地，随 v0.1.0 发布）**：entrypoint root 阶段仅接管 /data 卷属主与清 X 锁，随后 `setpriv --reuid node` 整体降权 node(UID 1000)（`docker/entrypoint.sh:20` 实测）；Chromium 真实沙箱由 `CHROME_SANDBOX=1` 显式启用（默认仍 `--no-sandbox` 并注明 Docker seccomp 禁 userns 的原因，`Dockerfile:50-58`） | 容器内实跑（id/ps、login→scan→delete 冒烟、compose config 插值）需有 docker 环境补测——本机无 docker（见 docs/SECURITY-v0.1.0.md §5 R-9、docs/OPTIMIZATION-v0.1.0.md §8.2） |

**NOTE**（Dockerfile）：以 root + `--no-sandbox` 运行持登录态的 Chromium 属已知风险（见第四节残留风险 R-3）——**已随 v0.1.0 分期落地修复**（setpriv 降权 + `CHROME_SANDBOX=1` 显式启用；容器内全流程实测仍待有 docker 环境）。

---

## 三、中低风险（v1.0.0 起已全部修复）

> 旧版本文档中「S4/S5/S6 排期 v0.2.0」等排期表述**已全部作废**——S4/S6 已在 v1.0.0 正式化审计中修复，
> S5 已加固（`serveRejectForeign` 完整解析 Origin；端口比对仍残留，低危，见第四节第 8 条），
> S7 早在 v0.1.1 就用 `requirements.txt` 声明。

| 编号 | 风险 | 等级 | 处置（实际落地版本） | 验证 |
|---|---|---|---|---|
| S4 | 导出 HTML `<a href>` 不校验 scheme，`javascript:` 可执行 | 低 | ✅ v1.0.0 修复：`safeHref` 只放行 http/https（协议相对 URL 按 https 处理），其余降级为纯文本 `<span>` | selftest 渲染组覆盖相邻路径 |
| S5 | Origin 校验只比较 hostname、忽略端口 | 低 | ✅ v1.0.0 已加固：`serveRejectForeign` 完整解析 Origin URL（协议 + hostname 白名单 + trust-proxy 下与生效协议一致性校验）。**端口仍未比对**——同主机名不同端口的本地页面（如本机另一个服务）理论上可过同源守卫，残留低危，记入第四节 | selftest 同源守卫组；渗透 P2/P3 |
| S6 | 畸形 Cookie 值令 `authParseCookies` 抛 URIError → 500 | 低 | ✅ v1.0.0 修复：`authParseCookies` 解码 try/catch，坏段跳过落到「未登录」 | selftest 会话 4 项（含伪造/畸形 Cookie 不通过）；渗透 P5 |
| S7 | Python websocket-client 为未声明依赖 | 低 | ✅ v0.1.1 已声明 `requirements.txt`（`websocket-client>=1.6,<2`） | 分发安装验证 |
| N6 | 导出目录冲突覆写他人目录 | 低 | ✅ v1.0.0 修复（B-13）：属主标记 `.session_id`，缺失或不属于本会话时加 `-<会话ID>` 后缀 | Python selftest N6 四项 |
| N9 | 同会话多分享记录只删第一条 | 低 | ✅ v0.1.1 已修复（Python 同构）：按 `conversation_id` 扩展兄弟记录并入候选 | selftest 删除安全网矩阵 |
| N7 | authState.attempts 无界增长 | 低 | ✅ 已缓解：10000 条目上限 | 代码确认 |
| P7 | TaskRunner「running」分支是死代码 | 低 | ✅ v0.1.1 已修复：每次状态跃迁均回调 `on_update` | smoke_gui「TaskRunner 运行中回调已挂接」 |
| P8 | CdpClient.send 超时 vs 长页枚举 | 低 | ✅ v0.1.1 修复（60s 默认 + `DOUBAO_CDP_TIMEOUT` 可覆盖 + 枚举 1200s 天花板）；v1.0.0（B-25）Node 端同构加 `CDP_SEND_TIMEOUT_MS = 60000` | Python selftest P8 两项 |

### v1.0.0 新增的中危安全面修复

| 编号 | 问题 | 严重度 | 处置 |
|---|---|---|---|
| B-08 | 登录时序侧信道可枚举用户名（用户不存在 6ms vs 存在 92ms） | 中 | 不存在也跑等价 dummy scrypt 拉平耗时 |
| B-09 | `--trust-proxy` 下伪造 XFF 绕过限流（见 S2） | 中 | 限流/锁定改直连 IP，XFF 只进审计 |
| B-10 | 自动生成的控制台口令明文进日志（多渠道可见） | 中 | 日志只显前 3 位 + `***`；明文只落 `.console_auth.json.plain`（0600） |
| B-11 | 请求体 >1MB 时 413 永远送不到客户端 | 中 | 先回 413 JSON 再断流 |
| B-32 | `scripts/fetchpage.mjs` 硬编码明文口令与服务器 IP（凭据入库） | 中 | 一律走环境变量，缺失即报错退出 |

---

## 四、残留风险与建议（v1.0.0 轮台账，如实记录；v0.1.0 周期状态见逐条补注）

> 编号沿历史轮（v1.0.0 安全报告，已随 v0.1.0 基线清理移除）§5 的 R-1～R-6（其中 R-3 已随 v0.1.0 修复——见第 3 条）；**v0.1.0 周期新增残留台账见 [docs/SECURITY-v0.1.0.md](./docs/SECURITY-v0.1.0.md) §5（R-1～R-10，编号与历史轮不通用）**。除注明者外，这些风险**未修复**，只能靠部署姿势缓解。

### 1. 共享 Xvfb :99 跨租户登录画面串台（R-1）

**风险**：容器内只有一个虚拟显示，所有账号的浏览器窗口都画在 `:99` 上；noVNC（6080）看到的是当前聚焦的窗口，多租户同时登录会互相看到对方的扫码/会话画面。

**缓解**：`NOVNC_BIND` 默认只绑回环（需 SSH 隧道）；放开时设 `VNC_PASSWORD`；多租户部署建议保持回环 + 分时登录。这也是「VNC 口令走 URL fragment」被明确不做的原因（见 CHANGELOG 0.2.2「明确不做」）。

### 2. CDP 9222 在 host 网络下可被宿主机本地用户连接（R-2）

**风险**：`network_mode: host`，Chrome 调试端口（默认 9222）对宿主机本地用户开放，CDP 本身无鉴权——能连上就能驱动已登录的浏览器。

**缓解**：单信任租户使用；或改 bridge 网络 + 只暴露 8788/6080；宿主机侧防火墙限制 9222。
**v1.0.0 后续缓解已落地（Node 侧）**：`ensureChrome` spawn 参数补 `--remote-debugging-address=127.0.0.1`（调试端口显式绑回环，selftest 静态断言钉住）；工具自身 CDP 附着收敛为 `127.0.0.1` 单一入口（`CdpClient.connect` 硬编码回环）且**不引入 `?token=` 查询参数**（令牌会落访问日志，沿用 Cookie 会话体系）；Python 侧同缺陷由孪生项修复（spawn 强制 `--remote-debugging-address=127.0.0.1` 且非回环地址绝不 spawn，`doubao_gui/cdp.py:731-769`；行号随版本漂移，按符号定位）。

### 3. 容器内以 root 运行 Chromium + `--no-sandbox`（R-3，即 A10 未完成项）—— ✅ 已修（分期实施落地，随 v0.1.0 发布）

**风险**：持登录态的 root 浏览器被利用即等同账号失守。

**处置（v0.1.0 落地，代码实测锚点）**：`docker/entrypoint.sh` 以 root 起步仅接管 /data 卷属主（`chown -R node:node /data`，`:14`）与清理 X 锁，随后 `exec setpriv --reuid node --regid node --init-groups` 整体降权（`:20`）——Xvfb/x11vnc/websockify/Chromium/node 全部以 node(UID 1000) 运行；Chromium 真实沙箱由 `CHROME_SANDBOX=1` 显式启用（默认仍 `--no-sandbox`，Dockerfile 注明 Docker seccomp 禁 userns 的原因与放开方法，`Dockerfile:50-58`）。纵深防御可选项（cap_drop/no-new-privileges/seccomp）已在 docker-compose.yml 注释给出，默认不启用。

**剩余**：容器内实跑（非 root id/ps、login→scan→delete 冒烟、compose config 插值）需在有 docker 的环境补一轮（本机无 docker；见 [docs/SECURITY-v0.1.0.md](./docs/SECURITY-v0.1.0.md) §5 R-9 与 [docs/OPTIMIZATION-v0.1.0.md](./docs/OPTIMIZATION-v0.1.0.md) §8.2）。

### 4. TRUST_PROXY 安全前提

**风险**：若防火墙未限制，`TRUST_PROXY=1` 下直连后端的攻击者可伪造 XFF/XFH。

**缓解**：服务端限流已按「直连 IP」根治（v1.0.0 B-09），同源守卫取最右可信段；README / compose 注释明确前提条件。
**建议**：始终确保防火墙只放行反向代理连后端端口。

### 5. 会话 Cookie 无 Secure（R-4）

**风险**：HTTP 下 Cookie 不设 `Secure`，局域网明文 HTTP 下会话 Cookie 可被嗅探。`authCookieSecure` 仅在 `CONSOLE_COOKIE_SECURE=1` 或 trust-proxy 且 `x-forwarded-proto=https` 时才加。

**建议**：生产部署前面加 TLS 反代（`TRUST_PROXY=1`），或用 SSH 隧道。

### 6. scrypt 无 pepper（R-5）

**风险**：`authHashPassword` 只用随机 salt，无全局 pepper；`users.json`/`.console_auth.json` 一旦泄漏可离线爆破。

**缓解**：强口令策略（≥8 位含字母与数字）、登录锁定（5 次/15 分钟，IP 级 + 用户名级双闸）、文件权限 600/700、不要把 `data/` 拷给他人。
**v1.0.0 后续缓解已落地（Node 侧）**：`authHashPassword` 升级 pepper v2 —— 存储格式加版本位 `v2:salt:hash`，scrypt 输入拼接编译期静态 pepper（salt 仍每库随机），无前缀旧哈希按旧路径验证并在下次成功登录时一次性迁移重写；pepper 只参与 scrypt 输入、**不落盘**（威胁模型与 cost 说明见 `authHashPassword` 代码注释）。

### 7. 会话仅内存（R-6）

**风险**：`authState.sessions` 是内存 Map（上限 1000 条），进程重启全部失效。好处是凭据不落盘、fail-closed。

**建议**：接受该行为（重启后重新登录）；需要持久化会话属多租户规模化需求，未做。

### 8. 同源守卫未比对 Origin 端口（S5 残留，低危）

**风险**：`serveRejectForeign` 对 Origin 只校验协议 + hostname 白名单，**未校验端口**——本机另一个服务（如恶意/被攻陷的本地 Web 服务）发的请求，其 Origin 主机名只要在白名单内（回环场景默认就在）即可通过同源守卫。

**影响面**：需要攻击者已经能在本机（或允许的主机名上）拉起一个 Web 服务；且Cookie 为 `SameSite=Lax`、危险操作还需 `confirm:"DELETE"`/口令复核，利用链很长。

**建议**：后续版本在 Origin 校验中补端口比对（与服务端口一致才放行）；当前靠「默认只绑回环 + 非回环强制口令」缓解。

### 9. 本机 Python GUI 的凭据

**风险**：`doubao_gui/` 目录不共享 Node 端的 `chrome-profile/`，两套登录态独立管理。

**建议**：如需共用同一登录态，让 GUI 的 `cdp.py` 读取 Node 端工作区路径。

---

## 五、安全模型总结

```
信任边界：
  ✓ 工具本身可信（用户主动运行）
  ⚠️ 豆包平台（工具访问第三方服务）
  ✓ 本地文件系统（工作区隔离在 doubao_workspace/）
  ⚠️ chrome-profile/（含登录 Cookie，视为凭据）
  ⚠️ Docker 卷（data/ 目录含凭据，已在 .gitignore）

攻击面：
  ✓ 无外部网络监听（默认只绑 127.0.0.1）
  ✓ 访问控制五层（L0 绑定 / L1 同源 / L2 鉴权 / L3 ACL / L4 后台管理组）
  ✓ 删除安全网强制生效（verified / 白名单 / 二次确认）
  ✓ 深度重置所有账号：服务端一次性票据强校验口令复核
  ✓ 凭据静态保护（.gitignore + chmod + 凭据不入库）
  ✓ 登录限流（5 次锁定 + 10000 条目上限 + 直连 IP 为键）
  ⚠️ 共享 Xvfb :99 / CDP 9222 host 网络（见第四节；容器 root 已随 v0.1.0 修复——setpriv 降权 + CHROME_SANDBOX=1）

部署建议：
  1. 开发/本机：默认配置，无需改动
  2. 服务器（SSH 隧道）：默认 BIND_HOST=127.0.0.1，用 SSH 隧道访问 8788/6080
  3. 服务器（直连）：BIND_HOST=0.0.0.0 + ALLOW_HOST=实际IP + CONSOLE_PASSWORD + VNC_PASSWORD
  4. 生产：前面加 TLS 反代，TRUST_PROXY=1，防火墙限制只允许反代访问后端端口
```

---

## 六、租户层安全（v0.2.0 起，v1.0.0 复核）

多租户模式（users.json 存在即激活）引入的新攻击面与处置：

### 已落实的控制

| 控制项 | 实现 | 验证 |
|---|---|---|
| 凭据存储 | scrypt（每用户独立随机 salt）+ 0600 原子写；明文口令永不落盘/落日志 | selftest「哈希落库不含明文」 |
| 撞库防护 | IP 级 + 用户名级双限流（各 5 次/15 分钟，成功清零），**限流键为不可伪造直连 IP** | selftest + smoke_tenant |
| 防枚举 | 用户不存在与密码错误返回逐字节一致的 401；**且耗时拉平（dummy scrypt）** | smoke_tenant「防枚举」+ selftest 时序断言 |
| 注册滥用 | 同 IP 每小时 ≤5 账号；`allowSelfRegister` 可关 | smoke_tenant |
| 越权（水平） | L3 ACL：普通用户 accountIds=[绑定账号]，所有 /api/* 与 /download/* 按 ACL 收窄；账号缺省值也按身份解析；**重置路由对普通用户强制钳位**（B-04） | smoke_tenant「跨账号 403」等 4 项 + selftest 越权 2 项 |
| 越权（垂直） | `/api/users*` 路由级 admin 守卫；不能禁用自己；管理员账号不可被禁用；**`/api/admin/*` 整组白名单闸**（只放行 admin/owner，未知子路径 404） | smoke_tenant + selftest 后台权限组 11 项 |
| 会话劫持后果 | 禁用/重置/换绑即撤销该用户全部会话；Cookie HttpOnly+SameSite=Lax，会话仅内存 | smoke_tenant「会话撤销」 |
| 强制改密绕过 | 服务端硬闸（403 password_change_required），非仅前端跳转；改密免旧密码但受策略约束且同步刷新会话旗标 | smoke_tenant |
| 审计追溯 | 登录/注册/改密/用户管理/任务提交/删除/打包/重置/口令复核全留痕（追加式 JSONL，>5MB 轮转带时分秒 + 撞名自增，B-15）；普通用户仅可见自己的记录 | smoke_tenant 审计 3 项 |
| 凭据不出工作区 | 工作区整包为**白名单收集**，chrome-profile/（登录 Cookie）结构性排除；下载路由过 ACL | smoke_tenant 打包 3 项 |
| 便携清单最小化 | ZIP 清单只序列化路径、大小、SHA-256、会话 ID、标题与导出时间；`sessionId` 仅取 `conversation_id`，不回退分享 token，不复制 URL、Cookie、发布配置或登录态 | selftest 便携清单字段/敏感信息断言 |
| ZIP 验证防穿越 | `verify-package` 拒绝绝对路径、`..`、反斜杠、ADS、Windows 保留名、重复成员与符号链接；限制包/成员/总解压大小与压缩比，deep 仅写隔离临时目录并校验状态账本路径 | selftest  shallow/deep、损坏包、路径穿越负例 |

### 残留风险与建议（多租户语境）

1. **HTTP 明文传输口令**：多用户直连部署务必前置 TLS 反代（TRUST_PROXY=1），否则口令与 Cookie 可被网内嗅探——单管理员内网可接受，多租户强烈建议。
2. **审计文件可被部署者篡改**：audit.jsonl 为普通文件，无链式哈希/外部追加证明；对抗部署者本人的场景不适用（单机自托管工具的信任模型不含此威胁）。
3. **无验证码/邮箱验证**：注册靠 IP 限速防滥用；公网暴露时建议关闭自助注册（allowSelfRegister=false），由管理员建号。注册侧对已存在用户名返回 409（登录侧已防枚举，注册侧没有）——自助注册场景下的固有取舍。
4. **共享物理资源**：各租户 Chrome/profile/工作区在 OS 层互相隔离，但共享同一容器与宿主文件系统权限（root 运行），租户间隔离是**应用层**而非 OS 层——恶意租户无法经 API 越权，但不能对抗容器逃逸类攻击（超出本工具威胁模型）。
5. **NAT 下 IP 级限流误伤**：同一出口 IP 的多个用户共享失败计数；解锁时长 15 分钟可调（后台管理页）。

---

## 七、渗透测试实测摘要（历史轮 v1.0.0）

完整 11 类打法与响应报文的原始报告已随 v0.1.0 基线清理移除，结果摘要：

| 类别 | 结果 |
|---|---|
| 未登录路由枚举（P1） | 一律 401；免鉴权端点仅 `/api/health`（不含工作区/账号信息） |
| Host / Origin 伪造（P2/P3） | 403（`serveRejectForeign`：Host 白名单 + Origin 协议/hostname 校验；同主机名不同端口的残留面见 S5） |
| XFF 伪造（P4） | 默认模式不采信；trust-proxy 下按直连 IP 正常锁定（B-09 修复后） |
| Cookie 伪造/重放/畸形（P5） | 401；畸形转义不再 500（S6 修复后） |
| 路径穿越 10 变体（P6） | 全部 400/404（URL 规范化 + 文件名白名单 + 目录包含校验） |
| 跨租户 22 项（P7） | 一律 403（ACL 收窄）；`/api/admin/*` 普通用户 403、管理员未知子路径 404 |
| 删除确认闸（P8） | 不带 `confirm:"DELETE"` 一律 400（后端强校验，不信任前端弹窗） |
| 强制改密闸（P9） | 403 `password_change_required`，仅 change-password/me/logout/status 放行 |
| 超大 body（P10） | 413 JSON 正常送达（B-11 修复前为 ECONNRESET） |
| 畸形 JSON / Content-Type（P11） | 400 / 415 |
| 跨租户重置（原失败项） | 普通用户 `{account:"all"}` 被钳到自己账号（B-04 修复后） |
