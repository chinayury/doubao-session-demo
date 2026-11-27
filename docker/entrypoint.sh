#!/bin/sh
# 容器入口：先起虚拟显示 + 远程查看（供人工扫码登录），再执行工具命令
set -e

# ===== 非 root 运行（分期实施落地）=====
# root 阶段只做三件事，随后整体降权到 node 再 exec 真正命令:
#   1) 接管 /data 卷属主（bind mount 下宿主目录常为 root 所有；named volume 首挂也是 root，
#      且老版本镜像以 root 跑过的话卷内文件全是 root 属主 —— 不接管 node 无法读写）；
#   2) 清理上一轮 root 身份留下的 X 锁文件与 socket（node 删不动）;
#   3) setpriv 降权后重新执行本脚本。
# 之后 Xvfb/x11vnc/websockify/Chromium/node 全部以 node(UID 1000) 运行，ps -o user 可核验。
if [ "$(id -u)" = "0" ]; then
  mkdir -p /data 2>/dev/null || true
  chown -R node:node /data
  rm -rf /tmp/.X99-lock /tmp/.X11-unix/X99
  if ! command -v setpriv >/dev/null 2>&1; then
    echo "[entrypoint] 错误: 未找到 setpriv（util-linux 组件），无法降权到 node 运行 —— 请勿改用 root 直跑（镜像安全边界依赖非 root）" >&2
    exit 1
  fi
  exec setpriv --reuid node --regid node --init-groups "$0" "$@"
fi

WORKSPACE="${WORKSPACE:-/data/doubao_workspace}"
mkdir -p "$WORKSPACE"

# 凭据静态保护（S3）: 两处高敏感对象确权（chrome-profile 含豆包登录 Cookie，
# .console_auth.json 是控制台口令哈希；目录 700/文件 600）。root 阶段已 chown -R /data，
# 这里对属主与权限再收一遍；历史 root 属主残留纠正失败（理论上不该发生）不阻断启动。
if [ -d "$WORKSPACE/chrome-profile" ]; then
  chown node:node "$WORKSPACE/chrome-profile" 2>/dev/null || true
  chmod 700 "$WORKSPACE/chrome-profile" 2>/dev/null || true
fi
if [ -f "$WORKSPACE/.console_auth.json" ]; then
  chown node:node "$WORKSPACE/.console_auth.json" 2>/dev/null || true
  chmod 600 "$WORKSPACE/.console_auth.json" 2>/dev/null || true
fi
if [ -f "$WORKSPACE/.vnc_password" ]; then
  chown node:node "$WORKSPACE/.vnc_password" 2>/dev/null || true
  chmod 600 "$WORKSPACE/.vnc_password" 2>/dev/null || true
fi

# 容器重启时 /tmp 会保留，X 的锁文件与 socket 残留会让 Xvfb 拒绝启动
# （"Server is already active for display 99"），进而导致 x11vnc 连不上 :99 直接退出。
# root 阶段已清过；这里兜底（--user node 直启时属主不是 node 就删不掉，尽力而为）。
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99 2>/dev/null || true

# 后台进程存活校验（A10）: set -e 管不到 `&`，关键组件起不来要快速失败（exit 1），
# 避免"容器活着但登录画面/控制台全废"的僵尸部署。
bg_must_live() {
  name="$1"; pid="$2"; logf="$3"
  sleep 1
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "[entrypoint] 错误: $name 启动失败，日志如下:"
    cat "$logf" 2>/dev/null || true
    exit 1
  fi
}

# 日志脱敏（借鉴 docker-selenium 的 mask）: VNC 口令只显前 3 位、其余打 *。
# 完整口令已持久化到 <workspace>/.vnc_password（600），而 docker logs 常被日志平台收集/转发，
# 不宜在里面留全文——前 3 位足够用户认出"是不是上次那个口令"。
mask_secret() {
  printf '%s***' "$(printf '%s' "$1" | cut -c1-3)"
}

# 1) 虚拟显示：工具的正常/人工登录流程需要"可见"的浏览器窗口，无头模式下扫码登录没法完成
Xvfb :99 -screen 0 1366x860x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
XVFB_PID=$!

# 等 X socket 就绪再起 VNC，避免竞态导致 x11vnc 起来又立刻退出；超时未就绪则快速失败（此前只等 10 秒且静默继续）
i=0
while [ ! -S /tmp/.X11-unix/X99 ] && [ "$i" -lt 50 ]; do
  sleep 0.2
  i=$((i + 1))
