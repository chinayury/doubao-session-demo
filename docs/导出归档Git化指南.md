# 导出归档 Git 化指南

> 用 git 仓库管理本工具的会话导出物：可 diff、可回滚、可审计「谁在何时导出/发布了哪个版本」。
> 本指南为使用建议（文档级），不改变任何代码行为。内容依据 v0.1.0 实际导出实现编写
> （导出 `cmdExport`、渲染、存储各层——实现均在主文件 `doubao_session_tool.mjs` 内，按符号检索定位）。

## 1. 导出物布局（实测）

每次 `export` 成功后，工作区内形成如下结构：

```
<工作区根>/
├── manifest.json            # 全部会话记录（status/files/export_dir/message_count/updated_at 等）
├── cloud_sessions.json      # 云端会话台账（scan 写入）
├── links.txt                # 会话链接清单（init 生成）
└── exports/                 # 导出根目录（每会话一个子目录）
    └── <会话标题安全名>/
        ├── .session_id      # 会话 ID 标记（同名目录冲突判定用）
        ├── <会话标题安全名>.md    # Markdown 版（导出正文）
        └── <会话标题安全名>.html  # HTML 版（导出正文）
```

- **同名冲突保护**：目录已存在且 `.session_id` 与当前会话不一致（或标记缺失）时，目录名自动追加
  `-<会话ID>` 后缀，避免两个会话互相覆盖（v1.0.0 修复行为）。
- **Markdown 形态**：头部为引用块元信息（来源 URL / 消息数 / 导出时间 / 生成版本），正文按
  `## 序号. 👤 用户 / 🤖 豆包 AI` 分节、`---` 分隔；图片以原始 URL 引用（转存/改写发生在发布链路，不落在导出文件）。
- 发布链路以 `manifest.json` 中 `status ∈ {exported, verified}` 且 `files.md` 存在的记录为待发布事实源。
- 下载导出 ZIP 时，包根 `manifest.json` 是便携清单，不是上面这份工作区状态账本；工作区整包则额外使用 `portable-manifest.json`，避免覆盖状态账本。便携清单可用于核对文件集合与 SHA-256。
- 恢复前可运行 `node doubao_session_tool.mjs verify-package <zip路径> --deep`：校验通过后会在系统临时目录恢复并验证，`finally` 清理临时目录，结果写入 `verification.json`。

## 2. git 化三步

```bash
cd <工作区根>
git init
# 选用下面 3.1 或 3.2 的 .gitignore 策略
git add .
git commit -m "archive: 导出基线（含 N 个会话）"
```

## 3. .gitignore 策略（二选一）

### 3.1 模式 A：全量入库（推荐个人归档/审计场景）

```gitignore
# 只排除运行期临时物
*.tmp
.tmp/
```

- 优点：导出物、清单、发布结果全部进历史，任何时点可回滚、可 diff。
- 代价：仓库体积随会话数与图片外链（URL 仅存引用，不存图体）增长可控。

### 3.2 模式 B：只入库清单与发布产物（推荐发布流水线场景）

```gitignore
# 导出正文不入库，只保留台账与清单
exports/
```

- 优点：仓库轻量，`manifest.json`/`cloud_sessions.json` 的每次变更（状态流转、发布落盘）即是审计日志。
- 代价：正文需依赖导出动作本身可重现（重新 `crawl → export` 即可重建）。

## 4. diff 稳定性说明（如实）

- **稳定部分**：目录名/文件名取自 `safeFilename(会话标题)`，同一会话重复导出**不改变路径**；
  `.session_id` 内容不变；冲突后缀 `-<会话ID>` 一旦生成也稳定。
- **会变化的部分**：MD 头部引用块的「导出时间」与 HTML 内嵌时间戳在每次成功导出时重写
  （`renderMd`/`renderHtml` 以导出当时的 `nowStr()` 落盘）。因此**重导出同一会话必然产生 diff**——
  这是设计行为（导出时间反映最近一次成功导出），不是文件漂移。
- 建议：①导出后尽快提交，形成「一次导出一次 commit」的习惯；②重导出后用 `git diff exports/`
  审阅正文是否有实质变化（有 diff 且正文无变化 ⇒ diff 只来自时间戳行）；③不要把
  「时间戳行 diff」当作发布变更依据——发布链路按 manifest 状态与文件存在性判定。

## 5. 提交信息约定（建议）

```text
archive: 新增导出 <会话安全名>（<会话ID>）
publish: <会话安全名> → WP（post_id=<id>）
schedule: 定时发布第 N 批（每日 M 篇）
```

- 会话 ID 即 `.session_id` 内容；发布结果中的 post_id 以发布任务结果为准（写入 manifest/任务记录）。

## 6. 多租户形态

多租户（Node 控制台）下每个用户绑定独立工作区，「工作区整包下载」得到的压缩包解开后即上述布局，
可按本指南直接 `git init` 使用。

---
*本指南只描述与建议，不引入任何新命令或行为变更；文中路径/字段均出自当前源码实现。*
