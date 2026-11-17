# SECURITY-v0.1.0.md —— 安全审查报告（v0.1.0）

> 审查对象：`doubao_session_tool.mjs`（v0.1.0，`TOOL_VERSION` 现于 `doubao_session_tool.mjs:56`——
> 2026-11-09 收尾轮复测；撰写时点 :55，src 同步重建后 +1 行漂移）、`wordpress_publish.mjs`、
> `doubao_gui/`（Python 端）、`docker/` + `Dockerfile` + `docker-compose.yml`、
> 仓库卫生文件（`.gitignore` / `.zcodeignore` / `.dockerignore` / `.env.sample`）。
> 日期：2026-11-08。
> 方法：五个安全面的渗透测试（受控本地环境实测，共 7 轮）+ 全部发现的代码逐条复核 + 回归门禁全跑。
> **未粉饰**：状态一律按 2026-11-08 当前代码逐条核验后标注——没修的说没修，修了一半的说清楚剩什么。

> 口径说明：渗透记录中 21 条发现的登记状态均为 `open`（发现时口径）。本报告第 3 节的「状态」
> 以本轮代码复核为准：**21 条已修复**（其中 2 条按选定缓解方案落地；E2 的 digest 与 apt 版本固定
> 已于 2026-11-08 收尾轮落地——容器内动态构建验证仍因评审环境无 docker 未跑，见 §5 R-1）、
> **0 条部分修复**、**0 条未处理**。每条给出当前代码行号与回归证据。

---

## 1. 审查范围与方法

### 1.1 五个安全面与真实攻击尝试（渗透记录综述）

以下打法为渗透记录（材料）所载实测，均在受控本地环境进行（随机端口 + 临时工作区 + mock 靶标），
未外联真实互联网主机：

| 面 | 攻击面 | 实测打法 |
|---|---|---|
| A | serve 多租户控制台（爬取层 / 会话体系 / 日志面） | ① admin 登录 + 注册租户，模拟 CLI/GUI 互通向租户 `links.txt` 写入 `../../../accounts.json`、`file:///<root>/users.json`、`file:///<root>/audit.jsonl`、`http://127.0.0.1:<port>/api/auth/status`，`POST /api/crawl` 后 `POST /api/workspace/package` + `GET /download`，解析 zip 中央目录核对带出内容；② 注册新用户后脚本连续登录 1010 次（约 100 秒全 200），再用旧 Cookie 打 `/api/auth/me` 验证既有会话是否被挤出；③ 错口令 5 连发得 5×401，第 6 次起 429，锁定期间正确口令也 429，循环重复；④ stderr（=任务日志同源流）观测 fs/fetch 错误原文回显 |
| B | 发布链路（dry-run 探测 / 引擎 SSRF / MinIO 转存） | ① 本机 mock 靶标（`/canary-internal` 模拟仅内网可达服务），`localtest.me`（公网域名、A 记录指向 127.0.0.1）攻击形态打 `publish --dry-run` 的 HEAD 探测，对照真实发布路径；② 注入 resolver + fetch 桩演示「校验解析→undici 二次解析」之间的 TTL=0 rebinding 窗口（未实施真实互联网 DNS rebinding）；③ mock MinIO + 真实 CLI 链路喂 HTML payload（声称 `image/png` / `application/octet-stream`），匿名 GET 对象直链核对响应头与字节 |
| C | Python GUI（发布转存 / CDP 凭据 / 删除安全网 / 工作区互通文件） | 全部为 `python -I` 独立脚本（跑完即清理）：t2b（600B 注释填充绕过嗅探窗口）、t1c/t8（img `src` scheme 直通）、t3（标准库手写 mock CDP：HTTP `/json/*` + RFC6455 WebSocket，任意域 Cookie 注入与全量 Cookie 明文导出）、t5（同 cid 兄弟记录带刀进组绕过标题白名单）、t4（manifest `raw_path` 越界导出 + UNC 每 token ~22s 阻塞实测）、t7（锁文件 pid 非数值崩溃） |
| D | 仓库卫生与凭据管理（ignore 覆盖 / argv / 样例文件） | ① `serve --bind 0.0.0.0` 无口令启动后清点工作区产物（`.console_auth.json(.plain)`、`users.json`、`audit.jsonl`），启动日志只显前 3 位；② 三条 ignore 规则逐条比对（**当时评审环境无 git、非 git 仓库，无法跑 `git status`/`check-ignore` 验证实际跟踪状态**——本轮复核环境同样非 git 仓库，结论基于规则文本逐条比对 + 运行时行为实测） |
| E | 组件与供应链（浏览器运行时懒下载 / Dockerfile） | ① 自签 https 服务（RSA-2048+SHA256，经 `SSL_CERT_FILE` 信任）返回 302 → 明文 http 载荷，调 `download_runtime` 验证重定向被跟随与 SHA256 兜底；② Dockerfile 静态核验（**评审环境无 docker，未做动态构建验证**） |

另有两条**代码审读/受限验证结论**（材料明示）：C8（recent_conv URL 取自页面 performance 任意同前缀
资源——代码审读结论，未在真实豆包页面验证，本环境无豆包登录态）；C7（UNC NTLM 凭据实际外送需
攻击者侧 SMB 捕获，本次仅验证出站探测发生，未外联真实主机）。

### 1.2 本轮复核方法（2026-11-08）

- 逐条把渗透记录定位到**当前代码**（行号相对发现时已漂移，一律按符号重定位、以本轮行号为准），
  判定现状：漏洞是否仍在、修复是否落地、以何种方案落地；
- 回归门禁全部实跑（命令与结果见 §4.2）；
- 依赖与组件审查三项核验实跑（见 §6）。

---

## 2. 结论总表

| 严重度 | 条数 | 修复状态 |
|---|---|---|
| 高危 | 0 | — |
| 中危 | 9 | **全部已修复**（A1 / B1 / B2 / B3 / C1 / C3 / C4 / C5 / D1；其中 C4、D1 按选定缓解方案落地，残留见 §5） |
| 低危 | 12 | **12 已修复**（A2 / A3 / A4 / C2 / C6 / C7 / C8 / C9 / D2 / D3 / E1 / E2——E2 的 digest 与 apt 版本固定已于 2026-11-08 收尾轮落地，动态构建验证未跑见 §5 R-1） |
| 合计 | 21 | 21 已修复 / 0 部分修复 / 0 未处理 |

按方案落地的两条（修复内容与渗透建议的取舍，均如实记录）：

- **C4**：采纳建议中的底线项「只导出 doubao.com 域 Cookie」+ 可选 DPE1 加密（设 `DOUBAO_PUBLISH_MASTER_KEY`
  时）；未设主口令时仍明文落盘但警示一次（`doubao_gui/cdp.py:86-101`）。
- **D1**：采纳「补三条 ignore 规则 + 日志掩码 + 文档标注」路线；**明文 `.plain` 文件按设计保留**
  （0600 仅 POSIX 生效），未采纳「明文不落盘」选项（`doubao_session_tool.mjs:9628-9645`，2026-11-09 重测；
  复核轮时点 :9291-9303）。

---

## 3. 发现清单（按攻击面）

> **行号时点注（2026-11-09 收尾轮）**：本节行号原为 2026-11-08 复核轮实测（主文件 11,703 行构建时点）；
> 收尾轮 src/ 同步重建后主文件 12,060 行，130-cdp 之后的区域行号整体下移（auth 区约 +300、
> serve/cli 区约 +350）。本节各条「位置/修复/回归」与 §4.1 覆盖矩阵的行号已按 12,060 行构建重测回填；
> 各处「发现时 :NNNN」为渗透材料原始时点、不动；「撰写时点 :NNNN」括注保留复核轮旧值备查。

### 3.1 面A —— serve 多租户控制台（4 条）

**A1（材料 S1）｜中｜SSRF/本地文件读取（LFI）→ 导出外带链**
- 位置：爬取层 `resolveSource`/`defaultFetch`（`doubao_session_tool.mjs:793-831`，发现时 :743-764）、
  `normalizeLink`（:267 起）、打包白名单含 `raw/`（`collectWorkspaceEntries` :9919）、
  `/api/workspace/package`（:11092-11098）、`/download`（`serveDownload` :10697-10739）。