done
if [ ! -S /tmp/.X11-unix/X99 ]; then
  echo "[entrypoint] 错误: Xvfb 10 秒内未就绪，日志如下:"
  cat /tmp/xvfb.log 2>/dev/null || true
  exit 1
fi
bg_must_live "Xvfb" "$XVFB_PID" /tmp/xvfb.log

# 2) VNC/noVNC 安全参数（S1）:
#    - x11vnc 始终只监听回环（-localhost），远程查看一律经 noVNC（下方 6080）转发;
#    - noVNC 绑定与控制台 BIND_HOST 解耦: NOVNC_BIND 默认 127.0.0.1（需 SSH 隧道），
#      控制台放开监听不再连带把登录画面暴露到网段 —— 需要直连看登录画面时显式设 NOVNC_BIND=0.0.0.0;
#    - 设了 VNC_PASSWORD 就用指定口令（RFB 协议限制口令最长 8 位，超出部分会被截断）;
#      未设口令且 noVNC 放开监听时自动生成 8 位口令（2026-10-05 按用户要求改为默认可交互）:
#      启动日志只显前 3 位 + ***（mask_secret 脱敏，docker logs 常被日志平台收集/转发，不宜留全文），
#      完整口令持久化到 <workspace>/.vnc_password（600，重启不变）; 仅当生成/落盘失败才退回
#      -viewonly（只读）兜底 —— 绝不以「无口令可交互」暴露桌面。
NOVNC_BIND="${NOVNC_BIND:-127.0.0.1}"
VNC_AUTH="-nopw"
VNC_VIEWONLY=""
NOVNC_NOTE=""
if [ -n "$VNC_PASSWORD" ]; then
  if x11vnc -storepasswd "$VNC_PASSWORD" /tmp/vnc.pass >/dev/null 2>&1 && [ -f /tmp/vnc.pass ]; then
    VNC_AUTH="-rfbauth /tmp/vnc.pass"
    chmod 600 /tmp/vnc.pass
    NOVNC_NOTE="（需 VNC 口令）"
  else
    # 安全闸（绝不以「无口令可交互」暴露桌面）: 显式口令落盘失败 → 强制 -viewonly 只读兜底。
    # 保持 VNC_PASSWORD 非空，使下方「自动生成口令」分支不再接管（否则会绕过这个闸）:
    # 最终 VNC_AUTH=-nopw + VNC_VIEWONLY=-viewonly，websockify 会话只读。
    VNC_VIEWONLY="-viewonly"
    NOVNC_NOTE="（只读模式: 指定的 VNC 口令写入失败，外部只能观看画面，不能操控）"
    echo "[entrypoint] 安全闸: VNC 口令写入失败 → 强制 -viewonly（只读）。可检查 /tmp 可写性或在 .env 显式设置 VNC_PASSWORD 后重试。"
  fi
fi
if [ -z "$VNC_PASSWORD" ] && [ "$NOVNC_BIND" != "127.0.0.1" ] && [ "$NOVNC_BIND" != "localhost" ]; then
  VNC_PASS_FILE="$WORKSPACE/.vnc_password"
  AUTOGEN_NOTE=""
  if [ -s "$VNC_PASS_FILE" ]; then
    VNC_PASSWORD="$(cat "$VNC_PASS_FILE")"
    AUTOGEN_NOTE="复用已保存口令"
  else
    # 8 位易读字符集（去掉 0/O/1/I/l 等易混淆字符），RFB 上限恰为 8 位
    VNC_PASSWORD="$(head -c 64 /dev/urandom | tr -dc 'A-HJ-NP-Za-km-z2-9' | head -c 8)"
    if [ -n "$VNC_PASSWORD" ]; then
      printf '%s\n' "$VNC_PASSWORD" > "$VNC_PASS_FILE"
      chmod 600 "$VNC_PASS_FILE"
      AUTOGEN_NOTE="自动生成"
    fi
  fi
  if [ -n "$VNC_PASSWORD" ] && x11vnc -storepasswd "$VNC_PASSWORD" /tmp/vnc.pass >/dev/null 2>&1 && [ -f /tmp/vnc.pass ]; then
    VNC_AUTH="-rfbauth /tmp/vnc.pass"
    chmod 600 /tmp/vnc.pass
    NOVNC_NOTE="（需 VNC 口令，见上方启动日志或 $VNC_PASS_FILE）"
    echo "[entrypoint] VNC 口令: $(mask_secret "$VNC_PASSWORD") （$AUTOGEN_NOTE，已持久化到 $VNC_PASS_FILE，重启不变；完整口令见该文件，也可在 .env 设 VNC_PASSWORD 覆盖）"
  else
    VNC_VIEWONLY="-viewonly"
    NOVNC_NOTE="（只读模式: VNC 口令生成失败，外部只能观看画面，不能操控）"
    echo "[entrypoint] 安全闸: VNC 口令生成失败 → 强制 -viewonly（只读）。可在 .env 显式设置 VNC_PASSWORD。"
  fi
