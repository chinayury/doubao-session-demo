# 豆包会话导出/清理工具 —— 完整版镜像（Node + Chromium，可跑真实 CDP 采集）
#
# 设计要点：
#   1) 工具是零依赖单文件 ESM，只需 Node ≥21（内置全局 WebSocket）→ 用 node:22-bookworm-slim
#   2) 真实采集模式靠 CDP 驱动 Chrome，故镜像内置 Debian 的 chromium + 中文字体（截图/渲染需要）
#   3) 非 root 运行（分期实施落地）: ENTRYPOINT 以 root 起步但只做两件事 —— 接管 /data 卷属主
#      （bind mount 下宿主目录常为 root 所有；老版本以 root 跑过的话卷内文件也全是 root 属主）与
#      清理上一轮残留的 X 锁文件，随后 setpriv 整体降权到 node 再 exec 真正命令。Xvfb/x11vnc/
#      websockify/Chromium/node 全部以 node(UID 1000) 运行 —— 浏览器里是已登录豆包账号、/data 卷
#      含全部凭据（chrome-profile Cookie、.console_auth.json、导出结果），渲染进程逃逸不再直接是
#      root+无沙箱。不直接 USER node 的原因: compose 挂载 ./data:/data 为 bind mount，宿主目录
#      属主是 root，node 无法写入也无法 chown，必须由 root 入口先接管属主。
#   4) chrome-wrapper 包装沙箱参数（工具原生支持 CHROME_PATH，无需改代码）: 容器整体降权后默认
#      仍带 --no-sandbox —— Docker 默认 seccomp 禁止 unshare(CLONE_NEWUSER)，Chromium 的用户
#      命名空间沙箱在默认配置下起不来，硬开只会让采集全挂。宿主内核/引擎已放开 userns 的环境
#      （或自备放开 userns 的 seccomp profile）可设 CHROME_SANDBOX=1 启用真实沙箱。
#   5) 工具的 serve 默认绑定 127.0.0.1（并有 Host/Origin 同源守卫），故容器应以 host 网络运行 +
#      SSH 隧道访问；见 docker-compose.yml
# 22-bookworm-slim 的多架构 manifest list digest（sha256 见下行）——见「供应链钉版」注释块
FROM node:22-bookworm-slim@sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    TZ=Asia/Shanghai \
    DISPLAY=:99 \
    CHROME_PATH=/usr/local/bin/chrome-wrapper \
    WORKSPACE=/data/doubao_workspace