- 漏洞：爬取层对 `links.txt` 每条目无协议/主机白名单——`file://` 直接 `fs.readFileSync`、任意本地
  存在路径直接读、相对路径 `path.join(ws.root, url)` 可用 `../` 逃出租户工作区上跳注册表根；
  http(s) 对任意主机发起服务端请求（含 127.0.0.1 内网接口）。抓取内容落 `raw/<sid>.html`，而
  工作区整包白名单含 `raw/`，普通租户可整包带走服务端凭据文件与内网响应。`LINKS_HEADER`（:240-244）
  明文宣称支持 `file://`/本地路径——单机 CLI 是特性，同一代码跑在租户 serve 面未收紧。
  前提（渗透记录明示）：HTTP API 无写 `links.txt` 的入口（写点仅 CLI collect 追加与 init 样例），
  纯 HTTP 多租户下租户无法自行投毒，需 CLI/GUI 互通写入，故定 medium。
- 利用场景（材料第 2 轮实测）：租户 alice 会话爬取后 `raw/` 出现 accounts.html（注册表内容）、
  users.html（口令哈希）、audit.jsonl.html、内网 status.html；`POST /api/workspace/package` +
  `GET /download` 解 zip 得六文件完整带走。第 1 轮另观测到失败路径把绝对路径回显进日志。
- 修复：serve 恒 strict（`cmdServe` 启动即 `setCrawlPolicy({strict:true})`，:11423-11427）——
  仅允许 http(s) 且主机命中 doubao.com 白名单（`assertCrawlHttpHost` :770-775，`--crawl-allow-host`
  可扩展，usage :11785-11787）；`file://` 与本地/相对路径一律拒绝且文案固定防探测
  （`CRAWL_STRICT_DENY_MSG` :768、`resolveSource` :796-799、`defaultFetch` :823-825）；http 目标复用
  引擎 `fetchPublicUrl`（DNS 落点复核 + redirect:"manual" 逐跳复核，:812）。CLI 单机模式不受影响
  （非 strict 照常解析，:6512 自测钉住）。打包白名单维持 v1.0.0 既有防线（`/download` ACL +
  文件名白名单 + 目录包含校验，`serveDownload` :10697 起）。
- 状态：**已修复**。取舍说明：材料建议的 `--allow-local-files` 显式开启未实现（选择 CLI 保留原能力、
  serve 恒 strict 无开关）；realpath 校验未实现（strict 下本地路径直接拒绝，无需 realpath）；
  `raw/` 仍在打包白名单（租户自有数据属设计），抓取源头封闭后无法再把服务端文件装进 `raw/`。
- 回归：selftest「安全修复回归」块 S1a 组 + S1 DNS 落点（:6469-6516；撰写时点 :6134-6167），本轮实跑全 OK。

**A2（材料 S2）｜低｜逻辑绕过/可用性（会话淘汰滥用）**
- 位置：`authCreateSession` 全局 1000 条最旧淘汰（:9169 起）、登录成功不限速（限流只计失败）。
- 漏洞：任一已认证租户可自动化连续登录约 1000 次，把包括管理员在内的所有既有会话挤出内存，
  全员强制登出（可循环维持）。无权限提升，纯可用性影响。
- 利用场景（材料第 7 轮实测）：bobby_01 连续登录 1010 次后，admin/alice/bob 旧 Cookie 全部 401。
- 修复：双保险——① 按用户配额淘汰：`authPruneUserSessions` 先淘汰同用户超配额（8 条/用户，
  `AUTH_SESSIONS_PER_USER_MAX` :9043）的旧会话再插入（:9063-9072、`authCreateSession` :9169 起）；
  ② 登录成功限速：同 IP 每分钟最多 20 个新会话（`AUTH_SUCCESS_MAX_PER_WINDOW` :9040、
  `authLoginSuccessAllowed` :9045），登录（429 判定 :9458 附近）与注册同闸 429。全局 1000 条封顶保留为兜底。
- 状态：**已修复**。回归：selftest S2a 3 项（:6520-6529；撰写时点 :6180-6194），本轮实跑全 OK。

**A3（材料 S3）｜低｜可用性（共享出口 IP 定向锁定 DoS）**
- 位置：限流与锁定键为单一直连 IP（刻意不采信 XFF，`authDirectIp` :9217-9219）、5 次/15 分钟
  硬锁（`SERVE_LOGIN_MAX_FAILS`/`SERVE_LOGIN_LOCK_MS`，判定使用点 :9246）、register 同闸。
- 漏洞：Docker host 网络/公司 NAT/反代后的多用户部署中，一名攻击者对任意用户名连错 5 次即锁死
  整个出口 IP 15 分钟且可无限重复，把所有合法用户持续挡在门外（login/register 均 429）。
- 利用场景（材料第 7 轮实测）：5×401 后第 6 次 429；锁定期间正确 admin 口令也 429。
- 修复：锁定时长指数退避——IP 维度每轮翻倍（`authRecordFail` :9239-9262），用户名维度同样指数
  退避、成功登录清零轮次（`userRecordFail` :9818-9830、`lockEpoch` :9823）；锁定事件落审计
  `login.ip_lock`（含轮次与时长，供运维区分「共享出口被滥用」并人工放行，:9255-9262）。
- 状态：**已修复**。取舍说明：材料建议的 CAPTCHA/二次通道未实现；用户名维度仍为硬锁（时长指数
  增长、封顶 32×≈8 小时）而非递增延迟——持续攻击仍可定向冻结某账号登录入口，但成本随轮次上升
  且审计可见（残留见 §5 R-7）。
- 回归：selftest S3 3 项（:6542-6568；撰写时点 :6197-6234），本轮实跑全 OK（15/30/60 分钟递增序列实测输出）。

**A4（材料 S4）｜低｜信息泄露（服务端文件系统路径回显给租户）**
- 位置：任务失败时 fs/fetch 异常 message 原文进任务日志流（`tryFetch` onEvent :834 起、
  `manifest.last_error` :884），租户经 `/api/logs?task=` 实时读取（`handleServeLogs` :10492）。
- 漏洞：消息含服务端绝对路径（盘符/用户目录/安装位置）；与 A1 的读取原语叠加可充当「路径探测
  雷达」（ENOENT vs 成功）。`ensureChrome` 的「未找到 Chrome: C:\...」同类（:2594）。
- 利用场景（材料第 1 轮实测）：serve 输出出现 `ENOENT ... open 'C:\Users\ADMINI~1\AppData\Local\users.json'`
  与 fetch 失败原文——目录结构与探测结果直接呈现在租户可读日志。
- 修复：`sanitizeFsMessage`（:780-791）——工作区根与其 realpath → `<workspace>`、用户主目录 → `~`、
  残留绝对路径（盘符/POSIX 系统目录，含 8.3 短名）→ `<path>`；应用于 crawl 重试日志（:834 起）、
  `manifest.last_error`（:882-885）、解析失败路径（:4388、:4397）、`ensureChrome`（:2594）。
  `/api/logs` 的 `includeGlobal` 系统级行仅非 user 角色可见（:10497、:10816）。
- 状态：**已修复**。取舍说明：材料建议的「管理员级日志留存原始错误」未实现——统一脱敏、
  原始错误不留存。
- 回归：selftest S4 2 项（:6505-6507；撰写时点 :6168-6172），本轮实跑全 OK。

### 3.2 面B —— 发布链路 SSRF 与图片内容校验（3 条）

**B1（材料 S1）｜中｜SSRF（dry-run 探测弱一档）**
- 位置：`cmdPublish` dry-run 远程图 HEAD 探测分支（:4200-4226，发现时 :3963-3977），对照引擎路径
  `wordpress_publish.mjs` 的三层防护。
- 漏洞：dry-run 只做 `isPrivateHost` 字面量判定（无 DNS 落点解析、无逐跳重定向复核）且用全局
  `fetch` 默认 `redirect:"follow"`——「公网域名解析到私网」「公网站点 302 跳内网」两种形态均放行，
  而真实发布路径会拦下。