fi
# shellcheck disable=SC2086  # VNC_AUTH/VNC_VIEWONLY 需要按空格拆成若干参数
x11vnc -display :99 -rfbport 5900 -localhost -forever -shared $VNC_AUTH $VNC_VIEWONLY -quiet >/tmp/x11vnc.log 2>&1 &
X11VNC_PID=$!
bg_must_live "x11vnc" "$X11VNC_PID" /tmp/x11vnc.log

# 3) noVNC：把 VNC 转成浏览器可访问（绑定 = NOVNC_BIND，默认回环）
websockify --web=/usr/share/novnc "$NOVNC_BIND:6080" localhost:5900 >/tmp/novnc.log 2>&1 &
NOVNC_PID=$!
bg_must_live "websockify(noVNC)" "$NOVNC_PID" /tmp/novnc.log

BIND_HOST="${BIND_HOST:-127.0.0.1}"
# HEALTHCHECK 探测地址运行期跟随 BIND_HOST（见 Dockerfile HEALTHCHECK 注释）——
# 具体网卡 IP 技术上可行，但隧道/同源守卫语义都会随之变复杂，给出明确提示。
case "$BIND_HOST" in
  127.0.0.1|localhost|0.0.0.0) ;;
  *)
    echo "[entrypoint] 提示: BIND_HOST 为具体地址 $BIND_HOST —— serve 将只绑该地址，HEALTHCHECK 探测地址也已跟随；请确认该地址确为本机网卡，且同源守卫需配 ALLOW_HOST。" >&2
    ;;
esac
echo "[entrypoint] 运行身份: $(id -u):$(id -g)（应为 1000:1000 非 root —— root 仅存在于 entrypoint 头部接管 /data 属主阶段）"
echo "[entrypoint] 工作区: $WORKSPACE"
# 生效配置快照（借鉴 browserless 的 env 单一事实源）: compose 只替换自己在文件里引用过的变量，
# 所以".env 里写了但 compose 没引用"的变量根本进不了容器 —— 这类"改了没生效"极难自查。
# 把本次真正生效的配置整行打出来，排障时与 .env 逐项比对即可定位。
vnc_password_status="未设置"
if [ -n "$VNC_PASSWORD" ]; then
  vnc_password_status="已设置"
fi
echo "[entrypoint] 生效配置: BIND_HOST=$BIND_HOST | ALLOW_HOST=${ALLOW_HOST:-（未设）} | NOVNC_BIND=$NOVNC_BIND | VNC_PASSWORD=$vnc_password_status | TRUST_PROXY=${TRUST_PROXY:-0} | INSECURE_NO_AUTH=${INSECURE_NO_AUTH:-0}"
if [ "$BIND_HOST" = "0.0.0.0" ] && [ -z "$ALLOW_HOST" ]; then
  echo "[entrypoint] 提示: BIND_HOST 已放开到 0.0.0.0 但未设 ALLOW_HOST —— 已自动把探测到的本机 IP 加进 Host 白名单；若用域名/其它 IP 访问会被同源守卫 403，请在 .env 显式设 ALLOW_HOST。"
fi
if [ "$NOVNC_BIND" != "127.0.0.1" ] && [ "$NOVNC_BIND" != "localhost" ] && [ -z "$VNC_PASSWORD" ]; then
  echo "[entrypoint] 提示: noVNC 已放开到 $NOVNC_BIND 且未设 VNC_PASSWORD —— 将自动生成 8 位口令（只读兜底见下）；建议在 .env 显式设 VNC_PASSWORD 以便固定。"
fi
if [ "$BIND_HOST" = "127.0.0.1" ]; then
  echo "[entrypoint] 控制台: http://127.0.0.1:8788 （需 SSH 隧道）"
  echo "[entrypoint] 登录画面: http://127.0.0.1:6080/vnc.html （需 SSH 隧道）$NOVNC_NOTE"
