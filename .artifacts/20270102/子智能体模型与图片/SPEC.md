# SPEC - 子智能体模型切换与图片附件

> Date: 2027-01-02 | Status: agreed

## 1. Goal

让 TUI 中进入的子智能体会话像主会话一样支持切换模型/推理强度和发送图片附件，并通过 DSH alpha.3 宿主的子智能体控制接口生效，同时保持只读子智能体只读且不修改全局默认模型。

## 2. Users and scenarios

- 在 TUI 中通过 `/subagents` 进入可续聊（`continuable`）子智能体（包括运行中的 live 子智能体和冷历史快照）并继续对话的用户。
- 用户希望在不离开子智能体会话的情况下用 `/model`、`/provider` 的「Choose model」或 `/effort` 切换该子智能体的模型/推理强度，像主会话一样在状态栏看到当前模型与 `next request` 标记。
- 用户在子智能体会话中粘贴/附加图片并发送（可带文字或仅图片），希望与主会话一样得到模型不支持图片、附件被宿主拒绝或附件服务不可用时的明确错误提示，并且失败时不丢失草稿与待发送图片。
- 维护者需要版本状态文档与功能目录如实反映 2.2 行已从 TUI 缺口变为已实现，并保留只读子智能体、其他未完项与实验性条目的既有口径。

## 3. Scope

**References**:
- `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` §2 的 `2.2` 行及「结论与判定口径」「版本基线」中的 TUI 缺口与整体状态描述。
- `docs/feature-catalog/08-background-view.md` §8.4 及 `docs/feature-catalog/zh-CN/08-background-view.md` 对应章节（子智能体进入与续聊约定）。
- `docs/feature-catalog/04-input-completion-and-attachments.md` §4.4、`docs/feature-catalog/zh-CN/04-input-completion-and-attachments.md` 对应章节（图片附件发送约定）。
- `docs/feature-catalog/09-models-providers-and-accounts.md` §9.1–§9.2 及 `docs/feature-catalog/zh-CN/09-models-providers-and-accounts.md` 对应章节（`/model`、`/effort` 应用约定）。
- 宿主 `@deepseek-ai/dsh-subagent@0.2.3-alpha.3` 的 `SubagentRuntime.prompt` / `selectModelByUser`、`SubagentManager.deliverPrompt` / `selectModel` 与 `control.ts` 的失败码语义。

**Do**:
- 在子智能体会话（live 借用的子智能体 Agent 与冷历史快照）中，把 `/model`、`/provider` 的「Choose model」和 `/effort` 的模型/强度应用路由到宿主 `subagents.selectModelByUser`，请求携带 `childSessionId`、完整 `provider`/`model`/可选 `reasoningEffort`；成功后立即更新该子智能体的当前选择与状态栏（运行中显示 `next request`），失败时保留原选择并给出明确提示。
- 子智能体模型切换只作用于当前子智能体，不写入 DSH 全局默认模型；主会话的模型选择仍保持原有行为（更新会话并保存全局默认）。
- 冷子智能体的持久化历史若记录了 `model/selection`，进入后状态栏与模型选择器的当前标记显示该选择；切换后显示新选择。
- 只读子智能体（`one-shot` 或未知模式）不能切换模型：操作被拒绝或由宿主拒绝，不改变当前模型、不写全局默认、不直接改写其 Agent 模型，并显示失败提示。
- 允许 `continuable` 子智能体（live 或冷快照）随消息发送图片附件：通过宿主 `subagents.prompt` 的 `content` 以「文字在前、图片按附件条顺序」发送宿主约定的 text/image 编码片段（图片含 `mediaType`、base64 `data` 与可选 `name`），由宿主完成附件准入与模型图片能力校验；`interject`/`queue` 仍映射为 `steer`/`queue`。
- 子智能体图片发送成功后的待发送图片清理、失败时草稿与待发送图片保留沿用主会话规则；仅移除本次成功发送快照中的图片。
- 把子智能体图片路由中宿主返回的图片相关失败映射为与主会话一致的可见提示：模型不支持图片时显示 `The current model does not support image input.`，其他附件准入失败显示 `Could not attach the image: {reason}`；不再向用户显示「子智能体只接受文本」的旧限制提示。
- 保持只读子智能体对文字与图片的拒绝行为不变（不调用宿主 prompt，不丢草稿/图片）。
- 同步更新功能目录 08/04/09 中英文文档、版本改动文档 2.2 行及其结论/缺口描述、版本目录摘要，以及版本状态测试期望；不得虚标未做的运行态验收。

**Don't**:
- 不改变主会话的发送、图片准入与模型切换行为（除共享代码抽取外行为保持一致）。
- 不新增文件附件支持、附件选择 UI 或新的快捷键。
- 不实现 2.6.1、2.10、2.12 等其他 TUI 缺口，也不改动实验性条目和其他章节状态。
- 不修改 DSH 宿主包、`package.json`/锁文件依赖、预设、bundle 组合或 profile 配置。
- 不把子智能体的模型选择写成 DSH 全局默认模型，也不修改 `agentDefaultModel` 的持久化规则。
- 不新增运行时依赖，不导入 `@deepseek-ai/dsh-client-*`、React 或 Web 客户端包。
- 不实现冷子智能体模型选择成功后的自动激活/重绑；仍保持「首次 prompt 接受后再重绑 live」的既有行为。

## 4. Acceptance criteria

