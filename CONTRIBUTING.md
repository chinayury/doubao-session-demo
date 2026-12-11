# 贡献指南

感谢你关注豆包会话工坊！我们欢迎 Bug 修复、文档改进、测试补充与使用案例分享。

## 开发环境

- Node.js ≥ 21
- Python ≥ 3.9
- Windows 使用 `py` 启动 Python；其他平台可使用 `python3`

```bash
py -m pip install -r requirements.txt
```

Node 端保持零第三方依赖；Python 端唯一依赖为 `websocket-client`。新增依赖请先创建 Issue 讨论。

## 本地验证

提交前请至少运行：

```bash
node --check doubao_session_tool.mjs
node --check check_fe.mjs
node doubao_session_tool.mjs selftest
py -X utf8 doubao_gui/selftest.py
node check_fe.mjs
node scripts/fe_idcheck.mjs
node scripts/fe_tabcheck.mjs
node scripts/test_publish_unit.mjs
node scripts/smoke_serve.mjs
node scripts/smoke_tenant.mjs
py -X utf8 doubao_gui/smoke_gui.py
py -X utf8 doubao_gui/dl_smoke.py
node scripts/docs_truth_check.mjs
```

修改发布脚本时，还请运行 `node scripts/make_release.mjs` 并核对 SHA-256。

## 代码约定

- Node 主文件 `doubao_session_tool.mjs` 是唯一源码事实源。
- 内嵌前端 `CONSOLE_HTML` 手改时禁止 ASCII 单引号；新增 HTML id 必须同步 JS `IDS`。
- 新增参数必须保持历史默认行为兼容。
- 所有异常必须捕获并给出可读提示。
- 文档与代码同步更新；CHANGELOG 只追加，不修改历史条目。

## 提交信息

使用 Conventional Commits，例如：

```text
fix: 修复 ZIP 清单路径校验
feat: 新增导出包恢复验证
docs: 更新 Docker 部署说明
```

请勿在提交信息中暴露凭据、服务器地址或个人隐私信息。

## 安全问题

请勿在公开 Issue 中提交真实 Cookie、Token、口令或账号数据。安全问题请通过私密渠道联系维护者，并在修复前不要公开细节。