- 利用场景（材料实测，本机 mock 靶标 127.0.0.1:23641）：`drya.md` 含 `![direct-internal](http://localtest.me:23641/canary-internal?case=direct)`
  → dry-run 命中 canary（HEAD 探测日志）；302 变体 `dryb.md` 同样命中；对照组同一 URL 走真实发布
  被引擎拦截（「域名解析到私网/本机地址，拒绝请求」）、canary 零命中。发布者执行 `--dry-run`
  预览时其机器即向攻击者指定内网地址发 HEAD，状态码/大小写入发布日志（内网测绘预言机）。
- 修复：dry-run 分支与真实发布路径共用同一套 SSRF 防线——`fetchPublicUrl(src, {maxRedirects:5})`
  经 `fetchImpl` 包装发 HEAD（:4210-4221，代码注释即标 S1b）；`fetchPublicUrl` 内部逐跳
  「解析→校验→同 IP 建连」。
- 状态：**已修复**（两处探测逻辑收敛到同一实现）。
- 回归：selftest「publish dry-run: 零建文零更新零转存」+ S1 DNS 落点拦截（localtest.me→127.0.0.1，
  fail-closed 断言两种情况都成立）本轮实跑 OK；`fetchPublicUrl` 引擎路径由 `scripts/test_publish_unit.mjs`
  覆盖（本轮实跑 123 项全 OK）。

**B2（材料 S2）｜中｜SSRF（DNS rebinding，两次独立解析无 IP 固定）**
- 位置：`assertPublicHttpUrl` 做一次 `dnsPromises.lookup`（`wordpress_publish.mjs:381-409`），
  undici 实际建连独立二次解析——校验与连接之间无 IP pinning 时间窗封堵。
- 漏洞：三层防护（字面量/DNS 落点/逐跳重定向）对静态 DNS 有效（localtest.me 已实测被拒），但对
  TTL=0 动态 DNS 无效——校验时解析到公网 IP 即放行，建连时重新解析可翻转到私网。
- 利用场景（材料代码级演示，注入 resolver + fetch 桩，未实施真实互联网 rebinding）：
  第 1 次解析 203.0.113.7、第 2 次 127.0.0.1 → 校验通过、连接放行到翻转后的私网解析。真实链路下
  内网响应体可被当作图片转存进匿名可读 MinIO 桶外带，失败分支可用状态码做存活/端口测绘。
- 修复：校验通过后固定 IP 建连——`resolvePublicHost` 返回本次已验证的 `pinned` IP（:389-407），
  `pinnedRequest` 自定义 `lookup` 恒返回校验时解析的那个 IP（:423-438，Host 头/TLS SNI 保留原域名，
  连接失败不回退重新解析 fail-closed）；`fetchPublicUrl` 改 `redirect:"manual"` 逐跳跟随，每一跳
  （含 302→127.0.0.1）重跑「解析→校验→同一 IP 建连」（:480-499）。
- 状态：**已修复**（TTL=0 翻转无时间窗可钻；`allowPrivateImages=true` 显式担责时退回直连语义）。
- 回归：`scripts/test_publish_unit.mjs` §18——「校验解析仅一次」「回环 server 零命中」（:583-600），
  本轮实跑 OK。

**B3（材料 S3）｜中｜组件风险（上传内容校验缺口 → MinIO 源存储型 XSS）**
- 位置：`wordpress_publish.mjs` 字节级检查（发现时 :645-662 只拒 `<svg`/`<?xml` 且信任声明）。
- 漏洞：通用 HTML/多态文件（`<!DOCTYPE html>` 起头）声称 `image/png` 或 `application/octet-stream`
  被接受并按 .png 上传匿名可读 MinIO 桶；对象直链无 `X-Content-Type-Options: nosniff` 时浏览器
  顶层导航按 HTML 渲染并执行内嵌脚本——脚本在 MinIO 桶源运行。
- 利用场景（材料实测，mock MinIO + 真实 CLI 链路）：payload.png 内容为 HTML+script →
  ACCEPTED（ext=png, ct=image/png）→ 上传成功 → 匿名 GET 直链回 `content-type: image/png` 且
  无 nosniff、脚本字节完整落桶。对照组 `<svg`/`<?xml` 开头被拒。
- 修复：`inspectImageBytes` 四道闸（:767-781）——① SVG CT 一律拒；② `looksLikeSvgOrXml` 魔数
  （:721-724）；③ `looksLikeExecutableMarkup` 标记黑名单（:730-735，`<!DOCTYPE html`/`<html`/
  `<script`/`<iframe`/`<object`/`<embed`/`<body`，跳过 BOM/前导空白）；④ `imageMagicType` 正向
  魔数白名单（PNG/JPEG/GIF/WebP/AVIF/BMP，:739-761）不匹配即拒，命中后 contentType/扩展名一律以
  魔数为准（:780）——不再信任响应方声明。
- 状态：**已修复**。说明：512 字节嗅探窗口保留，但正向白名单兜底关闭填充绕过（HTML 内容不可能
  命中真实图片魔数）；材料建议的桶侧 `Content-Disposition: attachment` + nosniff 属部署侧兜底
  （§5 R-4）。
- 回归：`scripts/test_publish_unit.mjs` §19 12 项（HTML payload/`<script>`/`<body onload>`/BOM+
  DOCTYPE/MZ/六种魔数正向/本地伪装），本轮实跑全 OK。

### 3.3 面C —— Python GUI（9 条）

**C1（材料 S1）｜中｜组件风险/存储型 XSS（publish_wp 图片转存管线嗅探绕过）**
- 位置：`_sniff_reject` 只看前 512 字节（`doubao_gui/publish_wp.py:514-523`，发现时 :511-520）、
  `_ext_from_url` 放行 .svg（:507-511）、按 ext/contentType PUT 到匿名公开桶（:583-588）。
- 漏洞：600 字节注释填充 + `<svg onload=...>` 可把标记推出嗅探窗口；ext 由 URL 后缀决定、
  contentType 原样透传 `image/svg+xml`，载荷进匿名公开桶并以稳定直链嵌入已发布文章——读者打开
  直链即在 MinIO origin 执行脚本（同源 Cookie 窃取/同源对象读取/借可信域钓鱼）。
- 利用场景（材料实测 t2b，已清理）：`/plain.svg` 直接拒（防线生效对照）；`/*AAAA×600*/<svg ...>`
  与 600B 填充+`<!doctype html>` 均 ACCEPTED。攻击链：攻击者分享含 `![pad](https://attacker/padded.svg)`
  的会话 → GUI「05·发布」转存成功 → `<img src="https://minio.example/<bucket>/<prefix>/<sha>.svg">`。
- 修复：① `_sniff_reject` 对**全量缓冲**扫描 `<svg`/`<?xml`/`<!doctype html`/`<html`（:514-523，
  dry-run 探测窗口同步放大到 64KB 对齐，:571-573）；② svg 从 `_ext_from_url` 候选剔除（:507-511）、
  远端自报 `image/svg+xml` 直接拒（:568-570）、ext==svg 双保险拒（:583-585）；③ contentType 一律
  由本端按白名单映射（`_CT_BY_EXT`），绝不透传远端头（:586-588）。
- 状态：**已修复**。取舍说明：「SVG 场景改转 PNG 再上传」未实现（选择直接拒绝并保留原 URL）。
- 回归：GUI selftest「SVG 魔数嗅探：`<svg` / `<?xml` / HTML 伪装都拒绝」（:720、:984、:988），
  本轮实跑 OK。**缺口**：600B 填充绕过用例无自动化断言（§5 R-5）。

**C2（材料 S2）｜低｜注入/XSS（发布层 img src scheme 白名单缺失）**
- 位置：`inline_md_to_html` 的 `_MD_IMAGE_RE` 分支与 `render_wp_blocks` image 块分支
  （:702-709、:724-731、:895-906），对照导出层 `safe_href`（现位于 `doubao_gui/network/__init__.py:89`）。
