# CHANGELOG

> 所有变更遵循 [语义化版本](https://semver.org/lang/zh-CN/)。本版本号**锁定 v0.1.0**，后续优化按「同版本增补」
> 追加条目（TOOL_VERSION 不变），门禁数字以实跑为准、不手写死数。

---

## [Unreleased]

> 同版本增补区：后续增补在此追加条目，不递增版本号。

---

## [0.1.0] - 2026-11-18 · 全新基线

> 本条目为 v0.1.0 干净基线的初始记录：以 2026-11-18 时点的最新代码为准，清理历史版本痕迹与垃圾文件、
> 订正文档与当前实现的一致性，并重建干净的版本基线（Git 历史自本条目起算）。
> 基线包含此前全部功能积累（六层流水线 + 发布链路 + 租户用户体系 + 六轮同类项目借鉴落地成果）。

### 基线功能面（以代码为准，详见 README / ARCHITECTURE）

- **三种形态**：Node CLI + HTTP 控制台（`doubao_session_tool.mjs`，单文件 ESM 零依赖，17 个子命令、
  42 条路由——口径「路径判定分支去重」）、Python Tk GUI 单机版（`doubao_gui/`，数据格式与 Node 互通）、
  Docker Compose 服务器版（内置 Chromium + Xvfb + noVNC，容器非 root）。
- **六层流水线**：采集 → 爬取 → 解析 → 渲染 → 验证 → 清理；mock / CDP 真实网页 / 控制台窗口三种运行模式；
  `batch` 分批全自动（显式三态账本断点续跑）；白名单与「仅 verified 可删」删除红线。
- **发布链路**：导出 Markdown → WordPress 区块编辑器（Gutenberg）文章，图片自动转存 MinIO 直链
  （`publish` / `wordpress_publish.mjs` 零依赖引擎 + Python 同构 `doubao_gui/publish_wp.py`）。
- **访问控制 L0–L4 五层 + 租户用户体系**：绑定/同源/鉴权/租户 ACL/入参边界；用户↔账号 1:1 绑定独立工作区、
  操作审计、管理员闸（fail-closed）、深度重置口令复核服务端硬闸。
- **控制台两区域八页**「墨玉 · 暖杏」视觉体系；05 发布页、08 系统管理（通知/下载包保留等配置保存即生效）。
- **任务通知 webhook**（ntfy / JSON 格式，URL 出口脱敏、fail-closed）、**下载包保留策略**（`keepDownloads`
  按账号独立施策）、**台账多词 AND 搜索**、**导出物聚合统计与软告警**、**定时发布倒计时**。
- 零第三方依赖（Node 端）；Python 端唯一依赖 `websocket-client>=1.6,<2`。

### 基线清理（2026-11-18 会话执行）

- **删除垃圾与缓存**：`doubao_gui/` 及五个分包下全部 `__pycache__/`（15 个 .pyc）；根目录空目录 `runtime/`。
- **删除旧版本文档残留**（docs/ 下 10 篇）：`ACCEPTANCE-v0.1.0-legacy-20261004.md`、`RELEASE-v0.1.0-legacy-20261004.md`、
  `README/DEPLOY/USAGE/BUGFIX/OPTIMIZATION/RELEASE/SECURITY-v1.0.0.md` 七篇、`SECURITY-v1.1.0.md`。
- **删除过期快照**：根目录 `HANDOVER.md`（2026-09-27 交接快照，头部已标注「严重过期、仅供考古」）；
  同步从 `scripts/make_release.mjs` INCLUDE_FILES 与 `docs/DEPLOY-v0.1.0.md` §3.4 替换源文件列表移除。
- **.gitignore**：移除失效例外 `!doubao_session_tool.mjs.bak-presplit`（该备份文件与引用它的两篇 legacy 文档均已不存在）。
- **文档对齐**：README 目录树按当前仓库实际文件重列（移除本仓库不存在的 src/、templates/、release/ 等），
  文档索引补齐 docs/ 全部 18 篇；ARCHITECTURE / SECURITY / RELEASE / OPTIMIZATION / ACCEPTANCE /
  导出归档Git化指南等修复指向已删文档的死链与过时表述；历史记录类文档（BUGFIX、调研清单）加「历史时点记录」注记
  而不改写其内容。
- **保留**：六轮同类项目调研清单（跨会话「已调研项目」去重基线）、用户管理需求/设计两篇（被 ARCHITECTURE §4.8 引用）、
  全部门禁/冒烟/自测脚本（selftest、check_fe、fe_idcheck、fe_tabcheck、test_publish_unit、smoke 系列、
  docs_truth_check 等——它们是质量门禁，非可删测试残留）。

### 门禁与实测（2026-11-18 基线会话实跑；以实跑为准，未实跑项如实标注）

- `node --check`（主文件 / wordpress_publish.mjs / make_release.mjs）SYNTAX_OK；
  `node doubao_session_tool.mjs selftest` 全过；`py -X utf8 doubao_gui/selftest.py` 全过；
  `node check_fe.mjs`、`node scripts/fe_idcheck.mjs`、`node scripts/fe_tabcheck.mjs`、
  `node scripts/test_publish_unit.mjs`、`node scripts/smoke_serve.mjs`、`node scripts/smoke_tenant.mjs`、
  `py -X utf8 doubao_gui/smoke_gui.py`、`py -X utf8 doubao_gui/dl_smoke.py`、
  `node scripts/docs_truth_check.mjs` 全部通过（逐项结果见 README「版本」节）。
- 未实跑项（如实）：`test_publish_e2e.mjs` / `test_publish_e2e.py` / `smoke_publish_serve.mjs`（需真实 WP/MinIO 外网）、
  `test_traversal_guard.mjs`（需发布配置）、Docker 容器实跑（本机无 docker）、PyInstaller exe 重打包。

### 版本基线

- `TOOL_VERSION = "0.1.0"`（Node `doubao_session_tool.mjs` 与 Python `doubao_gui/setting.py` 双端一致）。
- Git 历史自本基线重建：`git init` + 初始提交 + 标签 `v0.1.0`；此前历史（含旧版本痕迹）不再保留。
