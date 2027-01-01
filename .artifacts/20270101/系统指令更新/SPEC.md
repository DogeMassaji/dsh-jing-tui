# SPEC - 系统指令更新

> Date: 2027-01-01 | Status: agreed

## 1. Goal

在 TUI 对话中按来源展示会话内的系统指令更新，让用户在长会话中看到系统提示词何时、因哪些来源发生了变化，并可展开查看变化详情与文本。

## 2. Users and scenarios

- 使用 TUI 进行长会话、工作区指令/技能/上下文注入变化、压缩重建或工具与技能动态调整的用户。
- 用户在会话进行中或恢复历史会话时，能从 transcript 的对应位置看到一条系统提示词更新记录，折叠态即可辨认更新涉及哪些来源，展开后了解每个来源是新增、更新、清空、重排还是移除，以及对应的说明与文本。

## 3. Scope

**References**:
- `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` §2 的 `2.1.1` 行（系统指令更新现状与 TUI 缺口）。
- `docs/feature-catalog/03-transcript.md` 及 `docs/feature-catalog/zh-CN/03-transcript.md`（现有 transcript 展示与交互约定）。

**Do**:
- 折叠会话事件中的 `system/message` 更新：仅将“此前已有非空系统提示词后追加的 `system/message`”识别为会话内更新，并在 transcript 中按事件顺序生成独立的更新条目。
- 按来源保留更新数据：`reset` 标记、未归属到来源的顶层 notices、各来源变化（`added` / `updated` / `cleared` / `reordered` / `removed` / `unchanged`）、来源 notice 与来源文本。
- 兼容不带来源元数据的旧式整段系统提示词更新：仍显示更新条目，展开时显示完整提示词文本。
- 折叠态头部显示本地化标题与更新来源摘要（最多两个来源时显示来源名，超过两个时显示来源数量）；展开态按来源显示 reset 提示、顶层 notices、来源变化标题、来源 notices 与非空来源文本。
- 更新条目默认折叠，鼠标左键无修饰键点击头部整行切换折叠/展开；折叠状态为会话内临时视图状态，不写设置或会话文件，切换会话后清空。
- 更新条目始终显示，不随 `steps view` 的步骤收起而隐藏，不计入步骤数。
- 外部文本在渲染与折行前清洗并按宽度限制，颜色关闭时不输出 ANSI；所有用户可见文案走 i18n（英文目录）。
- 更新功能文档与版本状态表，使 2.1.1 的状态与实际实现、测试一致。

**Don't**:
- 不显示初始完整系统提示词；只显示会话内更新。
- 不渲染 `developer/message`（工具增删等模型可见增量），不实现 Trajectory 视图（对应 2.1.2，本版本按 `⏸️` 处理）。
- 不实现或改动 2.2、2.6.1、2.10、2.12 等其他未完成的 TUI 功能缺口。
- 不修改 DSH 宿主包、预设、bundle 组合或 profile 配置。
- 不为系统提示词更新新增全局快捷键、复制按钮、持久化折叠偏好或会话记录。
- 不改变步骤计数、turn 编号、User/Assistant 复制候选、`/tree` 或 `/fork` 的既有行为。

## 4. Acceptance criteria

