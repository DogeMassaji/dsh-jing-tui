# DSH v0.2.3-alpha.2 版本改动与实现状态

> Date: 2026-12-31 | Status: draft
> 来源：[DSH v0.2.3-alpha.2 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.2)；对比：[v0.2.3-alpha.1...v0.2.3-alpha.2](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.3-alpha.1...dsh-v0.2.3-alpha.2)；本系列上一版本：[dsh-v0.2.3-alpha.1.md](./dsh-v0.2.3-alpha.1.md)

---

## 结论与判定口径

`v0.2.3-alpha.2` 官方发布说明只有 1 条“其他变更”：将 Node.js 版本要求调整为 `24.22.3` 或 `26.13.1` 及以上；没有新增功能、体验优化或问题修复条目。本项目已完成 Node.js、DSH 与 Cordis 的基线对齐，并用隔离安装的 `dsh-0.2.3-alpha.2` 完成验证。`alpha.1` 因 `cordis-plugin-loader` 缺少 `EntryValidationError` 导出在本机无法启动，`alpha.2` 可正常启动，因此本系列以 `alpha.2` 作为运行核对基线；`alpha.1` 的全部功能与接口改动见 [dsh-v0.2.3-alpha.1.md](./dsh-v0.2.3-alpha.1.md)。

- ✅ 已完成：本项目代码/配置/测试/验收完成
- 🟨 部分完成：有部分改动，但文档要求未全部满足或未完成运行态验收
- 🟥 未完成：未实现、未接入或未验证
- ⏸️ 不做：当前项目不实现该场景，本次不改动
- 🧪 实验性：DSH 官方发布说明标注为实验性的功能，或实现包/组合包明确以 `experimental` 提供的功能（在本项目中统一标为 ⏸️ 不做）

---

## 版本基线（`0.2.3-alpha.2`）

| 改动项 | 状态 | 当前实际情况 |
|---|---|---|
| Node.js 要求改为 `^24.22.3 \|\| >=26.13.1` | ✅ | 已更新 `package.json`、README、功能目录、CI；真实验证环境为 Node `v24.22.3` |
| DSH 与 Cordis 依赖对齐 | ✅ | `package.json`、`package-lock.json`、`@deepseek-ai/cordis`（4.2.1）及全部 `@deepseek-ai/dsh-*` 已对齐 `0.2.3-alpha.2` |
| 使用可启动的 `alpha.2` 作为基线 | ✅ | 已用隔离安装的 `dsh-0.2.3-alpha.2` 跑通 contract、PTY smoke 和 `--dump-config` |
| 文档 / README / CI 同步 Node 与 DSH 版本 | ✅ | 已完成 |
| `alpha.2` 升级影响整体 | ✅ | Node / DSH / Cordis / 启动基线已完成；`alpha.1` 的破坏性变更与待验收项（含 4.3、4.5、4.9.1 的人工验证）均已完成，见 [dsh-v0.2.3-alpha.1.md](./dsh-v0.2.3-alpha.1.md) 各表状态 |

### 实验性功能一览

本版本官方发布说明只有 1 条其他变更，未标注实验性功能；本次核对也未发现由 `experimental` 实现包提供的新增能力。

---

## 1. 新增功能

官方发布说明没有“新增功能”条目，本版本不涉及 TUI 新增功能适配。

---

## 2. 体验优化

官方发布说明没有“体验优化”条目，本版本不涉及 TUI 体验优化适配。

---

## 3. 问题修复

官方发布说明没有“问题修复”条目，本版本不涉及 TUI 问题修复适配。

---

## 4. 其他变更

| 序号 | 官方条目 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1 | 调整 Node.js 版本要求为 24.22.3，26.13.1 及以上版本 | ✅ | DSH 要求 `^24.22.3 \|\| >=26.13.1`；本项目 `package.json` 的 `engines.node`、README、功能目录、CI 已同步，验证环境 Node `v24.22.3`；`dsh-0.2.3-alpha.2 --version` 正常，隔离安装下契约与 PTY 冒烟验证通过 |
