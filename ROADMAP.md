# Roadmap

## 当前版本 v0.1.0

- [x] Node CLI、Web 控制台、Python GUI、Docker Compose
- [x] 采集 → 爬取 → 解析 → 渲染 → 验证 → 清理流水线
- [x] WordPress Gutenberg 发布与 MinIO 图片转存
- [x] 租户隔离、管理员 ACL、审计与口令保护
- [x] ZIP 便携清单、CRC/SHA-256、隔离恢复验证
- [x] 第三方声明、SPDX SBOM、可复现发布包

## 计划中

- [ ] 损坏 Chrome profile 的安全隔离与一次性重试
- [ ] 完整 Docker 镜像 SBOM 与签名发布包
- [ ] 英文 README 与英文用户手册
- [ ] 更多 AI 会话平台适配
- [ ] 更完善的真实 WP/MinIO 端到端测试矩阵

## 暂不实现

- 绕过平台登录、验证码或风控
- 未获授权的账号访问与数据采集
- 重型云端 SaaS 控制面
- 为单个功能引入大型运行时依赖

欢迎通过 Issue 提出建议，并说明使用场景与期望结果。
