# PLAN — 在 TUI 对话中按来源显示系统指令更新

> 日期：2027-01-01 | 依据：`.artifacts/20270101/系统指令更新/SPEC.md`（已批准）与 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` §2.1.1

## 1. 方案与关键决策

### 1.1 总体方案

- 在会话事件折叠阶段识别“会话内系统提示词更新”，把宿主 `system/message` 的来源元数据解析为与渲染无关的稳定数据，作为独立 transcript 条目插入事件原始位置；初始系统提示词、surface 替换（压缩重建）和畸形/无展示内容事件不生成条目。
- 渲染层复用现有 Todo / Tool 的折叠块 Presentation 方式：默认折叠的单行头部 + 点击展开的详情区；不引入新的全局快捷键或持久化设置。
- 文本、颜色、宽度清洗与折行沿用现有 `sanitizeLine`、`truncateToWidth`、`wrapTextWithAnsi` 与 `Theme`；所有文案进入 `src/i18n/en.ts`。
- 交互沿用现有 transcript 鼠标命中模型（仅无修饰左键），新增一个与 `todo` 类似的头部命中目标；折叠状态按条目 key 保存在 view 内，并随 `reset()`/`dispose()` 清空（即会话切换清空）。
- 同步更新功能目录 03 中英文文档与版本状态表 2.1.1；不改宿主包、预设、profile 或其它未完成条目。

### 1.2 关键决策

- **只显示更新，不显示初始完整提示词**：遵循用户选择；初始与替换事件只更新内部提示词状态，不生成可见条目。
- **更新判定与宿主 `inspectSystemPrompt` 对齐**：维护“当前保留的系统提示词节点”而非简单布尔值；追加消息之前存在至少一个非空保留节点才算更新；surface 替换移除被替换节点并插入新节点。这样压缩重建后是否继续显示更新与宿主一致。
- **数据保留结构化来源信息，不在渲染层解析原始事件**：折叠阶段保留 `reset`、顶层 notices、来源变化（动作、名称、文本、notices）与整体文本；渲染层只消费结构化视图，不依赖宿主 Web 包。
- **结构化更新与旧式整段更新共用条目**：无 `source.sections` 时回退为整段文本展示；有 `source.sections` 时按来源展示。仅 source-only（整体文本为空、仅清空/移除/重排来源）更新也要显示。
- **有可展示内容才建条目**：`system/message` 追加且符合更新条件后，只有整体文本非空或来源元数据/通知/reset 至少提供一项可展示内容时才插入条目；彻底空更新与畸形事件被安全跳过，但有效状态变化仍更新系统提示词跟踪。
- **折叠态来源摘要规则与宿主 `SystemPromptRow` 对齐**：按来源变化顺序取名称，1–2 个名称用 `, ` 连接；超过 2 个使用本地化 `{count} sections`；没有来源名称则不追加摘要分隔符。
- **详情顺序**：reset 提示、顶层 notices、各来源变化；每个来源内先本地化变化标题，再来源 notices，再非空来源文本。来源变化按所引用内容/notice 块的最早索引升序排列，顶层 notices 保持内容块原顺序。

### 1.3 共享契约

1. **事件折叠与更新判定**
   - 输入为 `SessionEvent` 的 `system/message`，按 `applySessionEvent` / `applySessionEvents` 现有公共折叠缝处理，重复 seq 幂等，批量与逐条结果一致。
   - `surfaceOp: 'append'` 的 `system/message` 仅当追加前当前保留的系统节点中存在非空文本时视为更新；初始（此前没有非空保留文本）追加不产生条目。
   - `surfaceOp: { op: 'replace', startSeq, endSeq }` 只更新保留节点，永不产生条目；若替换移除了所有非空节点，其后追加不视为更新；替换为新的非空提示词后其后追加仍视为更新。
   - 有效更新只有在存在可展示内容时生成条目；空内容且无来源元数据、或畸形 `data`/`content` 不抛异常、不生成空条目。
   - 更新条目位于该事件在 transcript 中的原始顺序位置；若发生在未关闭的 turn 中归属当前 turn，若 turn 未打开则按现有可见条目规则开启新 turn；不改变历史恢复结果。

2. **更新数据语义（折叠结果）**
   - 保留整体提示词文本（从 `content` 的文本块按 `\n\n` 连接并 trim，保留块内换行）。
   - 若 `message.source.sections` 存在，保留来源记录：解析 active/retired 状态、来源名、顺序、引用文本块与 notice 块索引，并保留每个来源的变化类别 `added | updated | cleared | reordered | removed | unchanged`（判定对齐宿主 `inspectSystemPrompt`：新增、文本变化、清空、仅顺序变化、retired、以及与当前生效状态相同则 unchanged）及来源 notices；保留顶层 `reset` 与未归属到任何来源的非空 notices（各自 trim）。
   - 来源变化的可见顺序为所引用内容/notice 块最早索引升序；顶层 notices 保持其内容块顺序。
   - 无 `source.sections` 的旧式更新：来源列表为空，整体文本用于展开正文。

3. **渲染契约（英文默认目录）**
   - 标题为 `System prompt update`；折叠/展开标记使用 `▸` / `▾`，与 Todo 头部风格一致。
   - 折叠态：单行头部，包含标记、标题，以及有来源名时的 ` · <summary>`；summary 为 1–2 个来源名按变化顺序用 `, ` 连接，或超过 2 个时的 `{count} sections`。不显示来源文本、notices 或详情。
   - 展开态：头部下依次显示 reset 文案 `Replaces all earlier instructions`（仅 reset 时）、顶层 notices、每个来源变化。来源变化标题使用：`Added {name}`、`Updated {name}`、`Cleared {name}`、`Reordered {name}`、`Removed {name}`、`Unchanged {name}`。每个标题下先列该来源 notices，再列非空来源文本；旧式无来源更新直接显示整体提示词文本。多行文本保留真实换行。
   - 详情内容按宽度折行/截断，保证所有行可见宽度不超过终端宽度；外部文本经过现有清洗流程，关闭颜色时不输出 ANSI。
   - 条目始终可见，不受 `steps view` / 步骤组折叠影响，不计入 `Show steps (N)`；不生成 `[copy]` 按钮，不进入复制标签候选。

4. **交互契约**
   - 新条目默认折叠。仅无修饰左键点击头部整行切换该条目折叠/展开；右键、带修饰键、press/drag/wheel、点击展开详情或其它区域不触发。
   - 同一会话内重渲染/状态更新保持该条目折叠状态（沿用条目 key）；view `reset()`/`dispose()`（会话切换）后恢复默认折叠。
   - 命中区域随展开/折叠与滚动布局更新；点击不抢编辑器焦点、不写会话或设置、不触发步骤组折叠。

5. **i18n 契约**
   - 新增所有可见文案的英文 key（标题、sections 计数、reset、六种变化标题），占位符与现有 `test/i18n.test.ts` 检查兼容；渲染层不得硬编码用户可见英文/中文文案。

6. **文档契约**
   - `docs/feature-catalog/03-transcript.md` 与 `docs/feature-catalog/zh-CN/03-transcript.md` 增加系统提示词更新块的行为说明（显示范围、折叠/展开内容、来源摘要、交互、不计步骤、不参与复制）。
   - `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 的 2.1.1 状态由 `🟥` 更新为与实际实现/证据一致的 `✅`（或无运行态验收时 `🟨`，但需说明剩余项），并从“TUI 明确缺口”列表中移除（若已无该缺口）；`test/version-change-docs.test.ts` 同步期望，继续保留其它未完成条目为 `🟥`。

