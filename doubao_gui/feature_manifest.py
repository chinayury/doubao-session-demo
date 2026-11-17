# -*- coding: utf-8 -*-
"""feature_manifest.py —— Python 侧功能覆盖清单（README 宣称 → 可机检断言 的映射）。

口径（与 scripts/feature_manifest.mjs 同构, 事项 py-feature-manifest, 消 OPTIMIZATION §11「Python 侧
feature manifest 未建」）:
  - 每条 entry = README 里的一条 Python 侧可验证宣称 → 一个可机检 probe（子进程命令输出匹配 /
    文件静态断言）。同一命令被多条 entry 共享时 runner 只执行一次、共享输出（cmd 缓存, 同 Node cmdGroup）。
  - suite 三态: stable（门禁, 失败即红）/ known（已知失败, 只报告不红）/ local（需真实外网/站点/GUI
    会话, 默认跳过不计覆盖, --with-local 才跑）。
  - EXCLUDED 显式列出「不做机检覆盖」的宣称与原因 —— 覆盖率分母不含它们。
  - 与 Node 清单（scripts/feature_manifest.mjs）的拆分: Node/控制台/发布引擎 mjs 侧宣称归 Node 清单,
    本清单只收 doubao_gui/（Python GUI）侧宣称; Node 清单 local 套件的 gui-smoke / dl-smoke /
    publish-e2e-python 三条即 Python 侧 local 冒烟, 由 Node runner 统一跑验（见 local 留空注释）。

用法（配合 test_runner.py）:
  py -X utf8 doubao_gui/test_runner.py                # 跑 stable（known 只报告; local 跳过）
                                                      #   → reports/python_feature_report.{json,md}
  py -X utf8 doubao_gui/test_runner.py --with-local   # 连 local 一起跑（当前 local 为空）
  py -X utf8 doubao_gui/test_runner.py --meta         # 元测试: 守住覆盖率语义（失败不计入覆盖）

门禁接线（挂门禁位）: stable 套件任何失败 exit 2 —— 在 CI/门禁脚本里加一行
  `py -X utf8 doubao_gui/test_runner.py` 即完成挂接（与 node scripts/feature_runner.mjs 同语义）。
runner 只消费本文件的 FEATURES / EXCLUDED / suites(), 本文件保持零依赖纯数据（不 import db/setting）。
"""

# Python selftest 一次实跑的子进程命令（23 条步骤 entry 共享本命令, runner 缓存输出只跑一次）。
PY_SELFTEST_CMD = "py -X utf8 doubao_gui/selftest.py"

