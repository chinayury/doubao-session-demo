# DEPLOY-v0.1.0.md —— 环境部署教程（v0.1.0）

> 成文日期 **2026-11-08**。所有命令与默认值均核实自代码：`doubao_session_tool.mjs`（TOOL_VERSION 见 `:55`，行号引用尽量给分文件源码 `src/`）、
> `doubao_gui/setting.py:34`、`docker-compose.yml`、`.env.sample`、`docker/entrypoint.sh`、`Dockerfile`、
> `scripts/build_exe.bat`、`doubao_gui/DoubaoSessionTool.spec`。版本号全文统一 **v0.1.0**
> （Node/Python 两端 `TOOL_VERSION` 一致，实测 `node scripts/docs_truth_check.mjs` → `tool_version_mjs: 0.1.0 / tool_version_py: 0.1.0`）。
> 快速开始命令与 [README.md](../README.md)「快速开始」逐条一致。标注「实测」的输出为 2026-11-08 在 Windows 上实际运行结果。

---

## 1. 本机 CLI（Node 单文件版）

### 1.1 环境要求

- **Node.js ≥ 21**。工具零第三方依赖：真实网页模式的 CDP 客户端直接使用 Node 内置全局
  `WebSocket`（`src/130-cdp.mjs:45`「极简 CDP 客户端（Node 内置 WebSocket，零依赖）」、`:63` `new WebSocket(info.webSocketDebuggerUrl)`）；
  控制台本身只用 `node:http` / `node:url`（`src/200-serve-state.mjs:2`），SSE 日志通道是原生
  `text/event-stream`（`src/230-serve-helpers.mjs:466`），浏览器侧用内置 `EventSource`
  （`doubao_session_tool.mjs:8690-8691`「控制台的实时日志走 EventSource」）—— 全程没有任何 npm 包。
  Dockerfile 头注同口径：「工具是零依赖单文件 ESM，只需 Node ≥21（内置全局 WebSocket）」（`Dockerfile:4`）。
  验证：`node -v`（输出 `v21.x` 以上即可；本机实测 `v24.21.0`；Docker 镜像用 `node:22-bookworm-slim`，`Dockerfile:19`）。
- 无需 `npm install`。工作目录即仓库根（`doubao_session_tool.mjs` 所在目录）；全局参数
  `--workspace <目录>` 可把工作区指到别处（usage 见 `doubao_session_tool.mjs:11471`）。

### 1.2 离线演示三连（不碰网络，先验证工具本身）

```bat
node doubao_session_tool.mjs selftest                  :: 端到端自测（临时目录 + 全量断言）
node doubao_session_tool.mjs init                      :: 生成示例数据
node doubao_session_tool.mjs run --auto                :: 全自动（mock 采集 + 模拟云端删除）
```

- `selftest` 实测输出 `SELFTEST PASS — 全部断言通过`（撰写轮运行时 `[OK]` 357 项 / `[FAIL]` 0；
  2026-11-09 收尾轮复跑 **369 项 / 0 FAIL**；源码静态计数撰写轮 339 处 `check(`、收尾轮 351 处，
  口径见 `node scripts/docs_truth_check.mjs`，静态计数 ≠ 运行数，循环展开会差）。
- `init` 实测：注入 4 个模拟会话样例页 + `links.txt / cloud_sessions.json / manifest.json`，并打 WARN 提醒「请勿把样例数据误当真实会话」。
- `run --auto` 实测跑完六步流水线（采集→爬取→导出→验证→删除→报告）；**删除只作用于模拟云端
  （`cloud_sessions.json`），本地 `exports/` 归档永不触碰**。

### 1.3 起本地控制台

```bat
node doubao_session_tool.mjs serve
```

**默认端口是 8787**（`SERVE_DEFAULT_PORT = 8787`，`src/200-serve-state.mjs:84`；命令参数默认值同为该常量，
`src/250-cmd-serve.mjs:1`；传入非法端口时回退 8787 并告警——实测 `serve --port abc` 输出
`[WARN] [serve] 端口 "abc" 无效，回退默认 8787`，代码 `doubao_session_tool.mjs:11034-11035`）。
注意：**8788 只出现在 Docker 部署**——compose command 显式 `--port 8788`（`docker-compose.yml:100`）、
镜像 CMD 同值（`Dockerfile:94`）、健康检查也打 8788（`Dockerfile:88`）。

预期输出（实测，Windows，工作区路径以 `<当前目录>` 代指）：