else
  LAN_IP="${ALLOW_HOST:-$(hostname -I 2>/dev/null | awk '{print $1}')}"
  echo "[entrypoint] 控制台: http://${LAN_IP}:8788 （已放开到 $BIND_HOST）"
  if [ -n "$DOUBAO_CONSOLE_PASSWORD" ]; then
    echo "[entrypoint] 控制台口令: 来自环境变量 DOUBAO_CONSOLE_PASSWORD"
  elif [ "$INSECURE_NO_AUTH" = "1" ] || [ "$INSECURE_NO_AUTH" = "true" ]; then
    echo "[entrypoint] 控制台口令: 已禁用（INSECURE_NO_AUTH）—— 请勿在不可信网络使用"
  else
    echo "[entrypoint] 控制台口令: 首次启动随机生成，执行 docker compose logs 查看（仅打印一次）"
  fi
  echo "[entrypoint] 登录画面: http://${LAN_IP}:6080/vnc.html $NOVNC_NOTE"
fi

# 放开监听时把绑定与 Host 白名单追加给 serve（--no-open 等原参数保持不动）
if [ "$BIND_HOST" != "127.0.0.1" ]; then
  set -- "$@" --bind "$BIND_HOST"
  if [ -n "$ALLOW_HOST" ]; then
    set -- "$@" --allow-host "$ALLOW_HOST"
  fi
  # 只绑 0.0.0.0 而没声明 host 时，把本机 IP 也加进白名单，避免用户浏览器访问被 403
  if [ "$BIND_HOST" = "0.0.0.0" ] && [ -z "$ALLOW_HOST" ]; then
    DETECTED="$(hostname -I 2>/dev/null | awk '{print $1}')"
    if [ -n "$DETECTED" ]; then
      set -- "$@" --allow-host "$DETECTED"
    fi
  fi
fi

# 控制台鉴权: 口令优先级为 --auth-password > DOUBAO_CONSOLE_PASSWORD > 已保存哈希 > 随机生成（工具内实现）。
# 这里只需把两个开关透传: 显式放弃鉴权（危险）与采信反向代理头（SaaS 前置反代时开）。
if [ "$INSECURE_NO_AUTH" = "1" ] || [ "$INSECURE_NO_AUTH" = "true" ]; then
  set -- "$@" --insecure-no-auth
fi
# 安全前提（S2）: TRUST_PROXY 只应在"后端仅可由可信反代访问"时开启 —— 必须用防火墙/安全组
# 只放行反代连后端端口，否则任意客户端可伪造 X-Forwarded-For/Host（服务端已按最右值取用缓解）。
if [ "$TRUST_PROXY" = "1" ] || [ "$TRUST_PROXY" = "true" ]; then
  set -- "$@" --trust-proxy
fi

# 把信号交给工具进程，保证 Ctrl+C / docker stop 能正常退出。
# 不用裸 `exec`: exec 之后 Xvfb/x11vnc/websockify 会变成孤儿进程，主进程崩溃时它们仍占着
# :99 / 5900 / 6080，容器重启后新 Xvfb 会撞上残留（"Server is already active for display 99"）。
# 改为前台等待 + trap: 先给 node 发 SIGTERM 让它 flush 并关掉 Chrome，宽限 5 秒再 KILL，
# 然后把三个后台组件一并收掉，最后以主进程的退出码结束（借鉴 browserless start.sh 的
# "等主进程真正退出再收后台"与 Nuitka 的子进程宽限退出语义）。
stop_bg() {
  for pid in "$NOVNC_PID" "$X11VNC_PID" "$XVFB_PID"; do
    [ -n "$pid" ] && kill -TERM "$pid" 2>/dev/null || true
  done
  sleep 1
  for pid in "$NOVNC_PID" "$X11VNC_PID" "$XVFB_PID"; do
    [ -n "$pid" ] && kill -KILL "$pid" 2>/dev/null || true
  done
}
on_term() {
  [ -n "$MAIN_PID" ] && kill -TERM "$MAIN_PID" 2>/dev/null || true
  i=0
  while [ "$i" -lt 5 ] && [ -n "$MAIN_PID" ] && kill -0 "$MAIN_PID" 2>/dev/null; do sleep 1; i=$((i + 1)); done
  [ -n "$MAIN_PID" ] && kill -KILL "$MAIN_PID" 2>/dev/null || true
  stop_bg
  exit 0
}
trap on_term INT TERM

node /app/doubao_session_tool.mjs "$@" &
MAIN_PID=$!
# set -e 下 wait 的非零退出会直接终结脚本，这里显式接住退出码，保证下面收尸一定执行
RC=0
wait "$MAIN_PID" || RC=$?
# 主进程自己退出（含崩溃）也要收后台，别把显示与端口留给下一次启动
stop_bg
exit "$RC"
