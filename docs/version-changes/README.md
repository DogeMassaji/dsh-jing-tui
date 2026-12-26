# DSH 版本改动说明

> Date: 2026-12-26 | Status: verified

---

## 一、概述

本目录归档 DeepSeek Harness（DSH）`0.2.3-alpha` 系列版本的改动说明，供 `dsh-jing-tui` 评估升级范围与适配工作。内容以 DSH 官方发布说明为权威来源，并结合本机隔离安装的 `v0.2.3-alpha.1`、`v0.2.3-alpha.2` 包内文档与依赖清单进行核对。

当前已归档版本：

| 版本 | 基线 | 发布日期 | 说明文档 | 结论摘要 |
|---|---|---|---|---|
| `v0.2.3-alpha.1` | `v0.2.2-rc.5` | 2026-11-22 | [v0.2.3-alpha.1.md](./v0.2.3-alpha.1.md) | 产品功能大版本：代码审阅、时间线、远程登录、连接器账号与多项插件/会话接口变更 |
| `v0.2.3-alpha.2` | `v0.2.3-alpha.1` | 2026-11-22 | [v0.2.3-alpha.2.md](./v0.2.3-alpha.2.md) | 无新增用户功能；Node.js 门槛提升至 `^24.22.3 \|\| >=26.13.1`，并对齐依赖版本 |

---

## 二、阅读说明

- **新增功能**：官方发布说明中“新增功能”条目，以及“其他变更”中实际提供新能力的接口（如 `cua-mcp`、跨 Session 消息工具、按需加载 MCP 工具）。
- **体验优化与问题修复**：按主题归组，便于快速评估对 TUI 交互和状态呈现的影响。
- **迁移重点**：直接影响 Cordis 插件、Web/Desktop 客户端、工具实现与会话数据的破坏性变更。
- **本项目影响**：标注 `dsh-jing-tui` 当前锁定 `0.2.2-rc.5` 时升级需要注意的依赖、Node.js 与 API 变化。

---

## 三、权威来源

- [DSH v0.2.3-alpha.1 官方发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.1)
- [DSH v0.2.3-alpha.2 官方发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.2)
- [v0.2.2-rc.5...v0.2.3-alpha.1 完整变更](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.2-rc.5...dsh-v0.2.3-alpha.1)
- [v0.2.3-alpha.1...v0.2.3-alpha.2 完整变更](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.3-alpha.1...dsh-v0.2.3-alpha.2)

> 核查环境：Node.js `v24.22.3`；隔离安装前缀 `$HOME/.local/dsh/v0.2.3-alpha.1`、`$HOME/.local/dsh/v0.2.3-alpha.2`；对比基线为全局安装的 DSH `0.2.2-rc.5`。

---

## 结论

- `v0.2.3-alpha.1` 是功能与接口改动集中的版本，覆盖产品新功能、插件 API、工具错误结构、会话与 PTC 运行时，并引入大量需要迁移的破坏性变更。
- `v0.2.3-alpha.2` 没有功能和修复条目，主要是 Node.js 安全版本要求变更与 `cordis`/`dsh-*` 依赖对齐；在本机环境中，`alpha.1` 因缺少 `EntryValidationError` 导出无法启动，`alpha.2` 可正常执行 `--version`。
- 若 `dsh-jing-tui` 计划升级到 `0.2.3-alpha` 系列，应以 `v0.2.3-alpha.2` 为最低尝试版本，并同时处理 Node.js 版本、Cordis 版本、DSH 包版本锁定与迁移指南中的接口变更。
