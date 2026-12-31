# DSH 版本改动与实现状态

> Date: 2026-12-31 | Status: draft

---

## 1. 概述

本目录归档 DeepSeek Harness（DSH）`0.2.3-alpha` 系列版本的改动与实现状态，供 `dsh-jing-tui` 评估升级范围与适配工作。内容以 DSH 官方发布说明为权威来源，并结合本机隔离安装的 DSH 包内文档与依赖清单进行核对。

当前已归档版本：

| 版本 | 基线 | 发布日期 | 说明文档 | 结论摘要 |
|---|---|---|---|---|
| `v0.2.3-alpha.1` | `v0.2.2-rc.5` | 2026-11-22 | [dsh-v0.2.3-alpha.1.md](./dsh-v0.2.3-alpha.1.md) | 按官方顺序逐项核对新增功能、体验优化、问题修复与其他变更，包含实验性识别、TUI 适用性分类和待办缺口 |
| `v0.2.3-alpha.2` | `v0.2.3-alpha.1` | 2026-11-22 | [dsh-v0.2.3-alpha.2.md](./dsh-v0.2.3-alpha.2.md) | 仅 1 条其他变更：Node.js 门槛提升至 `^24.22.3 \|\| >=26.13.1`；无新增功能、体验优化或问题修复 |
| `v0.2.3-alpha.3` | `v0.2.3-alpha.2` | 2026-11-28 | [dsh-v0.2.3-alpha.3.md](./dsh-v0.2.3-alpha.3.md) | 63 条官方改动逐项核对；依赖对齐、预设与组合迁移、文档/CI 同步及隔离 alpha.3 contract/PTY smoke 已完成；剩余 TUI 功能缺口（2.1、2.2、2.6、2.10、2.12）与部分真实模型/Office/PTC 运行态验收 |

---

## 2. 来源

- [DSH v0.2.3-alpha.1 官方发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.1)
- [DSH v0.2.3-alpha.2 官方发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.2)
- [DSH v0.2.3-alpha.3 官方发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.3)
- [v0.2.2-rc.5...v0.2.3-alpha.1 完整变更](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.2-rc.5...dsh-v0.2.3-alpha.1)
- [v0.2.3-alpha.1...v0.2.3-alpha.2 完整变更](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.3-alpha.1...dsh-v0.2.3-alpha.2)
- [v0.2.3-alpha.2...v0.2.3-alpha.3 完整变更](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.3-alpha.2...dsh-v0.2.3-alpha.3)

> 核查环境：Node.js `v24.22.3`；隔离安装前缀 `$HOME/.local/dsh/0.2.3-alpha.3`（另有 `0.2.3-alpha.2` 与全局 `0.2.2-rc.5` 安装）；`alpha.3` 文档对比基线为 `v0.2.3-alpha.2`。