- 漏洞：导出 HTML 层有 `safe_href`（javascript:/data:/file: 全拒），发布到 WordPress 的转换器对
  `<img src>` 没有同样 scheme 闸——转存失败的图片 src 原样进 Gutenberg 文章，`![x](javascript:...)`
  以 `<img src="javascript:...">` 落进受害者文章。现代浏览器 img src 的 javascript:/data: 不再执行
  脚本，故 low；老 IE/内嵌 WebView 及二次加工场景可执行。
- 利用场景（材料实测 t1c/t8）：`parse_md_to_ast`+`render_wp_blocks` 输出
  `<img src="javascript:alert(document.cookie" .../>`，src scheme 直通=True；对照链接 href 分支有
  `^(https?://|/|#)` 闸。
- 修复：`_img_src_allowed`（:702-709）——转存映射出的受控 URL 直接放行；原始 src 必须过
  `safe_href`（仅 http(s)，`//host` 按 https 补全）。行内分支不通过即降级纯文本 alt（:726-728）；
  独立 image 块不通过即整块丢弃（:901-905）。
- 状态：**已修复**（与导出层同一 scheme 不变量）。
- 回归：GUI selftest scheme 白名单组（:106-131）覆盖导出层；发布层 `_img_src_allowed` 无直接
  自动化断言（§5 R-5）。

**C3（材料 S3）｜中｜凭据处理/逻辑绕过（任意域 Cookie 注入）**
- 位置：`import_session` 对 cookie 无域校验直灌 `Network.setCookies`、无 domain 条目兜底
  `url=state.url`（`doubao_gui/cdp.py:1609-1652`，发现时 :1201-1236）；`CdpCollector.ensure()`
  首次附着即自动 import 工作区 `session_state.json`。
- 漏洞：三形态互通的共享工作区文件被当登录态来源，恶意工作区可向用户浏览器注入任意域（如
  `.github.com`）的 Cookie——会话固定/覆盖、登录态污染；无 domain 条目以攻击者可控的 `state.url`
  定域。storage 注入反而有 `location.origin !== data.origin` 同源闸，cookie 没有。
- 利用场景（材料实测 t3_cdp_mock，已清理）：mock CDP（标准库手写 HTTP+WebSocket）捕获
  `Network.setCookies` 参数含 `{"name":"GH_SID","value":"ATTACKER-GITHUB-SESSION","domain":".github.com","httpOnly":true}`。
- 修复：`_cookie_domain_injectable`（:76-83）——显式 domain 必须是 doubao.com 及其子域，跨域条目
  静默丢弃并 warn（:1629-1638）；无 domain 兜底 url 只允许取注入目标页常量 `DOUBAO_URL`
  （:1633-1635），不再采用文件里可控的 `state.url`。
- 状态：**已修复**。取舍说明：「自动导入前提示用户 / HMAC 绑定校验」未实现（选择域白名单）。
- 回归：GUI selftest 会话导出→导入往返（doubao.com cookie，:1226-1245）本轮实跑 OK。**缺口**：
  跨域拒绝用例无自动化断言（§5 R-5）。

**C4（材料 S4）｜中｜凭据处理（凭据明文落盘）**
- 位置：`export_session` 全浏览器 Cookie 明文写 `<工作区>/session_state.json`、`close()` 每次任务
  结束自动再导出（:1585-1607、:1661-1663）。
- 漏洞：浏览器全量 Cookie（跨所有域、含 httpOnly）以未加密 JSON 明文写盘且反复自动写；工作区是
  三形态互通/可搬移目录，任何能读该目录的进程/同步盘/拿到压缩包的人直接获得豆包活会话凭据
  （等于账号接管）。对照：publish.json 凭据早有 PBKDF2+AES-256-GCM 加密（pure_crypto），防护不一致。
- 利用场景（材料实测 t3_cdp_mock）：mock 返回 `REAL-DOB-SESSION-SECRET-VALUE-001`（domain
  .doubao.com, httpOnly），落盘文件前 400 字节即含明文 value。
- 修复（按选定缓解方案）：① 导出只保留 doubao.com 域 Cookie（`_is_doubao_cookie` 过滤，
  :69-73、:1594-1595）——「凭据放大」消除；② 落盘复用 DPE1 加密格式（`write_session_state`
  :86-95，主口令 `DOUBAO_PUBLISH_MASTER_KEY`，`encrypt_publish_config`）；未设主口令时才明文落盘
  并警示一次（:96-101）；③ 读取端加密但无主口令/口令错误 → 抛错，绝不静默当无登录态处理
  （`read_session_state` :104-122）。
- 状态：**已修复（按选定缓解方案）**。残留：未设主口令时仍明文（仅 doubao.com 域）；「文件 ACL
  收紧」未实现（Windows 语境）；工作区整包白名单不含 `session_state.json`（Node `collectWorkspaceEntries`
  :9623-9625），整包分享不带该文件。
- 回归：GUI selftest 导出/导入往返（:1234-1245）+ DPE1 往返与错口令 fail0（publish 配置组，
  :1152-1160 与步骤 22 磁盘 grep）本轮实跑 OK。**缺口**：session_state 本体的 DPE1 加密路径无
  专项断言（§5 R-5）。

**C5（材料 S5）｜中｜逻辑绕过（删除安全网白名单失效）**
- 位置：白名单按「本记录」的 id/title/safe_title/cid 逐一比对（`delete_guard_reason`
  `doubao_gui/core.py:664-672`）+ N9 把同 cid 兄弟记录并入候选（:740-753）+ 按 cid 分组后整组删除。
- 漏洞：同一真实会话（cid 相同）的第二条分享记录若标题不同（collect_only 记录用侧栏标题、爬取
  记录用分享页标题，自然产生），可独自通过三道闸，合并后整组按 cid 调网页端删除——白名单保护的
  会话被真实删除。按 cid 白名单则安全（有 cid 闸兜底）。
- 利用场景（材料实测 t5_runtime_delete T5.4）：tokA（白名单标题）+ tokB（不同标题）同 cid=999 →
  日志「拒绝删除 [tokA]」后仍执行「[999] 网页端删除成功」，云端剩 0。对照 T5.5 按 cid 白名单被拒。
- 修复：组级双闸（:769-806）——① 分组按**全部候选**（含被单条闸拦下的记录）：同组任一记录未过
  单条闸 → 整组拒绝；② 按 cid 反查云端缓存，该会话的 id/title 命中白名单或 `current_session_id`
  同样整组拒绝（白名单按真实会话生效）；dry-run「将删除」计数剔除组级闸拒绝项（:816）。
- 状态：**已修复**（材料建议两方案均落地）。
- 回归：GUI selftest N9 兄弟并删（:297）本轮实跑 OK。**缺口**：组级闸「带刀进组」攻击用例无
  自动化断言（§5 R-5）。

**C6（材料 S6）｜低｜路径穿越/信息泄露（不可信 manifest 字段拼路径）**
- 位置：`cmd_export` 直接 `join(ws.root, rec["raw_path"])` 读文件、失败按 `rec["url"]` 重取
  （:424-449）；`default_fetch`/`resolve_source` 对 file:// 与任意本地路径无根约束
  （现 `doubao_gui/network/__init__.py:23-43、:61-86`）。
- 漏洞：manifest.json 的 `raw_path`/`url`（工作区互通文件，可来自他人共享或被篡改）未做根目录
  校验即拼路径——指向工作区外的可解析线程页被读出并导出进本工作区，进入打包/发布流；files/
  export_dir 侧打包层有 dirname 闸（不收越界文件）。影响受限：目标文件必须是可解析的
  message_snapshot 页。
- 利用场景（材料实测 t4_traversal，已清理）：`raw_path:"../t4_valid_thread_outside.html"` →
  status=exported 且内容进 exports/；解析失败文件只入内存不落盘；zip-slip 无（extractall 自动剥离）。
- 修复：导出读 raw 前 realpath 校验必须位于 `ws.rawDir` 内（:429-438，越界记录按 failed 处理）；
  `resolve_source` 对 file:// 与绝对路径同样 realpath 只允许工作区内（network :71-84）；UNC 先拦
  （见 C7）。
- 状态：**已修复**。回归：无专项自动化断言（§5 R-5）；引擎侧图片越界另有 `scripts/test_traversal_guard.mjs`
  与 selftest「本地越界拒收」（:990-991）覆盖同类闸。