FEATURES = [
    # ---- Python selftest 23 步 → README 宣称映射（expectStr = selftest 步骤头原文, 漂移即红 → 审标题） ----
    {
        "id": "py-step-01-init",
        "claim": "六层流水线起点 cmd_init 可用（4 样例页 + 云端清单 5 会话）",
        "source": "README 目录树 doubao_gui/ 段（core.py「工作区/解析/渲染/流水线」）+ 快速开始",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 1  init ====="},
    },
    {
        "id": "py-step-02-collect",
        "claim": "collect 半自动（--text）采集与去重",
        "source": "README 快速开始（collect 命令）/ 头部 CLI 子命令列表",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 2  collect --text（半自动） ====="},
    },
    {
        "id": "py-step-03-crawl",
        "claim": "crawl 抓取 + 失败入队重试队列",
        "source": "README 目录树 doubao_gui/ 段（core.py）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 3  crawl（含失败入队） ====="},
    },
    {
        "id": "py-step-04-export",
        "claim": "export 导出 + 截断页进入失败队列（六层流水线渲染层）",
        "source": "README 版本段「六层流水线（采集 → 爬取 → 解析 → 渲染 → 验证 → 清理）」",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 4  export ====="},
    },
    {
        "id": "py-step-05-parse",
        "claim": "真实分享页形态解析（实体清洗/思考块分派/user_type 宽松解析）",
        "source": "README 目录树 doubao_gui/ 段（core.py「解析」）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 5  真实分享页形态解析 ====="},
    },
    {
        "id": "py-step-06-render",
        "claim": "HTML/MD 渲染 + Windows 文件名规范化 + href scheme 白名单",
        "source": "README 目录树 doubao_gui/ 段（core.py「渲染」）+ docs/SECURITY-v0.1.0.md",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 6  渲染 ====="},
    },
    {
        "id": "py-step-07-verify-delete",
        "claim": "verify 校验 + 删除安全网（白名单拒绝/未过验证拒绝/终态 deleted）",
        "source": "README 已知边界（「删除前需人工核对消息数」段）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 7  verify + 安全网删除 ====="},
    },
    {
        "id": "py-step-08-report-pack",
        "claim": "报告生成 + zip 打包（同秒连打不撞名互不覆盖）",
        "source": "README 目录树 doubao_gui/ 段（build_report/package_exports）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 8  报告 + 打包 ====="},
    },
    {
        "id": "py-step-09-batch",
        "claim": "batch 分批流水线（白名单不进账本/重试上限跳过）",
        "source": "README 快速开始（batch 命令）/ 头部 CLI 子命令列表",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 9  batch 分批流水线 ====="},
    },
    {
        "id": "py-step-10-resume",
        "claim": "断点续采（已采集全跳过）+ force 打回待爬不重复追加清单",
        "source": "README 快速开始",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "===== 步骤 10  collect --force 重新采集 ====="},
    },
    {
        "id": "py-step-11-p4p1",
        "claim": "CDP 默认构造兜底（port=None 不 TypeError）+ run_pipeline 不隐式删除（BUGFIX 回归）",
        "source": "README 文档索引（docs/BUGFIX-v0.1.0.md「本周期全部排查发现与修复」）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 11  回归: CDP 默认构造(P4) + run_pipeline 不删除(P1) ====="},
    },
    {
        "id": "py-step-12-p8n6n9",
        "claim": "CDP 超时参数生效/导出目录冲突多级回退/兄弟记录并删/浏览器运行时源校验（BUGFIX 回归）",
        "source": "README 文档索引（docs/BUGFIX-v0.1.0.md）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 12  回归: P8 超时参数 / N6 导出目录冲突 / N9 兄弟记录并删 / browser 运行时 ====="},
    },
    {
        "id": "py-step-13-p1x",
        "claim": "注册表损坏留档/单条导出异常隔离/failUpd 恢复判定/运行时版本校验（含 batch_state 双端互操作）",
        "source": "README 文档索引（docs/BUGFIX-v0.1.0.md + docs/OPTIMIZATION-v0.1.0.md）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 13  回归: P1-1 注册表损坏留档 / P1-2 导出单条异常隔离 / P1-3 failUpd 恢复 / P1-5 运行时版本 ====="},
    },
    {
        "id": "py-step-14-p14",
        "claim": "CDP 读线程读超时不假死/断线快速唤醒在途请求（P1-4）",
        "source": "README 文档索引（docs/BUGFIX-v0.1.0.md）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 14  回归: P1-4 CDP 读线程超时不假死 ====="},
    },
    {
        "id": "py-step-15-publish-engine",
        "claim": "发布引擎 md→WP 区块转换离线可用（frontmatter/SSRF 判定/SigV4 签名/SVG 嗅探）",
        "source": "README 目录树（publish_wp.py「发布引擎 Python 侧」）+ docs/PUBLISH.md",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 15  发布引擎: md→WP 区块转换（离线） ====="},
    },
    {
        "id": "py-step-16-token-id",
        "claim": "token≠id 双 ID 空间全链（collect→crawl→export→verify→delete）",
        "source": "README 已知边界（分享链接/删除流程段）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 16  token≠id 双 ID 空间全链（collect→crawl→export→verify→delete） ====="},
    },
    {
        "id": "py-step-17-guards",
        "claim": "守卫组: init 痕迹守卫/batch yes 闸门/sessions null 兜底/None 驱动不击穿/删除前复检",
        "source": "README 已知边界 + docs/SECURITY-v0.1.0.md",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 17  守卫组: init 痕迹守卫 / batch yes 闸门 / sessions null / None 驱动 / 删除前复检 ====="},
    },
    {
        "id": "py-step-18-p8-dryrun",
        "claim": "P8 环境变量边界（DOUBAO_CDP_TIMEOUT 覆盖生效）+ publish dry-run 本地图零真实上传",
        "source": "docs/PUBLISH.md + README 文档索引（docs/BUGFIX-v0.1.0.md）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 18  P8 环境变量边界（子进程） + publish dry-run 本地图零上传 ====="},
    },
    {
        "id": "py-step-19-state",
        "claim": "水位线增量/账号租约接管/凭据加密落盘/同题翻页/会话持久化往返",
        "source": "README 目录树（publish_wp.py「配置/manifest 互通」）+ docs/SECURITY-v0.1.0.md",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 19  水位线 / 账号租约 / 凭据加密 / 同题翻页 / 会话持久化 ====="},
    },
    {
        "id": "py-step-20-cdp-core",
        "claim": "CDP 内核全链（attach→eval→事件按 sessionId 分派→断线回调→单一错误出口/wait_silent）",
        "source": "README 目录树 doubao_gui/ 段（cdp.py）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 20  CDP 内核（假 CDP 服务器: attach→eval→事件分派→断线回调全链 + 单一出口/_ignore/wait_silent） ====="},
    },
    {
        "id": "py-step-21-ledger",
        "claim": "分包边界静态断言/写收敛/withLock 并发写无丢失/fail-closed 账本与 batch_state 双端互通",
        "source": "README 头部（「数据格式与 Node 完全互通」）+ docs/OPTIMIZATION-v0.1.0.md",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 21  分包静态断言（import 关系/禁止重复定义/写收敛） + withLock 并发写 + fail-closed 账本 ====="},
    },
    {
        "id": "py-step-22-publish-route",
        "claim": "发布路由: 图片落点矩阵/预签名 URL/needRetry 发布闸/凭据加密落盘 grep 不到明文",
        "source": "README 版本段「发布链路（WordPress 区块 + MinIO 图片转存）」+ docs/PUBLISH.md",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 22  发布路由（④）: 图片落点矩阵 / 预签名 / needRetry 发布闸 / 凭据加密落盘 grep ====="},
    },
    {
        "id": "py-step-23-watermark-static",
        "claim": "水位线枚举源静态镜像断言（整页早停/归档隔离, 与 Node selftest 同源守护）",
        "source": "README 目录树 doubao_gui/ 段（cdp.py）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD,
                  "expectStr": "===== 步骤 23  水位线静态镜像断言（A1/A2: 整页早停/归档隔离 —— JS 本体由 Node selftest 同源守护） ====="},
    },
    {
        "id": "py-selftest-pass",
        "claim": "Python selftest 全绿 0 FAIL（步骤 1–23 全部走到且全过）",
        "source": "README 门禁与实测段（「py -X utf8 doubao_gui/selftest.py … 0 FAIL（步骤 1–23）」）",
        "suite": "stable",
        "probe": {"kind": "cmd", "cmd": PY_SELFTEST_CMD, "expectStr": "SELFTEST PASS — 全部断言通过"},
    },

    # ---- 结构性静态宣称（不跑子进程） ----
    {
        "id": "py-selftest-23-steps",
        "claim": "Python 自测 23 步结构在位（步骤 1/12/23 头静态存在）",
        "source": "README 目录树（selftest.py「Python 自测（23 步）」）",
        "suite": "stable",
        "probe": {"kind": "file", "file": "doubao_gui/selftest.py",
                  "mustContain": ["===== 步骤 1  init =====", "===== 步骤 12  回归:", "===== 步骤 23  水位线静态镜像断言"]},
    },
    {
        "id": "py-deps-pin",
        "claim": "Python 端第三方依赖钉在 websocket-client（唯一依赖的版本线在位）",
        "source": "README 目录树（requirements.txt「Python 端唯一依赖 websocket-client>=1.6,<2」）",
        "suite": "stable",
        "probe": {"kind": "file", "file": "requirements.txt", "mustContain": ["websocket-client"]},
    },
]