```text
[INFO] [serve] 爬取目标白名单: doubao.com, www.doubao.com（file:// 与本地路径已禁用；CLI 单机模式不受影响）
[INFO] [serve] 本地 Web 控制台已启动: http://127.0.0.1:8787 （监听 127.0.0.1，仅本机可访问）
[INFO] [serve] 访问控制: 未启用鉴权 · 允许的 Host: 127.0.0.1 / localhost
[INFO] [serve] 注册表根目录: <当前目录>
[INFO] [serve]   账号 default（默认账号）: 工作区 <当前目录> · CDP 9222
[INFO] [serve] 并发: 账号级并行、同账号串行，全局最多 4 个任务同时执行（--max-concurrent 可调）。
[INFO] [serve] 危险操作（真实全自动 / live 删除 / 清空重置）前后端都要求键入 DELETE。
```

- 仅绑定回环（默认 `SERVE_HOST = "127.0.0.1"`，`src/200-serve-state.mjs:82`）→ **无需口令**，本机零配置；
  浏览器访问 `http://127.0.0.1:8787`。默认账号工作区即 `<root>` 自身，注册表文件 `accounts.json` 惰性生成
  （不做账号操作不落盘，`src/75-registry.mjs:41-49`）。
- 常用参数：`--port <p>` · `--max-concurrent <n>`（默认 4，`src/200-serve-state.mjs:166`）· `--no-open`（不自动开浏览器）
  · `--workspace <目录>` · `--account <id>` · `--crawl-allow-host <域名>`（扩展爬取白名单，`doubao_session_tool.mjs:11428-11430`）。
- 自检：`curl http://127.0.0.1:8787/api/health` → 实测
  `{"ok":true,"tool":"doubao_session_tool","version":"0.1.0","authRequired":false}`（HTTP 200；
  免鉴权端点，`src/220-auth.mjs:303-306`）。
- 端口被占时的行为：若占用者就是本工具的控制台（`/api/health` 能对上 `tool` 名），提示「已在运行」并直接打开浏览器；
  否则报错并建议换端口（`src/250-cmd-serve.mjs:120-141`）。

### 1.4 放开到内网（必须上口令）

```bat
node doubao_session_tool.mjs serve --bind 0.0.0.0 --allow-host 192.168.1.10 --auth-password "你的口令"
```

- 非回环监听**强制启用口令鉴权**（`serveAuthPlan`，`src/200-serve-state.mjs:119-133`）：不给口令就拒绝启动
  （退出码 2）并给补救提示；只有显式 `--insecure-no-auth` 才能放弃（危险，日志醒目告警，`src/250-cmd-serve.mjs:76-78`）。
- 口令解析优先级（`authResolveSecret`，`src/220-auth.mjs:548-568`）：
  `--auth-password` > 环境变量 `DOUBAO_CONSOLE_PASSWORD` > `--auth-password-file <路径>` > 已保存哈希 > 自动随机生成。
- 自动生成时（实测输出，工作区以 `<workspace>` 代指）：

```text
[INFO] [serve] 控制台口令来源: 自动生成并已保存到 <workspace>/.console_auth.json.plain（600）
[WARN] [serve] 控制台口令（仅本次启动生成一次）: tmK*** —— 完整口令见 <workspace>/.console_auth.json.plain（权限 600）
[WARN] [serve] 已放开监听且未提供口令 → 已自动上锁并生成口令；如需固定口令请设置 --auth-password / DOUBAO_CONSOLE_PASSWORD
[INFO] [serve] 租户模式首次引导: 已创建管理员 admin（绑定账号 default，口令与控制台口令一致）
```

  **日志只显前 3 位 + `***`**（`src/250-cmd-serve.mjs:70-74`），完整口令落
  `<workspace>/.console_auth.json.plain`（0600，`src/220-auth.mjs:584-591`），哈希落
  `.console_auth.json`（0600 原子写，`:592-597`，重启沿用同一口令）。首次引导同时创建管理员 `admin`
  （`src/250-cmd-serve.mjs:80-88`），日志会提醒「请登录后立即更换」。
- `--allow-host` 声明允许的 Host（逗号分隔、可重复，`doubao_session_tool.mjs:11425`）；不声明则只有被绑定的
  IP 能访问。默认允许列表只有回环（`src/200-serve-state.mjs:81-83`），`--bind` 时才把绑定地址与声明并入
  （`src/250-cmd-serve.mjs:13-19`）。
- ⚠ `--auth-password` 会把口令暴露在进程命令行里（同机其他用户可读，`doubao_session_tool.mjs:11422-11424`）：
  多用户主机请改用 `--auth-password-file` 或环境变量 `DOUBAO_CONSOLE_PASSWORD`。
- `--trust-proxy`：仅当上游只有可信反向代理（防火墙只放行反代连后端）时才开（`doubao_session_tool.mjs:11426`）。

---

## 2. Python GUI 单机版

### 2.1 直接运行（有 Python 的机器）

```bat
py -X utf8 doubao_gui/doubao_gui.py
:: 或双击 doubao_gui\run.vbs（pyw 启动，无黑框）；run.bat 是备用启动器
```