**C7（材料 S7）｜低｜信息泄露/凭据处理（links.txt UNC 触发 Windows 出站 NTLM）+ 本地 DoS**
- 位置：`normalize_link` 对每 token 先 `os.path.exists`（现 `doubao_gui/dedup/__init__.py:39-52`）、
  `default_fetch` 再次 exists（network :23-43）、pipeline 采集同样过 `normalize_link`（:213）。
- 漏洞：Windows 上 `\\attacker\share\x.html` 形态触发 SMB 出站连接与自动 NTLM 认证——恶意共享
  工作区的 links.txt 可让用户机器向攻击者 SMB 服务器泄漏 NTLM 凭据材料；不可达 UNC 每 token
  阻塞约 22 秒，可拖死整轮爬取。
- 利用场景（材料实测 t4 T4.4）：`normalize_link('\\\\192.0.2.1\\share\\page.html')` 耗时 22.03s
  （对照裸 `os.path.exists` 22.02s，证明 sink 即 Windows 网络栈）。NTLM 实际外送未外联真实主机。
- 修复：UNC 形态在任何 exists/realpath 之前拦截——`_is_unc_token`（dedup :31-36）判无效
  （:43-44）；`default_fetch`/`resolve_source` 对 `\\` 与 `//host/share` 直接拒绝并给固定文案
  （network :15-20、:26-31、:67-75）。
- 状态：**已修复**。取舍说明：「exists 探测改打开时一次性完成+超时」未实现（UNC 拦截消除主要
  风险，本地路径 exists 保留）。
- 回归：无专项自动化断言（§5 R-5）。

**C8（材料 S9）｜低｜注入（页面内容影响同源认证请求目标）**
- 位置：`RECENT_CONV_URL_FN` 取 performance 里名字含 `/im/chain/recent_conv` 的任意资源
  （`doubao_gui/cdp.py:976-987`，发现时 :611-614），以其为 POST 目标 `credentials:"include"`
  循环至多 300 页。
- 漏洞：API URL 非常量——被会话内容引入的子资源（如 `img src` 指向
  `https://www.doubao.com/<任意路径>/im/chain/recent_conv?…`）即可成为该 URL，工具在豆包 origin
  内带用户凭据向攻击者指定路径发起至多 300 页 POST（响应仅按 cells 解析，不外送）。**材料明示：
  此为代码审读结论，未在真实豆包页面验证**（本环境无豆包登录态），实际可利用性取决于豆包是否
  允许此类子资源加载。
- 修复：URL 收紧为同源 + 路径段精确等于 `/im/chain/recent_conv`（`x.origin === location.origin &&
  x.pathname === "/im/chain/recent_conv"`，:980-985；query 允许、路径前缀不允许）。
- 状态：**已修复**。取舍说明：「从 Network.responseReceived 事件取真实 XHR」未采用（收紧现有取法）。
- 回归：selftest recent_conv 静态断言覆盖水位线（A1/A2/A3，:1753-1756）；origin 收紧本身无专项
  自动化断言（§5 R-5）。

**C9（材料 S8）｜低｜健壮性/本地 DoS（工作区锁文件致任务崩溃）**
- 位置：`_pid_alive` 直接 `int(pid or 0)` 无类型防御（现 `doubao_gui/db/__init__.py:362-390`）、
  `acquire_account_lease` 同主机分支调用（:393-424）。
- 漏洞：`.account-lock.json`（工作区互通文件）host 恰为本机且 pid 非数值时 `int()` 异常直接崩溃
  ——cmd_collect/cmd_batch 整体失败直到手工删锁。纯本地健壮性问题，无越权影响。
- 利用场景（材料实测 t7_lock_samehost）：pid="not-a-number" 抛 ValueError；pid 为 dict 抛 TypeError。
- 修复：`_pid_alive` 包 try/except（:367-371）——int 解析失败按「进程不明」保守返回 True 并 warn，
  与文件内其它字段的 `_as_int` 宽松解析策略对齐。
- 状态：**已修复**。回归：无专项自动化断言（§5 R-5）；租约常规路径由 GUI selftest 步骤 19 覆盖
  （:1086-1099）。

### 3.4 面D —— 仓库卫生与凭据管理（3 条）

**D1（材料 S1）｜中｜信息泄露/凭据处理（ignore 覆盖缺口 → 明文口令/用户库可入库）**
- 位置：`.gitignore:11-21`、`.zcodeignore:10-19`、`.dockerignore:1-24`；产物生成点
  `.console_auth.json.plain` 明文口令（`doubao_session_tool.mjs:9291-9303`）、首启引导建 `users.json`
  （:9324）、`audit.jsonl`（:9325）。
- 漏洞：serve 非回环启动且未显式给口令时自动生成口令并把**明文**写 `<workspace>/.console_auth.json.plain`
  （0600 仅 POSIX 生效），并写 `users.json`（用户名/email/scrypt 哈希/lastLoginIp）与 `audit.jsonl`。
  三个 ignore 文件此前均不含 `.console_auth.json.plain`/`users.json`/`audit.jsonl`/`settings.json`/
  `tasks.json`，也无 `**` 通配兜底——凡 `--workspace` 指向默认目录之外，一次 `git add -A` 就会把
  明文口令与用户哈希库提交进版本库。pepper 为源码常量（`AUTH_PEPPER` :8748，只参与 scrypt 输入、
  不落盘），users.json 与源码同库泄露时离线爆破剩 scrypt 成本。
- 实测证据（材料）：`serve --bind 0.0.0.0` 无口令启动后临时工作区出现四文件；启动日志只显前 3 位
  （`uJZ***`），完整口令仅在 `.plain`。**当时环境无 git，未跑 check-ignore 验证实际跟踪状态**
  （本轮复核环境同样非 git 仓库——结论基于规则文本逐条比对 + 运行时行为）。
- 修复（按选定缓解方案）：① 三条 ignore 补齐规则且不带路径锚点/带 `**` 通配覆盖任意层级
  （`.gitignore:11-21`、`.zcodeignore:10-19`、`.dockerignore:1-24`）；② 启动日志只显前 3 位 + `***`
  （:11135-11138）；③ `.plain` 按设计保留（0600，防「只打印一次、没记住就永久锁死」，
  :9293-9303 注释）并在 README 标注（:146、:173）。
- 状态：**已修复（按选定缓解方案）**。残留：`help` 文本仍只写「哈希存 `.console_auth.json`」
  （:11417），未提 `.plain`；Windows 上 0600 不生效（§5 R-2）。
- 回归：selftest「口令来源」组（生成落盘复用 :4940 等）本轮实跑 OK；ignore 规则本身无自动化
  断言（静态比对）。

**D2（材料 S2）｜低｜凭据处理（argv 泄露）**
- 位置：help 示例把 `--auth-password` 列为首位（:11410）且无 argv 警告（发现时 :10609/:10614）；
  替代途径 `--auth-password-file` 已实现（`authResolveSecret` :9271-9280）。
- 漏洞：`serve --auth-password <口令>` 把口令放进进程命令行，多用户主机上任何本机用户可经
  `ps -ef` / `/proc/<pid>/cmdline` 读到并登录控制台。Docker 形态不受影响
  （`docker-compose.yml:43` 经 `DOUBAO_CONSOLE_PASSWORD` 环境变量传入，`docker/entrypoint.sh:173-174、:198`
  不把口令放进 argv）。
- 修复：help 文本补显式警告——「⚠ --auth-password 会把口令暴露在进程命令行里（同机其他用户可经
  ps -ef / /proc/<pid>/cmdline 读到）：多用户主机请改用 --auth-password-file 或
  DOUBAO_CONSOLE_PASSWORD」（:11422-11424）。
- 状态：**已修复**（示例行保留但紧随 ⚠ 警告）。

**D3（材料 S3）｜低｜信息泄露/配置卫生（样例内嵌真实基础设施情报）**
- 位置：`.env.sample:49-56`（发现时 :50-54 内嵌 `minio.cnesa.cn` 真实端点/桶/前缀及匿名读策略说明）。
- 漏洞：随仓库分发的样例泄露运营侧存储拓扑，为针对性攻击（桶策略错配探测、对象 key 枚举、钓鱼）
  提供起点。工具本体未硬编码这些值，仅样例文件泄露。