### 1.4 公共观察缝与测试边界

- 折叠：`applySessionEvent` / `applySessionEvents`（`src/adapters/dsh/transcript-fold.ts`）输出 `TranscriptState`；测试通过构造宿主形状的 `system/message` 事件观察生成条目、顺序、幂等性与状态影响。
- 渲染与交互：`TranscriptView`（`setState`、`render`、`handleMouse`、`reset`）是主黑盒缝；通过折叠事件后渲染出的可见文本与点击行为断言 A1–A7。必要时可调用既有公共 `buildStepPlan`、`collectLabelCopyCandidates` 验证隔离性。
- i18n：默认 `en` 目录与现有 `test/i18n.test.ts` 自动覆盖；新测试断言渲染文案来自目录/切换目录仍生效。
- 不导入或断言实现内部 helper 名称、内部字段名（除非 `TranscriptState` 公共条目的既有公开字段模式已明确需要）；不 mock 被测单元。

## 2. 阶段拆分

### P1 系统提示词更新折叠、渲染与交互

- **Outcome**：TUI 能折叠会话内 `system/message` 更新并在 transcript 中以默认折叠、可点击展开的按来源更新块展示；初始提示词/替换事件不显示；步骤与复制隔离；i18n 完整；新增行为测试覆盖 A1–A7。
- **Depends on**: none
- **Parallel**：serial（涉及共享类型、i18n、折叠与视图文件）
- **Test scope**：`test/system-prompt-update.test.ts`（新建；可自包含事件构造 helper，不修改既有测试文件）
- **Impl scope**：`src/core/transcript/types.ts`、`src/adapters/dsh/transcript-fold.ts`、`src/core/transcript/step-view.ts`（如需）、`src/core/transcript/copy.ts`、`src/ui/`（新增/调整系统提示词更新渲染与 transcript view）、`src/i18n/en.ts`
- **Test contract**：共享契约 1–5；通过 `applySessionEvent(s)` 与 `TranscriptView` 公共缝构造/渲染宿主形状的 `system/message` 事件，覆盖：
  - 初始追加不显示；已有非空提示词后的追加显示；replace 替换不显示且状态跟踪正确；替换后追加的更新判定；
  - 带 sections 的更新（added/updated/cleared/reordered/removed/unchanged 各动作）、来源顺序、顶层 notices、reset、来源 notices 与文本；空整体文本但仅来源变化的更新；无 sections 旧式整段文本更新；空/畸形事件安全忽略；
  - 折叠默认单行含标题与来源摘要（1–2 名称、>2 数量）；展开顺序与多行文本；窄宽度不超宽、无色无 ANSI、外部转义/控制字符清洗；
  - 左键点击头部切换、非左键/修饰/拖拽/正文不触发、会话 `reset()` 后恢复默认折叠、同会话更新保持状态；
  - 所有 `steps view` 模式下更新块可见且不计步骤数、无复制按钮/标签候选；
  - 输出文案切换 i18n 目录后随之变化（或至少不硬编码且静态目录测试通过）。