- 环境要求：**Python ≥ 3.9**（`requirements.txt:2`），唯一第三方依赖 `websocket-client>=1.6,<2`
  （`requirements.txt:3`）；tkinter 为标准库随 Python 附带，无需单独安装。`py -X utf8` 规避 Windows 编码问题
  （run.vbs:6 / run.bat:3 同样带 `-X utf8`）。本机实测：`py -3.14` 解释器下 `websocket-client 1.9.2` 可导入。
- 启动参数只有两个族：`--workspace <目录>`（支持 `--workspace=` 等号写法，`doubao_gui.py:94-115`）——
  源码形态缺省 `<仓库>/doubao_workspace`，冻结形态自动取 exe 同目录 `doubao_workspace`（`doubao_gui.py:40-49`）；
  以及无 GUI 子命令 `--version`（打印 `doubao_session_tool python-gui v0.1.0`，`doubao_gui.py:1382-1384`；
  `TOOL_VERSION = "0.1.0"` 见 `doubao_gui/setting.py:34`）与 `--selftest`（`doubao_gui.py:1386-1428`，
  结果落盘 exe 同目录 `selftest_result.txt`，`:1423-1425`）。
- 界面六页：账号接入 / 流水线作业 / 数据台账 / 事件日志流 / 执行队列 / 危险操作（`PAGE_META`，`doubao_gui.py:82-91`）。
- 数据与 Node 版互通：同一 `doubao_workspace` 可互换使用（启动提示见 `doubao_gui.py:1445-1446`）。
- 自测：`py -X utf8 doubao_gui/selftest.py` 实测 `SELFTEST PASS — 全部断言通过`（撰写轮运行时 `[OK]` 267 项；
  2026-11-09 收尾轮复跑 **271 项 / 0 FAIL**；源码静态计数撰写轮 256 处 `check(`、收尾轮 260 处，
  `node scripts/docs_truth_check.mjs` 口径——该口径含 `selftest.py:35` 的
  `def check(` 定义行，「调用点」口径撰写轮 255、收尾轮 259，见 docs/ACCEPTANCE-v0.1.0.md 1.2 口径注）。

### 2.2 打包 exe 分发

```bat
scripts\build_exe.bat
```

- 内部执行 `py -3.14 -m PyInstaller --noconfirm --clean DoubaoSessionTool.spec`（`build_exe.bat:15`），
  产物 `doubao_gui\dist\DoubaoSessionTool.exe`（onefile、无控制台：spec `console=False` / `upx=False`，
  `DoubaoSessionTool.spec:51,54`）。
- 前置：`py -3.14 -m pip install pyinstaller websocket-client`（`build_exe.bat:5`）。**必须用常规版
  `py -3.14`**（免线程版 3.14t 无 PyInstaller 支持，`build_exe.bat:6`、`DoubaoSessionTool.spec:13`）。
  本机实测：`py -0` 列出 `3.14t`（默认）/`3.14`/`3.12.14` 三个解释器；`py -3.14 -m PyInstaller --version` → `6.22.3`。
- **构建配置的唯一事实源是 `doubao_gui\DoubaoSessionTool.spec`**（datas 打包 `browser_runtime.json` 见 `:26`，
  hiddenimports `selftest/browser` 见 `:29`，upx 见 `:51`；bat 只做前置检查与 cd，`build_exe.bat:7-9`）。
- 验收：`dist\DoubaoSessionTool.exe --version` 与 `--selftest`（退出码 0、断言全 OK，结果落盘 exe 同目录
  `selftest_result.txt`；`build_exe.bat:21` 末行即该验证提示，退出码透传见 `doubao_gui.py:1452-1453`）。
- 注：本轮为避免覆盖既有 `dist/` 产物未实跑打包命令（bat/spec 内容与前置依赖已实测核对）。

### 2.3 浏览器运行时：三级解析 + 懒下载

`find_browser()`（`doubao_gui/browser.py:319-334`）按序解析：