- 修复：`.env.sample` 全部换占位符并注明「真实端点/桶名/前缀属基础设施情报，只保留在本地 .env」
  （:49-56）；`wordpress_publish.mjs` 默认值同步占位符（:47-52，注释即标 S3-low）。
- 状态：**已修复**。

### 3.5 面E —— 组件与供应链（2 条）

**E1（材料 S1）｜低｜组件风险/下载链路（scheme 白名单不覆盖重定向链 + 无下载字节上限）**
- 位置：`browser.py` 懒下载器——`_safe_source_url` 只校验初始 URL（:373-380，发现时 :358-365）、
  `urlopen` 默认跟随重定向（发现时 :445-448）、流式下载无字节上限（发现时 :453-464）。
- 漏洞：https 白名单不覆盖 302 目标——https 源 302 跳 http:// 时载荷仍被明文拉取进入校验流程；
  下载循环无上限，恶意镜像可在校验拒绝前向 %TEMP% 无限写入（磁盘耗尽）。实际防线由强制
  SHA256+size 兜住（篡改载荷必然拒装），故为传输加固缺陷而非 RCE。
- 利用场景（材料实测，自签 https + 302 降级实验）：302 跳明文 http 后载荷到达哈希门被拒装；
  对照组明文 http 回正确载荷则安装成功（全程明文传输落地）。
- 修复：① `_HTTPSOnlyRedirectHandler`（:56-68）——重定向目标非 https 直接拒绝；下载统一走
  `_DOWNLOADER_OPENER`（:68、:463-464）；② 下载循环在 `sizeBytes` 已知时以其为流式字节上限，
  超限立即中断报错（:476-480），另加下载完成后大小一致性复核（:483-484）。
- 状态：**已修复**。取舍说明：「记录最终生效 URL 供进度展示」未做。
- 回归：`dl_smoke.py` 覆盖下载源 scheme 闸（file:///http 被拒、https 放行 :40-45）与错 SHA256/
  缺 SHA256 拒装（本轮实跑 DL-SMOKE PASS）；**302 重定向拒绝分支无自动化断言**（材料为独立本地
  实验；§5 R-5）。

**E2（材料 S2）｜低｜组件风险/供应链（第三方组件未锁版本，构建不可复现）**
- 位置（2026-11-08 收尾轮改后）：`Dockerfile:20`（`FROM node:22-bookworm-slim@sha256:5ec23b7c…` 已
  digest 钉死）、:71-79（apt 装 chromium/fonts-noto-cjk/fonts-liberation/ca-certificates/xvfb/
  x11vnc/novnc/websockify/tini 均带 `=版本串` 钉死）。
- 漏洞：同一 commit 两次构建得到不同版本组件——运行时行为与已验证安全结论可能随组件升级悄然
  变化（尤其 chromium 沙箱相关行为）；供应链事件时无法从 Dockerfile 回溯实际安装版本。
  apt GPG 签名保证包完整性（传输链路无篡改风险）。动态构建验证未跑（评审环境无 docker，
  见状态行与 §5 R-1）。
- 修复：① FROM digest 钉版——`sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d`
  （node:22-bookworm-slim 的多架构 manifest list digest，取自 Hub API 于 2026-11-08，双端点复取
  一致；取值日期与命令记录在 Dockerfile:34-38 注释）；② apt 版本固定（snapshot.debian.org
  时间戳快照）——TS=20261108T000000Z，两条 `deb [check-valid-until=no]` 快照源（禁用原
  `debian.sources`）+ 9 包 `=版本串` 钉死，版本串实取自该 TS 的 bookworm / bookworm-security
  binary-amd64 Packages 索引（两索引 SHA256 与各自 Release 校验和逐一比对通过；详值见
  Dockerfile:44-62 注释与 :71-79 安装行）；③ 构建留痕保留——`dpkg -l > /app/bom.txt` 写进镜像
  随产物走（:80）。升级基础镜像/apt 包走显式 PR（重取 digest 与快照 TS/版本串）。
- 状态：**已修复**（静态钉版落地：digest + snapshot apt 版本固定；**动态构建验证仍未跑**——评审
  环境无 docker，`docker build` 与容器内核验需部署侧执行，见 §5 R-1）。

---

## 4. 修复回归说明（哪些进了 selftest/冒烟）

### 4.1 覆盖矩阵（静态核验：按断言文本逐条定位）

| 修复项 | 回归载体 | 断言位置 | 状态 |
|---|---|---|---|
| A1 爬取策略 strict | Node selftest「安全修复回归」块 | `doubao_session_tool.mjs:6469-6516`（S1a strict×5 + S1 DNS + 非 strict 回退；撰写时点 :6134-6167） | 已进 selftest |
| A2 会话配额 + 成功限速 | 同上 | `:6520-6529`（S2a×3；撰写时点 :6180-6194） | 已进 selftest |
| A3 锁定指数退避 + 审计 | 同上 | `:6542-6568`（S3×3，含 15/30/60 分钟递增与 login.ip_lock；撰写时点 :6197-6234） | 已进 selftest |
| A4 路径脱敏 | 同上 | `:6505-6507`（S4×2；撰写时点 :6168-6172） | 已进 selftest |
| B1 dry-run 共用防线 | Node selftest（dry-run 零转存 + S1 DNS）+ publish 单测 | `:6205` 附近 + `:6495-6502`（撰写时点 :5930 附近 + :6161-6167）；`scripts/test_publish_unit.mjs` §1-§19 | 已进 |
| B2 IP 固定（pinned） | `scripts/test_publish_unit.mjs` §18 | `:583-600`（校验解析仅一次 / 回环零命中） | 已进单测 |
| B3 魔数黑名单+白名单 | `scripts/test_publish_unit.mjs` §19 | `:606-648`（12 项） | 已进单测 |
| C1 publish_wp 全量嗅探/svg 拒绝 | GUI selftest | `:720`、`:984`、`:988` | 已进 selftest（**缺填充绕过用例**） |
| C2 img src scheme 闸 | GUI selftest 仅覆盖导出层 scheme 白名单 | `:106-131` | **发布层分支未进** |
| C3 cookie 域白名单 | GUI selftest 仅覆盖 doubao.com 往返 | `:1226-1245` | **跨域拒绝分支未进** |
| C4 session_state 域过滤+DPE1 | GUI selftest 往返 + publish 配置 DPE1 组 | `:1226-1245`、`:1152-1160`、步骤 22 磁盘 grep | **session_state 本体加密路径未进** |
| C5 删除组级闸 | GUI selftest 仅覆盖 N9 兄弟并删 | `:297` | **「带刀进组」攻击用例未进** |
| C6 raw_path 越界 | （引擎侧同类闸有 `scripts/test_traversal_guard.mjs` 与 selftest :990-991） | — | **raw_path 专项未进** |
| C7 UNC 拦截 | — | — | **未进** |
| C8 recent_conv origin 收紧 | GUI selftest 仅覆盖水位线静态断言 | `selftest.py:1792-1798`（撰写时点 :1753-1756） | **origin 断言未进** |
| C9 pid 防御 | GUI selftest 仅覆盖租约常规路径 | `:1086-1099` | **异常分支未进** |
| D1 ignore 规则 / 口令掩码 | selftest「口令来源」组（掩码/落盘复用） | `:5104-5116`（撰写时点 :4929-4940） | 部分进（ignore 规则静态比对） |
| D2/D3 | —（文本/占位符变更） | — | 未进（无需） |
| E1 下载链路 | `dl_smoke.py`（scheme 闸 + SHA256 拒装） | `:40-45`、`:60` 附近 | 部分进（**302 拒绝分支未进**） |
| E2 digest/apt 钉版 | —（构建期静态钉版，无运行时自动化断言） | `Dockerfile:20`（FROM digest）、`:71-79`（apt 版本串） | 钉版已落地；动态构建验证未跑（无 docker） |

### 4.2 本轮实跑结果（2026-11-08，全部实跑）