- **Inputs**：`SPEC.md` A1–A7；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` §2.1.1；宿主 `@deepseek-ai/dsh-llm` 的 `SystemMessage` / `SystemPromptSectionState` 形状与 `dsh-client-ui-conversation` 的 `inspectSystemPrompt`、`dsh-client-ui-chat` 的 `SystemPromptRow` 语义；现有 `src/adapters/dsh/transcript-fold.ts`、`src/core/transcript/types.ts`、`src/ui/transcript-view.ts`、`src/ui/message-view.ts`、`src/ui/transcript-extras-view.ts`、`src/core/transcript/copy.ts`、`src/i18n/en.ts`、`test/transcript-view-extras.test.ts`、`test/transcript-mouse.test.ts` 风格；共享契约 1–5。
- **Acceptance**：SPEC A1–A7
- **Notes**：测试文件与实现文件写入范围保持不重叠；实现不得修改测试文件；若需要新宿主类型导入，只使用既有开发依赖且遵守 `scripts/check-arch.ts`。

### P2 功能文档与版本状态同步

- **Outcome**：功能目录 03 中英文文档描述系统提示词更新行为；版本状态表 2.1.1 与实际实现/测试结果一致，文档测试通过。
- **Depends on**: P1
- **Parallel**：serial
- **Test scope**：`test/version-change-docs.test.ts`
- **Impl scope**：`docs/feature-catalog/03-transcript.md`、`docs/feature-catalog/zh-CN/03-transcript.md`、`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`
- **Test contract**：
  - 2.1.1 行的状态不再是 `🟥`，描述明确记录 TUI 新增按来源显示系统指令更新（折叠态来源摘要、展开态按来源详情、初始提示词不显示、不计步骤/不参与复制）与测试证据；若标 `🟨` 必须明确剩余运行态验收项。
  - “结论与判定口径”的 TUI 明确缺口列表不再把 2.1.1 列为未实现缺口；其它未完成项与实验性条目的既有断言保持通过。
  - `test/version-change-docs.test.ts` 的未实现条目清单移除 2.1.1，并增加 2.1.1 状态/描述断言；实验性条目仍为 `⏸️`。
- **Inputs**：`SPEC.md` A8；P1 的测试与实现提交；现有 `test/version-change-docs.test.ts`（尤其 `unimplemented TUI feature rows remain 🟥` 与结论测试）；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 当前 2.1.1 行与结论段；功能目录 03 中英文现有章节。
- **Acceptance**：SPEC A8
- **Notes**：仅改文档与对应文档测试；不改变官方条目顺序、编号或实验性口径；不把其它未完成项误标为完成。

## 3. 集成顺序与验证

1. 独立测试作者按 P1 Test scope / Test contract 编写 `test/system-prompt-update.test.ts` 并提交，记录红证据（断言失败而非编译/导入错误；`npm run typecheck` 必须通过）。
2. 用户确认测试契约后，独立实现者实现 P1，不修改测试文件；运行目标测试与全量门禁，提交实现。
3. 独立测试作者按 P2 更新 `test/version-change-docs.test.ts` 并提交红证据；独立实现者更新功能目录与版本状态文档并提交，验证文档测试通过。
4. 主线程运行全量门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check`。
5. 独立 reviewer 按 `tdd-review` 审查并产出 `REVIEW.md`；如有问题执行单轮 FIX。

## 4. 风险与 TBD

- **来源变化判定复刻宿主**：`unchanged`、`reordered`、`cleared`、`removed` 需要基于此前生效来源状态判定，不能只看当前消息；测试需覆盖多步更新序列，避免只测单事件导致误判。
- **替换语义**：surface replace 的起始/结束 seq 与保留节点位置需要与宿主一致；若实现只维护布尔“见过非空提示词”，会在压缩替换后产生与宿主不一致的更新判定。测试覆盖 replace 清空后再次追加的边界。
- **渲染与主题一致性**：TUI 无边框纯文本，不要求复制 Web DOM；只锁定标题、摘要、动作文案、顺序、宽度、清洗和交互，避免对缩进/颜色过度断言。
- **2.1.1 状态口径**：该功能由持久化事件驱动，自动化事件/渲染测试可完整覆盖；若 reviewer 认为需要 alpha.3 真实会话验收，则版本状态表可保持 `🟨` 并写明剩余运行态验收，不在本次范围内强行标 `✅`。
- **无全局快捷键**：展开只靠点击头部；若之后需要键盘操作应另开需求，不扩大本任务范围。