- **A1**：折叠初始与替换事件：仅出现初始 `system/message` 或带 `surfaceOp` 替换（如压缩重建）的 `system/message` 时，transcript 不产生系统提示词更新条目；此前已有非空系统提示词后追加的 `system/message` 才产生更新条目（后续替换之后再次追加同样产生）。
- **A2**：按来源折叠：带来源元数据的更新条目保留来源变化及其顺序、每个来源的 notice、非空来源文本、顶层 notices 与 `reset` 标记；仅含来源变化（新增/清空/重排/移除）而没有整体提示词文本的更新仍会生成并可展开查看对应来源变化。更新条目位于该事件在 transcript 中的原始顺序位置，历史重放与会话恢复得到一致结果，重复事件按 seq 幂等。
- **A3**：折叠态渲染：头部显示本地化标题，并在有来源名时显示来源摘要（1–2 个来源显示来源名，超过 2 个显示来源数量）；默认只显示一行头部，不显示来源文本或 notice 内容。
- **A4**：展开态渲染：显示 `reset` 时的本地化提示、顶层 notices、每个来源的本地化变化标题（含来源名）、来源 notices 与非空来源文本；旧式无来源元数据的更新显示完整提示词文本；多行文本保留真实换行。
- **A5**：交互与视图状态：左键无修饰点击更新头部整行切换该条目的折叠/展开；右键、带修饰键、拖拽/按下/滚轮、点击展开后的正文不触发切换；切换会话后折叠状态清空；同一更新条目在重绘或同会话重渲染后保持当前折叠状态。
- **A6**：与步骤/复制隔离：无论 `steps view` 为 `after turn`、`always fold` 还是 `always show`，系统提示词更新条目始终可见且不计入 `Show steps (N)` 的 N；不产生 User/Assistant 复制按钮，也不进入复制标签候选。
- **A7**：宽度、安全与 i18n：在窄宽度（如 80/40/12 列）及宽背景下所有渲染行可见宽度不超过终端宽度；外部文本中的 ANSI 转义和控制字符被清洗；颜色关闭时输出不含 ANSI；新增文案全部来自 i18n 目录且 `test/i18n.test.ts` 通过。
- **A8**：文档与门禁：`docs/feature-catalog/03-transcript.md`、`docs/feature-catalog/zh-CN/03-transcript.md` 增补系统提示词更新的行为说明；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 的 2.1.1 状态及相应测试期望更新为与实际实现一致（不虚标未做的运行态验收）；`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check` 全部退出码 0。

## 5. Constraints

- 仅使用 TUI 现有技术栈与分层：事件折叠在 `src/adapters/dsh/`，公共类型在 `src/core/transcript/`，渲染在 `src/ui/`，文案在 `src/i18n/`；遵守 `scripts/check-arch.ts` 的层级约束。
- 不新增运行时依赖，不导入 `@deepseek-ai/dsh-client-*` 或 Web 客户端包；宿主事件类型来自既有 `@deepseek-ai/dsh-session` 开发依赖。
- 与 DSH `0.2.3-alpha.3` 的 `SystemMessage` / `SystemPromptSectionState` / `SystemMessageSections` 语义对齐：旧式无 section 元数据事件必须安全兼容，畸形事件不得使折叠崩溃或产生空更新块。
- 保持现有 TUI 纯文本、无边框、弱色/强调色配色风格；交互遵循现有鼠标命中规则（仅无修饰左键，点击不抢编辑器焦点、不写会话或设置）。
- 折叠态/展开态名称、图标与配色遵循现有 Todo / Tool 卡片模式，并保持 i18n 占位符检查通过。

## 6. Assumptions and open questions

| Assumption | Basis | Status (confirmed / unverified) |
|---|---|---|
| 只显示会话内系统指令更新，初始完整系统提示词继续隐藏；折叠态列来源、展开看按来源详情 | 用户回答选择方案一 | confirmed |
| `developer/message` 属于工具增删增量而非系统指令更新，不在 2.1.1 范围内显示 | 宿主 `DeveloperMessage` 注释与 2.1.2 轨迹条目职责划分 | unverified |
| 无来源元数据的旧式系统提示词更新展开显示完整文本 | 宿主 `SystemPromptRow` 的 opaque 回退语义 | unverified |
| 超过两个来源时折叠态显示本地化来源数量摘要（而非全部列出） | 宿主 `SystemPromptRow` 的 `>2 sources` 摘要行为 | unverified |
| 系统提示词更新默认折叠；折叠状态按会话临时保存并在切换会话时清空 | 与现有 Todo 折叠状态模式保持一致 | unverified |
| 文档中 2.1.1 可标为 `✅`（实现与自动化测试完成），无需额外真实模型运行态验收，因为该展示完全由持久化事件驱动 | 版本状态口径与可复现事件折叠测试 | unverified |
