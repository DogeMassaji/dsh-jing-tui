# PLAN — 折叠留白与重试提示

> 日期：2027-01-02 | 依据：`.artifacts/20270102/折叠留白与重试提示/SPEC.md` 与 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` §2.6

## 1. 方案与关键决策

### 1.1 总体方案

- `llm/retry-started` 作为 transcript 事件折叠：在 `transcript-fold.ts` 的 `affectsTranscript` 与事件处理中追加 `info` notice `notice.retryStarted`，参数携带 `retry`，文案 `Retrying model request (attempt {retry})…`；校验 `retry` 为正整数，畸形事件忽略。
- 在 `NoticeMessageKey` 增加 `notice.retryStarted` 并在 `src/i18n/en.ts` 增加对应英文文案，复用 `renderNoticeEntry` 既有 notice 行样式。
- 在 `TranscriptView` 渲染完成块之后，根据当前是否处于打开的轮、思考是否折叠、最后一个非空块是否为工具条目，决定是否向 `flat` 末尾追加两行空字符串。占位只写入渲染扁平行缓冲，不进入块缓存、hit/hover 区域或复制内容；后续块追加/草稿出现时已有前缀截断逻辑会自然移除占位并用实际草稿块替换。
- 更新版本状态文档，将 6.1 拆为 6.1.1（已实现的 retry-started notice）与 6.1.2（其余统一显示/查看入口，保持未实现），同步结论/基线/README 引用及功能目录 03 中英文。

### 1.2 关键决策

- **提示走既有 notice 而非状态栏/新组件**：用户明确要求维持现有 TUI 样子；`llm/retry-started` 产生一行弱色 info notice，与 compaction/attempt 等提示一致，无需新交互与清理生命周期。
- **只处理 `llm/retry-started`**：不改动 `assistant/attempt` 与 `llm/retry` 现有逻辑；`llm/retry` 仍只负责折叠 attempt 警告，`llm/retry-started` 才追加“开始重试”提示。
- **预留位置只写在视图末端**：实现为 `flat` 末尾两行空行，不向工具块或状态条目写入伪行，避免污染 tool card 渲染、点击区域、复制候选和缓存签名；草稿出现时现有 render 循环按 `blockEnds` 截断旧占位，再加入“分隔空行 + 思考行”，天然等行数替换。
- **预留条件贴合折叠态**：仅当 `state.turnOpen === true`、当前草稿的思考处于折叠态（考虑 `always fold` 的强制折叠）且最后一个非空渲染块为 `tool` 时预留；最后块为可见草稿、assistant 正文、用户消息、notice 或轮尾时不预留；已结束轮永不预留。
- **文档拆分口径**：`6.1.1` 标 `✅`（附测试文件与行为证据），`6.1.2` 标 `🟥`（明确不在本任务实现），`6.2` 保持 `⏸️`；不虚标真实模型运行验收。

### 1.3 共享契约

1. **Retry notice 事件契约**
   - `llm/retry-started` 事件数据结构：`{ retryId: string; turn: number; step: number; retry: number }`；仅当 `retry` 为安全正整数时生成 notice，其余字段用于归属校验但不要求阻断（turn/step 若不合法可按现有事件容错风格忽略或仍按当前轮归属，以测试契约的畸形用例为准：缺 `retry` 或 `retry <= 0` / 非整数忽略）。
   - 生成条目：`{ kind: 'notice', key: \`notice:${seq}\`, seq, level: 'info', messageKey: 'notice.retryStarted', params: { retry } }`；有打开的轮时加入 `turnIndexByKey` 当前轮映射。
   - `affectsTranscript('llm/retry-started') === true`；重复 seq 幂等；事件顺序保持 transcript 顺序；`assistant/message` 不清除该 notice。
   - `i18n.t('notice.retryStarted', { retry: N }) === 'Retrying model request (attempt N)…'`。

2. **折叠态工具行占位契约**
   - 触发条件全部满足：`state?.turnOpen === true`；当前草稿（若有）在 `forcedCollapsed ? false : effectiveThinkingExpanded(draftOverrideKey)` 下为折叠；渲染块列表中最后一个 `lines.length > 0` 的块来源为 `tool` 条目。
   - 效果：`render(width)` 返回数组末尾追加两个 `''`，即末尾三行依次为工具块最后一行、空行、空行；工具运行中与已结束状态一致；`always fold` 强制折叠时也生效。
   - 不触发：思考展开（未被强制折叠）；轮已结束；最后非空块不是工具（包括可见流式草稿、用户/助手正文、notice、todo 等）；空 transcript 或全部块隐藏。
   - 一致性：草稿思考出现时输出末尾三行为工具行、空行、`Thinking…` 行，总行数与占位时相等；草稿消失后恢复工具行 + 两空行；动画帧切换后保持同样行数；多宽度下 `visibleWidth <= width`；颜色关闭时无 ANSI；不改变块内容、点击/hover 区域、复制文本与已有块缓存复用语义。

3. **文档与测试契约**
   - 版本文档 §2 表格中不再保留原 6.1 单行，改为 6.1.1 与 6.1.2，6.2 保持原行不变；6.1.1 标题/描述包含 `llm/retry-started`、提示/notice 与测试证据，状态 `✅`；6.1.2 标题/描述包含统一交付/重试行/工具行的显示与查看入口仍缺失，状态 `🟥`。
   - 结论“TUI 明确缺口”、基线整体行与 `docs/version-changes/v0.1.1/README.md` 的摘要引用 `6.1.2`/`2.6.1.2`（保留对剩余统一展示缺口的描述），且不把已实现的 retry 提示列为未实现项；`6.2` 仍 `⏸️`。
   - 功能目录 03 中英文同步记录 `llm/retry-started` 提示与折叠态工具行末尾两行占位，并说明展开思考/已结束轮不占位。

### 1.4 公共观察缝与测试边界

- **事件折叠/渲染**：通过 `applySessionEvent` / `applySessionEvents` 构造 `llm/retry-started` 事件与畸形 payload，再通过 `TranscriptView.setState` + `render` 观察 notice 行、可见文本、行数与末尾空行。
- **布局**：通过 `TranscriptView` 公开的 `setState`, `setStepsView`, `setThinkingExpanded`, `render` 与 `createStreamDraft`/`applyStreamFrame` 观察折叠态工具尾与流式思考切换；不访问私有字段或 mock 内部 helper。
- **兼容性要求**：测试只使用当前已存在的类型与入口，新增文案键通过字符串键经 `TranscriptView` 渲染验证；`npm run typecheck` 必须在测试提交时为绿，红证据必须来自行为断言而非编译/导入错误。
- **不 mock 被测单元**：仅构造公开状态/事件/草稿与渲染 view；不替换 `TranscriptView` 内部方法。

## 2. 阶段拆分

### P1 `llm/retry-started` 提示

- **Outcome**：`llm/retry-started` 在 transcript 中生成一条 `info` notice，展示 `Retrying model request (attempt N)…`；畸形事件忽略，现有 attempt/retry 折叠行为保持不变。
- **Depends on**: none
- **Parallel**：serial（与 P2 生产文件不相交，但按串行集成以保持每次提交可验证）
- **Test scope**：
  - `test/transcript-retry.test.ts`（追加 retry-started 折叠、渲染、畸形 payload、顺序/幂等与成功保留用例）
- **Impl scope**：
  - `src/core/transcript/types.ts`
  - `src/i18n/en.ts`
  - `src/adapters/dsh/transcript-fold.ts`
- **Test contract**：
  - 合法 `llm/retry-started` 折叠为单条 `notice`：`level === 'info'`、`messageKey === 'notice.retryStarted'`、`params.retry` 为事件中的正整数；有打开轮时 `turnIndexByKey.get(entry.key)` 等于当前轮。
  - 同一轮连续 retry 1、retry 2 产生两条按事件顺序排列的 notice；重复 seq 不重复追加；单独到达该事件时 `applySessionEvent` 返回新状态且 entries 更新。
  - 畸形 payload（缺少 `retry`、`retry` 为 0/负数/非整数/字符串等）不产生 notice、不抛错。
  - 既有序列 `assistant/attempt` → `llm/retry` 仍只折叠警告且不产生 retry started notice；`llm/retry-started` 后成功 `assistant/message` 与 `turnEnd` 不删除已生成 notice。
  - `TranscriptView` 渲染该 notice 显示 `Retrying model request (attempt 1)…` 并保持宽度受限/普通 notice 样式（至少含文本与弱色/无异常）。
- **Inputs**：SPEC A1–A2；`src/adapters/dsh/transcript-fold.ts`、`src/core/transcript/types.ts`、`src/i18n/en.ts`、`test/transcript-retry.test.ts` 与 `test/fixtures/events.ts`；宿主 `dsh-llm-retry` 的 `LlmRetryStartedEventData` 定义。
- **Acceptance**：SPEC A1–A2
- **Notes**：实现不得修改测试文件；不新增依赖；畸形事件判定不得影响正常 retry 事件。

### P2 折叠态工具行两行占位

- **Outcome**：进行中轮在思考折叠且末尾非空块为工具卡时，末尾固定预留两行空行；流式思考出现/消失时总行数保持不变。
- **Depends on**: none
- **Parallel**：serial
- **Test scope**：
  - `test/transcript-live-tool-layout.test.ts`（新建，覆盖工具尾占位、思考出现/消失、展开不占位、已结束不占位、非工具尾不占位、always fold、动画帧与宽度/颜色）
- **Impl scope**：
  - `src/ui/transcript-view.ts`
- **Test contract**：
  - 进行中轮（user/turnStart + running/settled tool）末尾：最后一个非空行是工具行，其后恰好两行空行；总行数比无占位基线多 2；工具 `running` 与 `ok` 都成立。
  - 同一状态加入仅含 `reasoning-delta` 的可见流式草稿：末尾三行为工具行、空行、含 `Thinking…` 的行；总行数与占位状态完全相等；移除草稿（`setState(state, undefined)` 或空草稿）后恢复工具行 + 两行空行且总行数不变。
  - `setThinkingExpanded(true)` 且未被 `always fold` 强制折叠时，不追加末尾两空行（无草稿时末尾即工具行）；`setStepsView('fold')` 强制折叠当前草稿时仍保留占位。
  - 已结束轮（`turnEnd`）不追加尾随空行（末行是轮尾摘要）；进行中轮最后可见块为用户消息、助手正文或 notice 时不追加尾随空行。
  - `always fold` 下仅有工具步骤时末尾仍有工具行 + 两行空行；运行中工具跨 spinner 时间桶重渲染后总行数与末尾两空行不变；80/120/窄宽度下每行 `visibleWidth <= width`；颜色关闭时无 ANSI。
- **Inputs**：SPEC A3–A5；`src/ui/transcript-view.ts`、`test/transcript-view.test.ts`、`test/step-view.test.ts`、`test/fake-scheduler.ts`、`test/fixtures/events.ts`；共享契约 2。
- **Acceptance**：SPEC A3–A5
- **Notes**：实现不得修改测试文件；占位不改块缓存、命中区、复制候选或工具卡渲染函数；不得在 render 之外的模块硬编码占位行数。

### P3 文档拆分与功能目录同步

- **Outcome**：版本状态文档 6.1 拆为 6.1.1（✅ retry 提示）与 6.1.2（🟥 其余统一入口），结论/基线/README 引用一致；功能目录 03 中英文记录两项行为。
- **Depends on**: P1, P2
- **Parallel**：serial
- **Test scope**：
  - `test/version-change-docs.test.ts`（补充 6.1.1/6.1.2/6.2 状态与描述、缺口引用以及功能目录 03 中英文断言）
- **Impl scope**：
  - `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`
  - `docs/version-changes/v0.1.1/README.md`
  - `docs/feature-catalog/03-transcript.md`
  - `docs/feature-catalog/zh-CN/03-transcript.md`
- **Test contract**：
  - §2 表格存在 6.1.1 行：状态 `✅`，标题/描述提及 `llm/retry-started` 与重试提示/notice，并引用自动化测试；不存在旧的单行 6.1（标题为统一交付...）造成重复。
  - §2 表格存在 6.1.2 行：状态 `🟥`，标题/描述保留统一交付/重试用行/工具行显示与查看/Inspect 入口仍缺失的说明；6.2 行仍为 `⏸️` 且不被误改。
  - 结论/基线/README 摘要中的剩余统一显示缺口引用更新到拆分后的 6.1.2（或 2.6.1.2），不再声称 retry 提示本身未实现，且其他缺口（2.10、2.12）与实验性口径不变。
  - 功能目录 03 中英文均出现 `llm/retry-started`（或对应的重试开始提示描述）以及折叠态工具行末尾两行空行/占位的说明，且英文文档措辞对应。
- **Inputs**：SPEC A6；P1/P2 的测试与实现证据；`test/version-change-docs.test.ts`、`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`、`docs/version-changes/v0.1.1/README.md`、`docs/feature-catalog/03-transcript.md`、`docs/feature-catalog/zh-CN/03-transcript.md`；共享契约 3。
- **Acceptance**：SPEC A6
- **Notes**：只修改文档与文档测试；不得改动其他条目状态、官方顺序或实验性口径；不虚标真实模型运行验收。

## 3. 集成顺序与验证

1. 独立测试作者按 P1 Test scope / Test contract 追加测试并提交; `npm run typecheck` 通过；运行目标测试记录红证据（断言失败，不是编译/导入错误）。
2. 独立实现代理按 P1 Impl scope 实现；主线程运行目标测试与 `npm run typecheck` 记录绿证据并提交实现。
3. 独立测试作者按 P2 Test scope / Test contract 新建测试并提交；`npm run typecheck` 通过；记录目标测试红证据。
4. 独立实现代理按 P2 Impl scope 实现；主线程运行目标测试、相关既有视图/步骤测试与 `npm run typecheck` 记录绿证据并提交实现。
5. 独立测试作者按 P3 Test scope 更新文档测试并提交；记录红证据（文档未更新前断言失败）。
6. 独立实现代理更新 P3 Impl scope 文档；主线程运行文档测试通过并提交。
7. 主线程运行全量门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check`。
8. 独立 reviewer 按 `tdd-review` 审查并产出 `REVIEW.md`；如有问题执行单轮 FIX，不重新 review。

## 4. 风险与 TBD

- **增量布局缓存与占位行**：占位追加在 `flat` 末尾，`renderAnimatedBlocks` 只替换动画块范围，需确认工具动画帧后尾随空行不丢失、重复出现或导致下一帧 `render` 早退复用错误；草稿出现/消失时 `blockEnds` 前缀截断必须能移除旧占位。
- **占位触发范围**：`steps view = afterTurn` 与 `fold` 下最后一个非空块可能是隐藏块之后的可见块；实现必须按“最后一个非空渲染块”而非 `sources.at(-1)` 判断，避免全隐藏块或空草稿场景误判。
- **思考展开切换**：全局 `thinking.view` 切换、`always fold` 强制折叠以及草稿 override 都会影响是否折叠；实现需复用与 `renderDraft` 一致的折叠判定，避免两者不一致导致占位残留或缺失。
- **retry payload 容错**：`llm/retry-started` 由宿主事件定义提供，但恢复旧日志/畸形 payload 可能缺失字段；只接受正整数 `retry`，不抛错且不误伤正常事件。
- **文档测试兼容**：`test/version-change-docs.test.ts` 现有测试用编号前缀查找 6.x 行；拆分后 6.1.2 仍含“统一交付/工具行”标题，需确保既有的未实现缺口断言继续命中正确行，同时新增 6.1.1 断言。