# chromium       真实采集的浏览器内核
# fonts-noto-cjk 中文字体（缺失会导致页面/截图中文变方块，直接影响标题匹配）
# xvfb + x11vnc + novnc 虚拟显示与远程查看，供"人工扫码登录豆包"这一步使用
#
# 供应链钉版（安全评审 S2-low / E2 收尾落地）:
#   - FROM 以 digest 钉死: sha256:5ec23b7c622b00547753bc6ffd78085dd868a68aeb41c8e0a1418f033e13d96d
#     （node:22-bookworm-slim 的多架构 manifest list digest，media_type
#     application/vnd.oci.image.index.v1+json；取值日期 2026-11-08，取值方式: Hub API
#     https://hub.docker.com/v2/repositories/library/node/tags/22-bookworm-slim 响应的顶层 digest
#     字段，双端点复取一致 —— images[] 内的单架构 digest 不是 FROM 要钉的值，勿混用）。
#     基础镜像升级走显式 PR：重新取 digest 钉版并核验变更，不沿用旧值。
#   - apt 以 Debian snapshot 时间戳快照 + 版本串钉死（见下方 RUN 注释），同一 commit 两次构建得到
#     一致的组件集合；安装后 dpkg -l 实测清单仍写入 /app/bom.txt（进镜像、随产物走），供应链事件时
#     可从镜像回溯构建时实际安装的版本。apt 升级同样走显式 PR（重取快照 TS 与版本串）。
#
# apt 版本固定（Debian snapshot 时间戳快照）:
#   - 快照 TS=20261108T000000Z，2026-11-08 实测选定：该 TS 下 bookworm Release（Date 2026-07-11）与
#     bookworm-security Release（Date 2026-11-07 19:26:57 UTC）均可达，bookworm 与 bookworm-security
#     的 binary-amd64 Packages 索引 SHA256 与各自 Release 校验和逐一比对通过。
#   - check-valid-until=no 必带（旧快照 Release 的 Valid-Until 已过期）；Acquire::Retries 缓解
#     snapshot.debian.org 的限流（409/503）。
#   - 原镜像源按 sources.list.d/* 通配清空（不点名 debian.sources——基础镜像日后改换 sources
#     文件名时也不会静默混用 deb.debian.org），仅保留下方两条 snapshot 源。
#   - 版本串实取自该 TS 的 Packages 索引（bookworm 与 bookworm-security 取较高者，dpkg 版本序）:
#       chromium=156.0.8078.79-1~deb12u1（security）   ca-certificates=20250419~deb12u2（security）
#       xvfb=2:21.1.7-3+deb12u13（security）           fonts-noto-cjk=1:20220127+repack1-1
#       fonts-liberation=1:1.07.4-11                   x11vnc=0.9.16-9
#       novnc=1:1.3.0-1                                websockify=0.10.0+dfsg1-4+b1
#       tini=0.19.0-1+b3
#     版本串按 binary-amd64 索引取值；跨架构（arm64 等）的 binNMU 后缀（+b*）可能不同，跨架构构建
#     须按同法重取。未显式钉版的依赖由 apt 从同一快照索引内解析（同样随 TS 固定）。
#   - 基础镜像 node:22-bookworm-slim **实测不含 ca-certificates**（2026-11-20 测试机 172.16.2.69
#     构建复现：slim 镜像 apt 无任何系统证书，https snapshot 首跳 TLS 握手必败 → 索引为零 →
#     钉版安装大面积 "Unable to locate package"）。故先跑 CA 前置层（下方第一个 RUN）：用基础镜像
#     自带 deb.debian.org 源安装 ca-certificates 再清列表，之后才切换到 https 快照源；两步分层，
#     任何一步失败构建即止（fail-fast，不静默降级 http）。
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN printf 'Acquire::Retries "8";\nAcquire::https::Timeout "60";\n' \
      > /etc/apt/apt.conf.d/99snapshot-retries \
    && rm -f /etc/apt/sources.list.d/* /etc/apt/sources.list \
    && printf '%s\n' \
      'deb [check-valid-until=no] https://snapshot.debian.org/archive/debian/20261108T000000Z/ bookworm main' \
      'deb [check-valid-until=no] https://snapshot.debian.org/archive/debian-security/20261108T000000Z/ bookworm-security main' \
      > /etc/apt/sources.list.d/snapshot.list \
    && apt-get update && apt-get install -y --no-install-recommends \
      chromium=156.0.8078.79-1~deb12u1 \
      fonts-noto-cjk=1:20220127+repack1-1 \
      fonts-liberation=1:1.07.4-11 \
      ca-certificates=20250419~deb12u2 \
      xvfb=2:21.1.7-3+deb12u13 \
      x11vnc=0.9.16-9 \
      novnc=1:1.3.0-1 \
      websockify=0.10.0+dfsg1-4+b1 \
      tini=0.19.0-1+b3 \
    && mkdir -p /app && dpkg -l > /app/bom.txt \
    && rm -rf /var/lib/apt/lists/*

# Chrome 启动包装: 非 root 化后沙箱参数由 CHROME_SANDBOX 控制（默认仍 --no-sandbox，理由见
# 头注 4）；/dev/shm 默认过小需 --disable-dev-shm-usage。CHROME_SANDBOX=1 时启用 Chromium
# 自带沙箱（setuid 助手），不再传 --no-sandbox。
RUN printf '%s\n' \
      '#!/bin/sh' \
      '# 非 root 运行: Docker 默认 seccomp 禁止 unshare(CLONE_NEWUSER)，Chromium 用户命名空间' \
      '# 沙箱在默认配置下无法创建 —— 硬开只会让采集全挂。容器已整体降权到 node(UID 1000)，' \
      '# 渲染进程逃逸不再直接是 root。宿主已放开 userns 的环境可设 CHROME_SANDBOX=1 启用真实沙箱。' \
      'if [ "${CHROME_SANDBOX:-0}" = "1" ] && [ -x /usr/lib/chromium/chrome-sandbox ]; then' \
      '  export CHROME_DEVEL_SANDBOX=/usr/lib/chromium/chrome-sandbox' \
      '  exec /usr/bin/chromium --disable-dev-shm-usage --disable-gpu "$@"' \
      'fi' \
      'exec /usr/bin/chromium --no-sandbox --disable-dev-shm-usage --disable-gpu "$@"' \
      > /usr/local/bin/chrome-wrapper \
    && chmod +x /usr/local/bin/chrome-wrapper

# Chromium setuid 沙箱助手（CHROME_SANDBOX=1 时使用）: Debian 包自带，显式确权一遍
RUN if [ -x /usr/lib/chromium/chrome-sandbox ]; then chmod 4755 /usr/lib/chromium/chrome-sandbox; fi

WORKDIR /app
COPY doubao_session_tool.mjs /app/doubao_session_tool.mjs
# 发布引擎（publish 命令 / 控制台「发布到 WordPress」按钮的依赖；保持零第三方依赖，纯 Node 内置模块）
COPY wordpress_publish.mjs /app/wordpress_publish.mjs
COPY docker/entrypoint.sh /app/entrypoint.sh
# 换行符由仓库根 .gitattributes（*.sh eol=lf）保证为 LF，不再依赖构建期 sed 去 CRLF 兜底
RUN chmod +x /app/entrypoint.sh

# 工作区（manifest / cloud_sessions / links / raw / exports / chrome-profile 登录态）全部落在 /data
VOLUME ["/data"]
# 8788 控制台 · 6080 noVNC（扫码登录用）· 9222 Chrome CDP
EXPOSE 8788 6080 9222

# 健康检查（A10）: /api/health 免鉴权且不暴露任何工作区/账号信息；slim 镜像无 curl，用 node 一行探针。
# 探测地址运行期读 BIND_HOST（进程只绑该地址时探回环必然被拒、容器长期 unhealthy、
# depends_on service_healthy 下游永远起不来）: 127.0.0.1/localhost → 探回环；0.0.0.0 → 也探回环
# （Linux 上 0.0.0.0 绑定覆盖回环）；具体网卡 IP → 探该 IP。端口与 CMD 里的 --port 保持一致；
# 若自定义 command 改了端口，需同步覆盖 healthcheck。
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "const h=process.env.BIND_HOST||'127.0.0.1';const t=(h==='0.0.0.0'||h==='localhost')?'127.0.0.1':h;fetch('http://'+t+':8788/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

# 非 root 分期实施说明（取代旧版「保持 root 现状」的 NOTE）: root 阶段收敛在 entrypoint 头部
# （chown /data + 清 X 锁 + setpriv 降权），此后所有进程均为 node。容器内实测 login/scan/delete
# 全流程需在有 docker 的环境执行（本仓库评审环境无 docker，构建后请先跑一轮再投入使用）。
ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
CMD ["serve", "--port", "8788", "--workspace", "/data/doubao_workspace", "--no-open"]