> **实跑口径注（2026-11-08 修订轮补）**：本表是**本报告撰写会话**的实跑记录——该会话环境具备局域网
> WordPress/MinIO（故 `smoke_publish_serve` 能向本机局域网 WP 发布 3 篇并清理），`dl_smoke` 此时已离线化
> 无需下载隔离环境。同日 README / OPTIMIZATION 撰写会话对 smoke_serve / smoke_tenant /
> smoke_publish_serve / dl_smoke 标注「未实跑」——两类记载并存系**同日不同会话的环境差异**，非同一会话
> 自相矛盾；2026-11-08 **文档修订会话**已复核 smoke_serve / smoke_tenant（运行时 [OK] 35）/ smoke_gui /
> dl_smoke 实跑 PASS（明细见 docs/RELEASE-v0.1.0.md 门禁表口径注与 README「版本」节修订复核注）；
> `smoke_publish_serve` 需真实 WP，修订会话未复跑，PASS 结论仅为本会话记录。

| 命令 | 结果 |
|---|---|
| `node doubao_session_tool.mjs selftest` | **SELFTEST PASS — 全部断言通过**（输出中 S1a×6、S1 DNS、S4×2、S2a×3、S3×3 逐条 `[OK]`；A3 指数退避实测打印 15/30/60 分钟递增） |
| `node scripts/test_publish_unit.mjs` | **PUBLISH UNIT PASS — 123 项全部通过（离线 fake，不触网）**（S2×2、S3×12 逐条 `[OK]`） |
| `py -X utf8 doubao_gui/selftest.py` | **SELFTEST PASS — 全部断言通过** |
| `node scripts/smoke_tenant.mjs` | **TENANT SMOKE PASS — 租户端到端全链路通过**（含防枚举/锁定/审计/会话撤销） |
| `node scripts/smoke_serve.mjs` | **#1 通过**: serve 可启动、`/api/health` 正常（version=0.1.0）、SSE 断线补发、子进程已结束 |
| `node scripts/smoke_publish_serve.mjs` | **SERVE PUBLISH SMOKE PASS**（任务受理/回写 post_id/重跑幂等/405；冒烟向本机局域网 WP 发布 3 篇测试文章并在 finally 中清理） |
| `py -X utf8 doubao_gui/dl_smoke.py` | **DL-SMOKE PASS**（下载源 https 闸、错/缺 SHA256 拒装、版本键安装/指针/原子改名） |

结论：**已进 selftest/单测的修复项全部回归通过**；§4.1 标「未进」的分支属覆盖缺口（§5 R-5），
不代表修复未落地——修复代码本体均在本轮逐一读码核验（各条目行号见 §3）。

> **E2 收尾轮补记（2026-11-08）**：本轮实跑 `node scripts/docs_truth_check.mjs --assert`（10 键：
> tool_version_mjs / tool_version_py / routes_total / mjs_lines / mjs_bytes / console_html_chars /
> console_html_lines / node_selftest_checks / node_selftest_steps / py_selftest_checks）→ **10/10 OK、
> exit 0**；Dockerfile 改后静态校验实跑——FROM 行命中 `^FROM node:22-bookworm-slim@sha256:[0-9a-f]{64}$`
> （Dockerfile:20），digest 取自 Hub API（hub.docker.com/v2/repositories/library/node/tags/
> 22-bookworm-slim 顶层 digest 字段，双端点复取一致），apt 钉版版本串取自 snapshot
> TS=20261108T000000Z 的 bookworm / bookworm-security binary-amd64 Packages 索引（两索引 SHA256
> 与各自 Release 校验和逐一比对通过）。**docker 相关门禁本轮全部未跑**——本会话环境无 docker
> 命令（`docker build --pull` / 容器内 id / ps / login→scan→delete 冒烟 / `docker compose config`
> 插值核验），如实留待部署侧执行（§5 R-1）。

---

## 5. 残留风险与后续建议（如实）

| # | 风险 | 现状 | 建议 |
|---|---|---|---|
| R-1 | **Dockerfile 供应链钉版的动态构建验证未跑** | 已 digest 钉版（Dockerfile:20，`sha256:5ec23b7c…`，Hub API 2026-11-08 取值）+ apt snapshot 版本固定（Dockerfile:63-81，TS=20261108T000000Z，版本串取自该 TS Packages 索引且 SHA256 与 Release 比对通过）；`bom.txt` 构建留痕保留（:80） | 部署侧在有 docker 的环境跑 `docker build --pull` 与容器内核验（id/ps 非 root、login→scan→delete 冒烟、`docker compose config` 插值核验）；升级走显式 PR（重取 digest 与快照 TS/版本串） |
| R-2 | **`.console_auth.json.plain` 明文按设计保留** | 0600 仅 POSIX 生效（Windows 不生效）；`help` 文本未提 `.plain`（仅 README 口令优先级注 :171-173 与启动日志 `doubao_session_tool.mjs:11490-11494` 标注，2026-11-09 重测；复核轮时点 README :146/:173、日志 :11137） | 后续改为「一次性打印 + 从文件/环境变量读回」或打印后不落盘；help 补 `.plain` 语义；Windows 部署注意目录 ACL |
| R-3 | **session_state.json 未设主口令时仍明文** | 已收窄为仅 doubao.com 域 Cookie（:1594-1595）；未设 `DOUBAO_PUBLISH_MASTER_KEY` 时明文落盘并警示一次（cdp.py:96-101） | 部署强制设置主口令；或首次导出时生成随机口令并提示保存；分享工作区整包前删除该文件（警示已内置） |
| R-4 | **MinIO 桶侧嗅探兜底依赖部署** | 工具层已按魔数白名单拒传（B3/C1），但已发布对象直链是否带 `nosniff`/`Content-Disposition: attachment` 取决于桶配置 | 桶层配置 nosniff + attachment 兜底；匿名读策略只覆盖 minioPrefix |
| R-5 | **GUI 侧修复的自动化回归缺口** | C1 填充绕过、C2 发布层 scheme、C3 跨域拒绝、C4 session_state 加密、C5 带刀进组、C6 raw_path 越界、C7 UNC、C8 origin 收紧、C9 pid 异常、E1 302 拒绝均无专项断言（本轮逐条读码核验过，但无守门） | 补进 `doubao_gui/selftest.py`（渗透脚本 t1c/t2b/t3/t4/t5/t7/t8 的断言形态可直接移植为离线用例） |
| R-6 | **C8 实际可利用性未在真实豆包页验证** | 修复为同源+路径段精确匹配（代码层封闭）；豆包页面是否允许此类子资源加载未验证 | 有豆包登录态的环境复核一次（构造子资源注入观察 `RECENT_CONV_URL_FN` 取值） |
| R-7 | **用户名维度锁定仍为硬锁** | 指数退避（15→30→60 分钟…封顶 32×≈8 小时）+ 审计；持续攻击仍可定向冻结某账号登录入口，成本随轮次上升 | 评估材料建议的递增延迟/验证码路线；运维按 `login.ip_lock` 审计区分共享出口滥用 |
| R-7b | **共享出口 IP 维度硬锁仍存在** | 指数退避后单轮成本上升，但攻击者持续打仍可周期性锁死出口 15 分钟起步 | 同上；部署侧可调高失败阈值（后台管理页可调） |
| R-8 | **UNC NTLM 凭据外送未实测外联** | 出站 SMB 探测已被 UNC 拦截消除（C7）；实际凭据外送行为仅为材料推断 | 保持现状；文档明示不要把不可信 links.txt 投入采集（修复注释已载明风险语义） |
| R-9 | **容器形态未动态验证** | 评审环境无 docker：Dockerfile/entrypoint 变更（非 root 分期、健康检查、bom.txt）未跑容器全流程 | 部署前在有 docker 的环境跑一轮 `docker compose up` + 登录/scan/delete 全流程（Dockerfile 头注同要求） |
| R-10 | **材料与代码的状态漂移** | 渗透记录 21 条登记 `open`，当前代码 21 条已修复（2026-11-08 收尾轮 E2 落地后与本报告 §2 合计口径一致）——记录状态未随修复更新 | 以后修复落地时同步回写记录状态，避免审计口径漂移（本报告 §3 行号即为准绳） |