- **A1**：live `continuable` 子智能体会话中通过 `/model` 选择 provider/model/effort 时，TUI 调用宿主 `subagents.selectModelByUser` 且请求包含该子智能体 `childSessionId` 与完整选择；成功后状态栏模型立即更新（子智能体运行中时带 `next request`），再次打开模型选择器显示 `[current]`，且不保存全局默认模型。
- **A2**：失败与只读路径：`selectModelByUser` 缺失或拒绝时，`/model`、`/provider` 的 Choose model、`/effort` 均保留原模型/强度、不保存全局默认，并显示包含原因的失败提示；只读子智能体（one-shot/未知模式）不能切换模型，不调用直接改写 Agent 模型、不改变状态与全局默认。
- **A3**：冷 `continuable` 子智能体快照：进入时若持久化事件末尾存在 `model/selection`，状态栏与模型选择器显示该选择；通过 `/model` 或 `/effort` 切换时同样调用宿主 `subagents.selectModelByUser`（携带该 child session id），成功后本地状态与模型选择器当前标记立即更新，且不写全局默认。
- **A4**：live 子智能体发送图片：`adapter.send`/TUI 提交通过宿主 `subagents.prompt` 发送 `content`，文字在前、图片按附件条顺序编码为 base64 图片片段（含 `mediaType` 与可选 `name`），`interject` → `steer`、`queue` → `queue`；成功后只移除本次发送快照的图片，发送失败时草稿与图片保留。
- **A5**：冷 `continuable` 子智能体快照同样支持 A4 的图片发送并通过同一宿主 prompt 路由；冷子智能体首次 prompt 被接受后仍按既有契约重绑 live，重绑结果与发送后的内容/视图保持一致；只读子智能体拒绝文字和图片发送，不调用 prompt，不丢草稿与图片。
- **A6**：子智能体图片路由的宿主失败映射与提示：宿主返回模型不支持图片时展示 `The current model does not support image input.`，其他附件准入拒绝展示 `Could not attach the image: <reason>`；不再出现旧的子智能体仅支持文本的提示，且不把图片发送到未准入的其它路由。
- **A7**：文档与门禁：`docs/feature-catalog/08-background-view.md`、`docs/feature-catalog/zh-CN/08-background-view.md`、`docs/feature-catalog/04-input-completion-and-attachments.md`、`docs/feature-catalog/zh-CN/04-input-completion-and-attachments.md`、`docs/feature-catalog/09-models-providers-and-accounts.md`、`docs/feature-catalog/zh-CN/09-models-providers-and-accounts.md` 及 `docs/version-changes/v0.1.1/README.md` 的行为说明更新为与实际一致；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 的 2.2 状态、结论缺口与整体描述不再将 2.2 列为未实现缺口，并如实记录测试证据；`test/version-change-docs.test.ts` 与现有 i18n 测试同步；`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check` 全部退出码 0。

## 5. Constraints

- 仅使用 TUI 现有技术栈与分层（`scripts/check-arch.ts`）：宿主服务以 `src/core/ports/services.ts` 的结构化接口接入，不新增对 `@deepseek-ai/dsh-subagent` 的运行时或开发依赖导入。
- 与 DSH `0.2.3-alpha.3` 宿主 API 对齐：`SubagentRuntime.prompt(request, signal)` 的 `content` 仅接收 text 与 base64 image 片段；`selectModelByUser(request, signal)` 返回 `{ selected }`；错误为结构化远程错误（如 `subagent/attachment-invalid` + `details.reason`、`subagent/model-unavailable`、`subagent/not-resumable` 等），TUI 以结构化属性识别，不依赖 `instanceof`。
- 保持现有 TUI 纯文本/无边框/弱色风格与 i18n 约定：所有新增或保留的用户可见文案走英文目录，`test/i18n.test.ts` 通过；不引入硬编码英文/中文 UI 文案。
- 保持现有只读子智能体、会话切换事务、重绑 live、父会话 park 与交互归属行为，不扩展会话导航语义。
- 不新增第三方依赖；图片编码使用现有 `Buffer`/既有 `buildPromptParts` 流程；不改动主会话的本地附件准入顺序与错误类型行为。

## 6. Assumptions and open questions

| Assumption | Basis | Status (confirmed / unverified) |
|---|---|---|
| 子智能体模型切换统一走宿主 `subagents.selectModelByUser`（live 与冷快照均如此），不直接调用子智能体 Agent 的 `model.select` | 版本文档 2.2 缺口描述与宿主 `SubagentRuntime.selectModelByUser` 的授权/持久化语义 | confirmed |
| 子智能体模型切换不写 DSH 全局默认模型，只作用于该子智能体 | 宿主 `selectModelByUser` 注释明确 "No message or global default is changed" | confirmed |
| 宿主 `subagents.prompt` 负责子智能体图片片段准入与图片模型能力校验，TUI 不先调用本地 `admissions.admitPromptContent` | 宿主 `SubagentRuntime.prompt` 与 `SubagentManager.deliverPrompt` 源码 | confirmed |
| 冷 `continuable` 子智能体快照也应支持模型切换与图片发送，并在首次 prompt 接受后按既有路径重绑 live | 版本条目面向所有子智能体输入；现有冷快照续聊契约；用户确认按此方向继续 | confirmed |
| 只读子智能体（one-shot/未知模式）应拒绝模型切换并保持只读，而非仅依赖静默空操作 | 宿主 `rejectModelSelection` 将 one-shot 归为不支持模型选择；用户确认按此方向继续 | confirmed |
| 自动化事件/适配器/应用测试足以作为 2.2 的实现证据，无需额外真实模型在线运行验收即可在版本表中标为完成 | 参考 2.1.1 的版本状态口径与本条目输入路由可被模拟宿主覆盖；用户确认按此方向继续 | confirmed |
