# AGENTS.md — doubao-session-demo 项目参数与约定

> 首次填写：2026-11-18 维护循环 Phase A 体检。维护迭代以本表为准；用户级 `~/.zcode/AGENTS.md` 与维护循环
> `MAINTENANCE-CYCLE.md` 优先级更高，本文仅补充项目细节。（仓库内不落本机绝对路径。）

## 参数表

| 项 | 值 |
|---|---|
| 项目根目录 | 本仓库根目录（即本文件所在目录） |
| GitHub 仓库 | `https://github.com/chinayury/doubao-session-demo.git`，默认分支 `main`，公开仓库；原 GitLab / Gitee 托管全部弃用 |
| 开发者 | 智维ITMSKY |
| 版权 | Copyright (C) 2026 智维ITMSKY |
| 官网 | http://www.itmsky.com |
| 语言栈与运行时 | Node ≥21（单文件 ESM `doubao_session_tool.mjs` 零第三方依赖）+ Python ≥3.9（Windows 用 `py` 启动；GUI 用 tkinter + `websocket-client>=1.6,<2`） |
| 版本声明位置 | 仅两处常量：Node `doubao_session_tool.mjs` 的 `const TOOL_VERSION`、Python `doubao_gui/setting.py` 的 `TOOL_VERSION`；实测 `node scripts/docs_truth_check.mjs` |
| 构建/安装命令 | Node 无构建直跑；Python `py -m pip install -r requirements.txt`（唯一依赖 websocket-client） |
| 验证命令 | `node --check` ×2；`node doubao_session_tool.mjs selftest`；`py -X utf8 doubao_gui/selftest.py`；`node check_fe.mjs`；`node scripts/fe_idcheck.mjs`；`node scripts/fe_tabcheck.mjs`；`node scripts/test_publish_unit.mjs`；`node scripts/smoke_serve.mjs`；`node scripts/smoke_tenant.mjs`；`py -X utf8 doubao_gui/smoke_gui.py`；`py -X utf8 doubao_gui/dl_smoke.py`；`node scripts/docs_truth_check.mjs`（未实跑项见 README「版本」节） |
| CI 配置 | 无 `.github/workflows/`（发布走 GitHub 手动流程，见下） |
| 打包入口 | release zip：`node scripts/make_release.mjs`（INCLUDE_FILES/INCLUDE_DIRS 为权威清单）；exe：`scripts/build_exe.bat`（PyInstaller，配置 `doubao_gui/DoubaoSessionTool.spec`） |
| 容器部署 | `Dockerfile` + `docker-compose.yml`（host 网络；8788 控制台 / 6080 noVNC / 9222 CDP；挂载 `./data:/data`；容器非 root） |
| Release 包名 | `doubao-session-tool-v0.1.0.zip`（版本锁定，同名覆盖式上传，幂等） |
| Release 标签 | 既有 `v0.1.0` 保持不动；2026-12-11 经用户确认新增 `v0.1.0-main`，用于指向当前 `main` 的发布产物 |
| 许可证 | GNU Affero General Public License v3.0 or later（AGPL-3.0-or-later，见 `LICENSE`）；`SPDX-License-Identifier: AGPL-3.0-or-later` |

## 项目覆盖约定（维护循环与通用规则冲突时以此为准）

1. **版本锁定 v0.1.0「同版本增补」**：TOOL_VERSION 恒为 `"0.1.0"`；不递增版本、不打新 tag、不移动既有 `v0.1.0` tag；改动记入 `CHANGELOG.md` 的 `[Unreleased]` 节（只追加）。
2. **README 版本横幅保留**：README 标题与「版本」节的 v0.1.0 表述是门面约定，「清理 README 具体版本号」检查不适用；权威版本源 = TOOL_VERSION 常量 + docs_truth_check 实测。
3. **主文件是唯一源码事实源**：无 src/ 与构建链，直改 `doubao_session_tool.mjs`；内嵌前端 CONSOLE_HTML 手改（禁 ASCII 单引号、新 HTML id 须同步前端 JS IDS 数组）。
4. **调研去重**：新一轮调研先读既有清单（v0.1.0 / v0.2.1 / v1.1.0 / 增补-20261111 / 20261117 / 20261118，约 130 候选已覆盖）；新清单写 `docs/同类项目可借鉴要点清单-增补-<YYYYMMDD>.md`（同日多轮加 `-2`/`-3` 后缀）。
5. **门禁数字以实跑为准**：改动后实跑全部门禁，实测口径同步进 CHANGELOG/README/OPTIMIZATION。
6. **依赖红线**：Node 端零第三方依赖；Python 端唯一依赖 websocket-client；自动执行轮不引入新依赖。
7. **清理边界**：`doubao_workspace/`、`data/`、`runtime/`、`release/`、`doubao_gui/dist|build`、`__pycache__` 为可清理运行期产物；`docs/` 六轮调研清单、用户管理两篇、`doubao_gui/` 与 `scripts/` 全部门禁/自测/冒烟脚本**禁止删除**。
8. **托管唯一性**：只使用 GitHub 仓库 `chinayury/doubao-session-demo`；GitLab / Gitee 不再用于推送、Issue 巡检、发布或定时维护。历史调研文档中的第三方平台记录仅作为历史事实保留。