1. **环境变量 `CHROME_PATH`**（`browser.py:321-323`，与 Node 版兼容）；
2. **应用自身运行时目录**：`<exe 同目录>\runtime\`（绿色便携，随目录整体搬移；
   不可写时回退 `%LOCALAPPDATA%\DoubaoSessionTool\runtime\`，`browser.py:83-104`）；
3. **系统兜底**：Chrome → Edge（Win10/11 自带，`browser.py:301-308,327-333`）。

都没有时：GUI 提供「下载/修复浏览器运行时」入口（`doubao_gui.py:658`），首次需要时弹下载对话框。
下载器双源按序切换——官方 Chrome for Testing + `doubao_gui/browser_runtime.json` 的 `mirrorSources` 备用镜像
（**当前 `url` 为空待填**，`browser_runtime.json:6-11`；填入与官方 zip 字节一致的直链后即生效，
README「形态二」同口径）；**SHA256 防篡改校验** + 字节数核对。当前清单：版本 `154.0.8037.92`、
`205,614,867` 字节（约 196 MB，只下一次），sha256 `b897ef36…f598`（`browser_runtime.json:2-5`）。
装到 `runtime/chrome-<版本号>/` 版本键目录：`active.json` 指针 + `.runtime_links` 在册清单 +
`.runtime_version` 完成标记门禁（半成品目录不会被识别，`browser.py:112-114`）；同版本已装好直接复用。

---

## 3. Docker Compose 服务器部署

### 3.1 准备与启动

```bash
cp .env.sample .env        # 复制变量样例
# 编辑 .env: 放开监听时必填 ALLOW_HOST=<实际访问的 IP/域名>; BIND_HOST 默认 127.0.0.1（最安全）
docker compose up -d --build
docker compose logs -f     # 看启动横幅与口令提示
```

- 网络模式 `host`（`docker-compose.yml:27`）：**两个入口**——
  - `8788` 控制台（compose command 显式 `serve --port 8788 --workspace /data/doubao_workspace --no-open`，`:100`）；
  - `6080` noVNC 登录画面（`http://<宿主机IP>:6080/vnc.html`，供手机扫码登录豆包；
    `entrypoint.sh:142` `websockify --web=/usr/share/novnc "$NOVNC_BIND:6080" localhost:5900`）。
  - 另暴露 `9222`（Chrome CDP 调试口，`Dockerfile:79-80` `EXPOSE 8788 6080 9222`）。
- 镜像 `node:22-bookworm-slim` + `chromium` + 中文字体 `fonts-noto-cjk` + `xvfb/x11vnc/novnc/websockify` + `tini`
  （`Dockerfile:19,37-48`）；Chromium 经 `chrome-wrapper` 包装启动（`CHROME_PATH=/usr/local/bin/chrome-wrapper`，
  `Dockerfile:25,53-64`）。**容器非 root 运行**：entrypoint 以 root 起步只做接管 `/data` 属主与清 X 锁，
  随后 `setpriv` 降权到 node(UID 1000) 跑全部进程（`entrypoint.sh:12-21`）——容器内
  `docker compose exec doubao id` 应显示 `1000:1000`（compose 头注 `:14-16`）。
- 数据卷 `./data:/data`（`:99`）：登录 Cookie、口令哈希、导出结果全在这里，**删了要重新扫码**（`:94` 注释）。
- `BIND_HOST` 默认 `127.0.0.1`（`:34`）= 只允许 SSH 隧道访问；放开到 `0.0.0.0` 时 entrypoint 自动给 serve 追
  `--bind`/`--allow-host`（`entrypoint.sh:184-196`），未填 `ALLOW_HOST` 时把探测到的本机 IP 加进 Host 白名单
  并打印提示（`:161-163,190-195`）。
- `shm_size: "1gb"`（`:102`）：容器内 Chrome 体积较大，防页面崩溃。
- 说明：本仓库评审环境无 docker，本节容器命令按 `docker-compose.yml` / `Dockerfile` / `entrypoint.sh`
  实物核对、未实跑；镜像头注同样要求「构建后请先跑一轮再投入使用」（`Dockerfile:91-92`）。

### 3.2 两个口令的实际行为（照 entrypoint.sh 实物写）

**控制台口令**（`CONSOLE_PASSWORD` → 容器内 `DOUBAO_CONSOLE_PASSWORD`，`docker-compose.yml:43`）：

- 留空且放开监听 → 首次启动随机生成；**日志只显前 3 位 + `***`**（`mask_secret`，`entrypoint.sh:62-64`；
  工具侧同款脱敏 `src/250-cmd-serve.mjs:70-74`），完整口令落 `<workspace>/.console_auth.json.plain`
  （600 权限，重启不变）；只绑回环时根本不生成，保持无鉴权本机模式。
- 显式设置（`.env` 的 `CONSOLE_PASSWORD`）则绝不回显，日志只说明来源（`entrypoint.sh:173-174`）。

**VNC 口令**（`entrypoint.sh:92-135`）：

- `NOVNC_BIND` 保持默认回环 `127.0.0.1` 时，x11vnc 以 `-nopw` 仅监听回环（`:93,137`），不生成口令。
- `NOVNC_BIND` 放开（非回环）且未设 `VNC_PASSWORD` → 自动生成 **8 位**口令
  （字符集去掉 0/O/1/I/l 等易混字符，RFB 上限恰为 8 位，`:117-118`）：
  - 启动日志只显**前 3 位 + `***`**（例：`[entrypoint] VNC 口令: aB3*** （自动生成，已持久化到 ...）`，`:129`）；
  - 完整口令落 `<workspace>/.vnc_password`（**600 权限**，重启不变；重启时该文件非空即复用旧口令，`:113-115`）；
  - 仅当口令生成/落盘失败才退回 `-viewonly` 只读兜底（只能看画面，不能操控桌面，`:125-134`）。