# known 套件: 当前为空（显式标注）。语义: 已知失败登记在这里 —— 只在报告里如实记录（knownFailed），不红。
KNOWN = []

# local 套件: 当前为空（显式标注）。Python 侧需真实环境的冒烟（smoke_gui / dl_smoke / test_publish_e2e）
# 现由 Node 清单 local 套件统一登记与跑验（scripts/feature_manifest.mjs 的 gui-smoke / dl-smoke /
# publish-e2e-python 三条），避免两处重复登记同一命令、两份报告口径漂移；待 Python runner 有独立
# 门禁位后整体迁入这里（迁入时 suite 原样标 local, --with-local 才跑）。
LOCAL = []

# 显式不覆盖的宣称（覆盖率分母不含; 写明原因, 防止「看起来全覆盖」的错觉）
EXCLUDED = [
    {
        "id": "doubao-web-ui-locators-python",
        "reason": "Python CDP 驱动对真实豆包网页端 UI 定位（侧边栏/分享/删除按钮）依赖已登录账号的在线环境，"
                  "无法离线机检（与 Node 清单 EXCLUDED doubao-web-ui-locators 同因）; 由 probe 校准留档 + 人工验收覆盖",
    },
    {
        "id": "gui-tk-real-interaction",
        "reason": "Tk 主窗口真实点击/布局冒烟需桌面会话（smoke_gui），已由 Node 清单 local 套件 gui-smoke 登记; "
                  "本清单 stable 只收可离线机检宣称",
    },
]


def suites():
    """runner 消费的三态分组视图（与 scripts/feature_manifest.mjs suites() 同构）。"""
    by = {"stable": [], "known": [], "local": []}
    for f in FEATURES:
        by.get(f.get("suite"), by["stable"]).append(f)
    by["known"].extend(KNOWN)
    by["local"].extend(LOCAL)
    return by