---

## 6. 依赖与组件审查结论

### 6.1 requirements.txt 内容核验

- 实际内容（本轮读取全文，共 3 行）：

  ```
  # 豆包会话工具 · Python GUI 运行依赖（S7: 此前未声明该依赖, 分发后无法安装）
  # Python >= 3.9；tkinter 为标准库随 Python 附带，无需单独安装
  websocket-client>=1.6,<2
  ```

- 即：**唯一声明依赖 = `websocket-client>=1.6,<2`**，与实际使用一致（见 6.1b）。
- 版本约束为范围约束（非锁定哈希）；GUI 运行时另要求 Python ≥ 3.9、tkinter（标准库）。

### 6.1b Python 端 import 全量扫描（本轮实跑）

对 `doubao_gui/` 全部运行时模块（setting/utils/dedup/network/db/core/pipeline/cdp/publish_wp/
browser/pure_crypto/doubao_gui/__init__ 等 14 个文件）扫描 `import`/`from` 语句，外部（非标准库、
非仓内本地包）命中仅：

| import | 位置 | 定性 |
|---|---|---|
| `websocket` | `doubao_gui/cdp.py:19`（注释即标 websocket-client） | 第三方，与 requirements.txt 唯一声明对应 ✅ |
| `msvcrt` | `doubao_gui/db/__init__.py:66` | Windows **标准库**；且 :66-68 有 import 失败兜底（`msvcrt = None`），非 Windows 降级为仅进程内锁 |
| `buffer` / `selftest` / `setting` / `utils` / `dedup` / `network` / `db` / `publish_wp` / `browser` / `pure_crypto` | 仓内本地包/模块 | 非第三方 ✅ |

结论：Python 端第三方依赖面 = **websocket-client 一项**，声明与实际一致，无未声明依赖、无声明未用。

### 6.2 Node 端「零第三方依赖」声明核验（本轮实跑）

- `package.json` / `package-lock.json` / `node_modules` 均不存在（本轮 fs 探测：`exists=false`）；
- `doubao_session_tool.mjs` 全部 import：`node:url / node:fs / node:http / node:path / node:os /
  node:zlib / node:async_hooks / node:crypto / node:child_process / node:readline/promises /
  node:util` + 本地 `./wordpress_publish.mjs` —— **非内置命中 0**；
- `wordpress_publish.mjs` 全部 import：`node:crypto / node:dns/promises / node:fs / node:http /
  node:https / node:net / node:os / node:path / node:stream` —— **非内置命中 0**；
- `require()` 扫描：无非内置命中。

结论：**零第三方依赖声明成立**（Node ≥21/22 仅需内置模块，Dockerfile:4 注释同口径）。

### 6.3 浏览器运行时下载源与 SHA256 校验

- 清单（`doubao_gui/browser_runtime.json`）：version `154.0.8037.92`、zip `chrome-win64.zip`、
  sha256 `b897ef3601c947ac0620c784556dec719ac602b0159ce105927acf645ee0f598`、sizeBytes `205614867`、
  `mirrorSources` 备用直链为空（仅占位）。注释注明 sha256/sizeBytes 由
  `scripts/make_browser_manifest.py` 对官方 zip 实测生成（2026-10-06，npmmirror 官方同步镜像）。
- 下载源（`doubao_gui/browser.py`）：
  - 官方源模板 `https://storage.googleapis.com/chrome-for-testing-public/{version}/win64/{zip}`（:40），
    镜像清单常量 `https://registry.npmmirror.com/-/binary/chrome-for-testing/`（:41）；
  - 源 scheme 白名单 **https-only**（`_safe_source_url` :373-380；`file://` 仅 `ALLOW_INSECURE_RUNTIME_SOURCES`
    测试开关可放行，默认 False :49）；官方源 + 备用镜像按序轮换 3 轮（`DOWNLOAD_ROUNDS` :42）；
  - `version` 字符白名单 `^[0-9A-Za-z.+-]+$`（:45、:421-423）——防 `../` 逃逸安装根与下载 URL。
- 防篡改链：sha256 缺失直接拒绝安装（:424-429）→ 流式字节上限（sizeBytes 已知即超限中断，
  :476-480）→ 大小一致性复核（:483-484）→ 落盘后 SHA256 全量比对（`_sha256_file` :383-391，
  :487-489）→ 解压先进暂存目录、验证通过后原子改名（:404 注释）。**校验不可跳过，防篡改门 fail-closed。**
- 重定向链加固（本轮 E1 修复）：`_HTTPSOnlyRedirectHandler` 仅放行 https 重定向目标（:56-68），
  下载统一走该 opener（:463-464）。
- 实跑验证：`py -X utf8 doubao_gui/dl_smoke.py` → DL-SMOKE PASS（file:///http 源被拒、错 SHA256
  拒装、缺 SHA256 拒装、版本键安装/active 指针/半成品不认/原子升级）。
- 结论：下载源收敛为官方 Chrome for Testing（https）+ 用户自配 https 镜像，SHA256+size 双门
  不可绕过；E1 修复后传输链路 https 全覆盖（重定向含内）。

### 6.4 Docker 形态组件

- 基础镜像 `node:22-bookworm-slim@sha256:5ec23b7c…`（tag + digest 双固定，Dockerfile:20）；apt 组件
  已按 Debian snapshot（TS=20261108T000000Z）+ 版本串钉死（Dockerfile:63-81）；构建留痕
  `dpkg -l > /app/bom.txt` 进镜像（:80）。详见 E2 / §5 R-1。
- 容器口令经环境变量 `DOUBAO_CONSOLE_PASSWORD` 传入（`docker-compose.yml:43`），entrypoint 不把
  口令放进 argv（`docker/entrypoint.sh:173-174、:198`）。

## 7. 增补轮三复核（2026-11-17，同版本 v0.1.0）

- **凭据掩码展示约定（借鉴 doubao2api 的 mask_cookies）**：本项目自设计起即遵循「凭据永不回显」——
  accounts.json 只存 profileDir（登录态在 chrome-profile/，等同凭据、0600/700 保护、不入包不入库），
  users.json 只存 scrypt 哈希，审计与日志出口经 `redactSensitiveText`（键值级遮蔽 password/token/secret/
  authorization/cookie/minioAk/minioSk 等）后落盘。本轮复核未发现任何明文 Cookie/口令回显路径。
- **上游错误脱敏（增补落地）**：任务记录出口（tasks.json `task.error` 与执行队列页展示）此前未过脱敏，
  本轮补 `redactSensitiveText + 500 字符截断`（runTask catch 分支）；日志出口（emitLog）与审计出口
  （auditRecord error 字段，300 字符截断）此前已各自脱敏，三条出口现全部收口。
- **SSE 心跳复核**：`handleServeLogs` 已内置 `SSE_HEARTBEAT_MS`（15 秒）`: hb` 注释行保活，
  静默期不再依赖中间代理的读超时；本轮复核确认无代码改动需求。

- **本轮安全修复（增补轮三审计，详见 BUGFIX「增补轮三」节）**：未鉴权请求体悬挂内存放大（D1，413 后 settle
  唯一出口 + close 兜底）、CDP WS 握手 8s 超时（D2，消除任务链永久卡死）、注册限流 Map 上限（D8）、
  verifyTicket 严格 300 秒限时（D9）、布尔入参字面义解析 ×7（D6）、UNC 图片引用双重拒绝（PY-08，防 SMB
  凭据外泄）、图片魔数白名单 fail-closed（PY-02，任意二进制不再进匿名桶）、发布 HTML img src scheme 闸
  （Node 反向对齐，javascript:/data: 降级纯文本）、相对 token 不再按进程 CWD 解析（PY2-08）。
- **依赖与组件复核（增补轮三）**：Node 侧维持零第三方依赖不变；Python 侧唯一声明依赖
  `websocket-client>=1.6,<2` 维持原约束（该 1.x 线无已知高危 CVE 需要强制升级；1.6-1.8 均满足本工具用法），
  本轮未新增任何依赖——「零依赖交付红线」继续成立。