- 也可在 `.env` 显式设 `VNC_PASSWORD`（RFB 协议限制最长 8 位，超出截断；`.env.sample:25-31`）。

**生效配置快照**（`entrypoint.sh:157-160`）：启动日志会打印一行
`[entrypoint] 生效配置: BIND_HOST=... | ALLOW_HOST=... | NOVNC_BIND=... | VNC_PASSWORD=已设置/未设置 | TRUST_PROXY=... | INSECURE_NO_AUTH=...`，
排障时与 `.env` 逐项比对即可定位「改了没生效」的变量（compose 只替换自己在文件里引用过的变量，`:157-159` 注释）。

### 3.3 健康检查

镜像内置 HEALTHCHECK（`Dockerfile:87-88`）：每 30s 用 Node 探针打
`http://127.0.0.1:8788/api/health`，`ok=true` 才算健康（免鉴权、不泄露工作区信息，`src/220-auth.mjs:305-306`）。
探测地址运行期跟随 `BIND_HOST`（`Dockerfile:82-86`；绑具体网卡 IP 时 entrypoint 会提示，`entrypoint.sh:146-154`）。

```bash
docker compose ps                 # STATUS 列应显示 (healthy)；服务名/容器名见 compose:21,26
docker inspect --format '{{.State.Health.Status}}' doubao-session-tool   # 期望 healthy
docker compose logs --tail=50     # 应见 entrypoint 横幅 + 生效配置行
```

### 3.4 服务器更新流程

需要独立重建相同 ZIP 时，先固定输入文件的内容和相对路径，再将
`SOURCE_DATE_EPOCH` 设为同一非负十进制 Unix 秒数。Git 检出目录可以用
`SOURCE_DATE_EPOCH=$(git log -1 --format=%ct) node scripts/make_release.mjs`（POSIX shell）。
发布记录应保存该秒数和 ZIP 的 SHA-256。脚本对所有条目使用 UTC，奇数秒向下取偶，
可表示的范围为 1980-01-01 00:00:00 至 2107-12-31 23:59:58，超出时取最近端点。
空值或非法值会中止打包。未设置变量时，仍按本地时区写入各文件的修改时间。

```bash
# ① 本地打包，保存输出的 zip sha256，供服务器和下载端核对
#    ⚠ 发布 zip 不随仓库预置分发——撰写/修订文档时点 release/ 下只有 7 个历史 zip，
#    release/doubao-session-tool-v0.1.0.zip 需由本步产出（见 docs/RELEASE-v0.1.0.md「发布件」）；
#    未产出前后续步骤无物可传。
node scripts/make_release.mjs
#    zip sha256 为整个 ZIP 的 64 位十六进制摘要。zip md5 和 src md5 仍可用于既有流程。
#    ⚠ 新旧 0.1.0 的 version 输出相同，服务器核对请用此处打印的 src md5 对照容器内
#    /app/doubao_session_tool.mjs 的 md5sum（本套件定稿时点基准 0c42adcfc4758cfd88d2695891ee0f5e，
#    见 docs/RELEASE-v0.1.0.md「版本号说明」）

# ② 上传后校验整个包，校验成功才解压。将占位符替换为①的 zip sha256。
stage=$(ssh user@server 'mktemp -d') || exit 1
scp release/doubao-session-tool-v0.1.0.zip "user@server:$stage/" || exit 1
ssh user@server "cd '$stage' && echo '<ZIP_SHA256>  doubao-session-tool-v0.1.0.zip' | sha256sum -c - && unzip -q doubao-session-tool-v0.1.0.zip" || exit 1

# ③ 替换源文件（.env 与 data/ 绝不覆盖；按需拷贝，不整目录 rsync 以免带入本地工作区）
#    根级文件列表 = scripts/make_release.mjs INCLUDE_FILES 的根级条目（make_release.mjs:25-56，
#    打包时逐个校验存在性、缺失即 MISS 退出）。⚠ Dockerfile 会 COPY wordpress_publish.mjs（:72），
#    缺了它 docker compose build 直接失败。
ssh user@server "cd '$stage/doubao-session-tool-v0.1.0' && \
  for f in doubao_session_tool.mjs wordpress_publish.mjs check_fe.mjs README.md CHANGELOG.md ARCHITECTURE.md SECURITY.md LICENSE requirements.txt Dockerfile docker-compose.yml .env.sample .gitignore .gitattributes .dockerignore; do cp -f \$f /opt/doubao-session-demo/; done && \
  mkdir -p /opt/doubao-session-demo/docker /opt/doubao-session-demo/scripts /opt/doubao-session-demo/doubao_gui && \
  cp -f docker/entrypoint.sh /opt/doubao-session-demo/docker/ && \
  cp -rf scripts/. /opt/doubao-session-demo/scripts/ && \
  cp -rf doubao_gui/. /opt/doubao-session-demo/doubao_gui/"

# ④ 停旧起新（强制重建，确保镜像里的 /app 是新代码）
ssh user@server "cd /opt/doubao-session-demo && docker compose down && docker compose up -d --build"

# ⑤ 核对容器内 /app 的 md5 与①的 src md5 一致
ssh user@server "docker compose -f /opt/doubao-session-demo/docker-compose.yml exec doubao md5sum /app/doubao_session_tool.mjs"
```

> `.env`、`data/`（登录态与导出）永远不要用发布包覆盖；`release/` 目录约 218MB（含官方 chrome 包），
> 已列入 `.dockerignore` 不进镜像（`.dockerignore:31-32`）。镜像只 COPY `doubao_session_tool.mjs`、
> `wordpress_publish.mjs` 与 `docker/entrypoint.sh`（`Dockerfile:70-75`）。
>
> 发布包根目录还包含 `BUILD-INFO.json`、`FILE-MANIFEST.json`、`THIRD_PARTY_NOTICES.txt`、
> `sbom.spdx.json` 与 `third_party/`。它们不参与 Docker 构建，可按合规留存需求复制到服务器；解压后可运行
> `node doubao_session_tool.mjs verify-package <zip路径>` 校验发布包，或加 `--deep` 验证导出/工作区包恢复。
> `python -m json.tool sbom.spdx.json` 可检查 SPDX JSON，`sha256sum -c` 可核对传输摘要。

### 3.5 回滚

```bash
# 保留上一版 zip 的前提下：把旧 doubao_session_tool.mjs / entrypoint.sh 拷回源目录后重建
cd /opt/doubao-session-demo && docker compose down
cp /opt/doubao-session-tool-v<上一版>/doubao-session-tool-v<上一版>/doubao_session_tool.mjs .
cp /opt/doubao-session-tool-v<上一版>/doubao-session-tool-v<上一版>/docker/entrypoint.sh docker/
docker compose up -d --build && docker compose logs --tail=50
```

- 数据无需回滚：`manifest.json` / `cloud_sessions.json` / `batch_state.json` 等数据文件由 `JSON.parse`
  原样读入、业务代码只取已知字段，旧版不会因新版新增字段报错（`src/70-store.mjs:26-41`）。
  `data/` 不动即登录态、账号注册表、用户库全部原样。
- 数据文件损坏时工具一律「改名留档 + 按空状态回退、绝不静默重建」（`src/70-store.mjs:31-40`、
  `src/75-registry.mjs:56-66`），恢复时可从留档（`*.corrupt-<时间戳>`）或备份找回。

---

## 4. 端口语义速查

| 端口 | 出现在哪种形态 | 用途 | 代码依据 |
|---|---|---|---|
| **8787** | Node 本机 `serve` **默认** | 本地控制台 HTTP | `SERVE_DEFAULT_PORT = 8787`（`src/200-serve-state.mjs:84`） |
| **8788** | Docker 控制台 | 服务器控制台 HTTP（compose 显式 `--port 8788`） | `docker-compose.yml:100`、`Dockerfile:88,94` |
| **6080** | Docker noVNC | 浏览器看登录画面（`/vnc.html`），扫码登录用 | `entrypoint.sh:142`、`Dockerfile:80` |
| 5900 | Docker 内部 x11vnc | **始终只监听回环**（`-localhost`），远程查看一律经 6080 转发 | `entrypoint.sh:84-87,137` |
| 9222 | CDP 调试口 | 专属 Chrome 远程调试（工具与浏览器同机通信） | `DEFAULT_CDP_PORT = 9222`（`src/130-cdp.mjs:10`、`doubao_gui/setting.py:38`） |

- host 网络模式下这些端口直接出现在宿主机上：对外需要放行的只有 `8788` 与（放开了 `NOVNC_BIND` 时的）`6080`；
  5900 永远只有容器内回环可达。
- `EXPOSE 8788 6080 9222` 只是镜像声明（`Dockerfile:80`），实际监听由 `BIND_HOST` / `NOVNC_BIND` 决定。

---

## 5. 常见问题（FAQ）

### 5.1 凭据管理

| 凭据 | 落点 | 权限/保护 |
|---|---|---|
| 豆包登录 Cookie | `chrome-profile/`（工作区内） | **等同凭据**；容器内启动时收紧为 700（`entrypoint.sh:29-32`） |
| 控制台口令哈希 / 自动生成口令明文 | `<workspace>/.console_auth.json` / `.console_auth.json.plain` | 均 0600（`src/220-auth.mjs:587,594`）；容器内再收一道 600（`entrypoint.sh:33-36`） |
| noVNC 自动生成口令 | `<workspace>/.vnc_password` | 600（`entrypoint.sh:120-121`；`:37-40` 再收权） |
| 租户用户库 / 审计 | `users.json` / `audit.jsonl` | users.json 读取/解析失败即抛错、serve 启动中止（`src/220-auth.mjs:694-704`，cmdServe 捕获后退出 `src/250-cmd-serve.mjs:34-37`） |
| WordPress/MinIO 发布凭据 | `<workspace>/publish.json`（或环境变量 `DOUBAO_WP_*` / `DOUBAO_MINIO_*`） | 含密钥，已入 .gitignore；配 `DOUBAO_PUBLISH_MASTER_KEY` 后首次 publish 迁移为加密 `publish.json.enc`（AES-256-GCM + PBKDF2-SHA512，主口令丢失无法恢复，只能删 `.enc` 重配，`.env.sample:67-70`） |
| 部署变量（含口令） | `.env`（与 `.env.sample` 同目录） | 已入 .gitignore、不进构建上下文（`.dockerignore:18,21`） |

- 上述凭据文件 **`.gitignore` 全部排除**（`doubao_workspace/`、`chrome-profile/`、`data/`、`.console_auth.json(.plain)`、
  `publish.json(.enc)`，`.gitignore:2,5,9,13-14,27-28`），`.dockerignore` 也一律不进构建上下文（`.dockerignore:8-24`）。
- 口令绝不进日志全文：日志只显前 3 位 + `***`（工具侧 `src/250-cmd-serve.mjs:70-74`；容器侧 `mask_secret`，
  `entrypoint.sh:59-64`）；`docker logs` 常被日志平台收集，这是刻意设计。
- 命令行传口令有暴露面（`ps -ef` / `/proc/<pid>/cmdline`，`doubao_session_tool.mjs:11422-11424`）——
  多用户主机用 `DOUBAO_CONSOLE_PASSWORD` 环境变量或 `--auth-password-file`。
- 不要把数据目录（含 chrome-profile）拷给他人（`docker-compose.yml:95-98` 安全注记）。

### 5.2 ALLOW_HOST 与同源守卫（403 排障）

- **症状**：放开 `BIND_HOST` 后浏览器访问控制台 403。
- **原因**：L1 同源守卫校验 Host 与 Origin，不在允许列表一律 403（`src/200-serve-state.mjs:22-23`）。
- **处理**：在 `.env` 设 `ALLOW_HOST=<实际访问的宿主机 IP/域名>`（`.env.sample:5-7`、`docker-compose.yml:35-37`），
  逗号分隔、可重复。`BIND_HOST=0.0.0.0` 且未设 `ALLOW_HOST` 时，entrypoint 会把**探测到的本机 IP** 自动加进
  白名单并提示（`entrypoint.sh:161-163,190-195`）——但用域名或其它 IP 访问仍会 403，必须显式设置。
- 本机 serve 同理：`--allow-host` 只在 `--bind` 放开监听时才有意义（默认允许列表只有回环，
  `src/200-serve-state.mjs:81-83`、`src/250-cmd-serve.mjs:12-19`）。
- 「改了没生效」：compose 只替换自己在 yml 里引用过的变量——`.env` 里写了但 compose 没引用的变量根本进不了
  容器；与启动日志的「生效配置」行逐项比对即可定位（`entrypoint.sh:157-160`）。
- `TRUST_PROXY=1` 的安全前提：防火墙/安全组只允许反代连后端端口，否则客户端可伪造 X-Forwarded-For/Host
  绕过限流与同源守卫（`docker-compose.yml:48-54`、`.env.sample:20-23`）。

### 5.3 数据卷

- 唯一持久化卷 `./data:/data`（`docker-compose.yml:99`），容器内工作区固定 `/data/doubao_workspace`
  （compose command `:100`；`Dockerfile:26` `WORKSPACE` 环境变量同值）。
- 卷里是**全部业务与凭据数据**：`manifest.json` / `cloud_sessions.json` / `links.txt` / `raw/` / `exports/` /
  `downloads/` / `chrome-profile/`（登录态）/ `.console_auth.json(.plain)` / `users.json` / `audit.jsonl` /
  `settings.json` / `tasks.json` / `publish.json(.enc)` 等（README「数据文件说明」同口径）。
- 启动时 entrypoint 会 `chown -R node:node /data` 接管属主，并对 `chrome-profile`(700)、
  `.console_auth.json`(600)、`.vnc_password`(600) 收紧权限（`entrypoint.sh:12-40`）。
- 删除/重建容器**不清数据**（数据在宿主机 `./data/`）；删掉宿主机 `data/` = 登录态全丢，要重新扫码（`compose:94`）。
- X 显示、`/tmp/vnc.pass` 等属易失状态，重启由 entrypoint 重建；X 锁残留会被主动清理
  （`entrypoint.sh:42-45`），不会因上次异常退出而起不来。

### 5.4 备份与恢复

- **备什么**：宿主机 `./data/` 整目录（工作区 + 全部凭据文件）+ 服务器上的 `.env`（口令与发布配置）+
  当前部署的 release zip 及其 md5（见 3.4①，用于核对与回滚）。
- **何时备**：建议 `docker compose stop` 之后再复制 `data/`，备完 `docker compose start`——数据文件虽为
  原子写（tmp + rename，`src/70-store.mjs:42-47`），但整目录快照避开写入中是最稳的时机（运维建议，非代码行为）。
- **恢复**：把文件放回原路径 → `docker compose up -d`。entrypoint 启动时自动接管属主并收紧敏感文件权限
  （`entrypoint.sh:12-40`），不需要手工 chown。
- 单机版同理：`doubao_workspace` 目录随目录整体搬移即可（Python 与 Node 数据格式互通，`doubao_gui.py:1445-1446`）；
  GUI 的浏览器运行时在 `runtime/`（随 exe 目录搬移，或 `%LOCALAPPDATA%\DoubaoSessionTool\runtime\` 兜底，`browser.py:83-104`）。
- `accounts.json` / `manifest.json` 等损坏时工具会改名留档（`*.corrupt-<时间戳>`）且绝不静默重建
  （`src/75-registry.mjs:56-66`、`src/70-store.mjs:31-40`）——手头有备份时可改名放回，加速恢复。

---

## 6. 部署后自检清单（依次执行，确认真的活着）

```bash
# 0) 版本与健康（Docker 部署）
docker compose ps                                              # STATUS 列应显示 (healthy)
curl -s http://127.0.0.1:8788/api/health                       # {"ok":true,...,"version":"0.1.0"}

# 1) 日志面（在服务器上执行；SSH 隧道场景把 8788/6080 隧道到本地再访问）
docker compose logs --tail=100 | grep -E "生效配置|控制台口令|VNC 口令"   # 见 BIND_HOST/ALLOW_HOST/NOVNC_BIND 快照

# 2) 仓库自带门禁（在源码目录执行，全部应绿灯；括号内实测值按 2026-11-10 重钉复核实跑更新，旧值留存备查）
node --check doubao_session_tool.mjs        # 语法（实测 SYNTAX_OK）
node check_fe.mjs                           # FRONTEND_SYNTAX_OK（2026-11-10 实测 68,151 chars；2026-11-08 时点 62,998）
node scripts/fe_idcheck.mjs                 # ALL_IDS_RESOLVE（2026-11-10 实测 151 键全解析；2026-11-08 时点 141）
node scripts/fe_tabcheck.mjs                # TABCHECK_OK（实测 20 项全过）
node scripts/smoke_serve.mjs                # health 200 + SSE 断线补发（实测 PASS，version=0.1.0；2026-11-08 修订会话复核同 PASS）
node scripts/smoke_tenant.mjs               # TENANT SMOKE PASS（实测 35 项全过＝运行时 [OK] 行数口径；源码 check() 调用点 36，两口径注见 docs/ACCEPTANCE-v0.1.0.md 1.10；修订会话复核同 PASS）
node doubao_session_tool.mjs selftest       # SELFTEST PASS（实测全过；运行时 384 项 OK，2026-11-10 重钉复核实测；2026-11-09 收尾轮 369 项）
py -X utf8 doubao_gui/selftest.py           # SELFTEST PASS（实测全过；运行时 271 项 OK，2026-11-09 收尾轮实测）
node scripts/docs_truth_check.mjs           # DOCS TRUTH OK（2026-11-10 实测 version 0.1.0 / 路由 42＝serve 34 + auth 8）

# 3) 浏览器面（本机 serve 版访问 http://127.0.0.1:8787；Docker 版隧道 8788 后同）
#    - 控制台页头显示 v0.1.0 与构建戳（构建戳 = 文件 mtime，src/200-serve-state.mjs:134-145，可判断浏览器缓存）
#    - 八页逐页点得动；04 事件日志流 SSE 状态签秒变「已连接」

# 4) 数据面
#    - 01 账号接入「打开专属浏览器」→ noVNC(:6080) 能看到登录画面 → 扫码
#    - 02 流水线作业「扫描云端会话」→ 03 数据台账「云端会话」表有条目
```

任一项不过：先看 `docker compose logs -f`，再回到**本节（§6 部署后自检清单）**逐项复核网络与口令配置；
需要安全视角的核对项（凭据落点/ignore/端口面）见 `docs/SECURITY-v0.1.0.md`（注意：该文 §6 是「依赖与
组件审查结论」，**没有**部署 Checklist 节）。（同目录 `docs/PUBLISH.md` 覆盖发布功能
的配置项排障。）
