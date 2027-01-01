# SPEC - 折叠留白与重试提示

> Date: 2027-01-02 | Status: agreed

## 1. Goal

1. 折叠思考的进行中轮在只显示工具行时预留两行空行，使流式思考行出现或消失时对话区总行数不变、不再上下跳动。
2. 在版本状态文档中拆分 6.1，只实现 `llm/retry-started` 的模型重试提示，其余统一展示/Inspect 需求保持现状不实现。

## 2. Users and scenarios

- 在 TUI 中等待模型或工具执行的用户：当前运行轮最后只显示一条工具卡时，工具卡之后固定保留两行空白；随后流式思考出现时占用同一位置显示 `Thinking…` 行，思考消失后位置恢复为空白，整个 transcript 行数保持不变。
- 遇到模型请求自动重试的用户：DSH 在等待结束、真正开始重试时记录 `llm/retry-started`，TUI 应在 transcript 中显示一条既有风格的弱色 info notice，提示正在重试的尝试序号。
- 维护者：版本状态文档 6.1 拆为“模型重试提示（已实现）”和“其余统一显示/查看入口（未实现）”，功能目录同步描述新行为，其他 TUI 缺口与实验性口径不变。

## 3. Scope

**References**:
- `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` §2 的 `6.1`、`6.2` 行与结论/基线中的 TUI 缺口描述。
- `docs/feature-catalog/03-transcript.md` 与 `docs/feature-catalog/zh-CN/03-transcript.md` §3.3/§3.5/§3.6。
- `@deepseek-ai/dsh-llm-retry@0.2.3-alpha.3` 的 `LlmRetryStartedEventData`（`retryId`、`turn`、`step`、`retry`）与宿主 `llm/retry` / `llm/retry-started` 先后语义。
- `src/adapters/dsh/transcript-fold.ts`、`src/ui/transcript-view.ts`、`src/core/transcript/types.ts`、`src/i18n/en.ts`。

**Do**:
- 折叠 `llm/retry-started`：合法事件在当前 transcript 位置追加一条 `info` 级别 notice，`messageKey` 为新增的 `notice.retryStarted`，参数携带 `retry`；文案为 `Retrying model request (attempt {retry})…`。该 notice 在有打开的轮时归属当前轮，与其他 notice 一样持久保留，并参与 `llm/retry` 的既有 attempt 折叠语义之外的正常显示。
- 把 `llm/retry-started` 纳入 `affectsTranscript`，仅含该事件的新事件也会更新 transcript；重复 `seq` 保持幂等；畸形/缺少正整数 `retry` 的事件忽略，不产生 notice 或崩溃。
- 在进行中轮（`turnOpen === true`）且流式思考处于折叠态时，如果 transcript 最后一个非空渲染块是工具条目，则在 transcript 末尾预留两行空行（工具行 + 空行 + 空行）。其后流式思考草稿出现时，这两行由“块分隔空行 + `Thinking…` 行”占据，总行数保持一致；思考消失后恢复两行空行。
- 该预留只在思考折叠时生效：全局思考展开且未被迫折叠、已结束轮、最后一个非空块不是工具（尤其是流式草稿已有可见内容）时不预留；`steps view = always fold` 强制折叠当前流式思考时仍预留。
- 预留行为兼容增量渲染/缓存、工具旋转动画帧、宽度限制与颜色关闭模式，不改变已有块内容、点击命中区、复制内容或滚动跟随语义。
- 在 6.1 下拆分版本文档：`6.1.1` 为模型重试提示（`llm/retry-started` notice），状态 `✅` 并写明自动化测试证据；`6.1.2` 为其余统一交付、重试行与工具行的显示/查看入口，状态保持 `🟥`，明确本任务不实现。更新结论/基线/README 中的相应引用与描述，`6.2` 保持 `⏸️`。
- 同步更新功能目录 03 中英文：记录 `llm/retry-started` info notice 与折叠思考下工具行末尾两行占位的行为。
- 更新 `test/version-change-docs.test.ts`，锁定 6.1 拆分后的状态与功能目录描述。

**Don't**:
- 不实现统一交付卡片、模型重试行 Inspect、工具行 Inspect/Trajectory 入口，不改变 presented 文件块、工具卡 ctrl+o 展开或 `6.1.2` 的现状。
- 不改动 `6.2` 的 `⏸️` 结论，不新增 Trajectory/重试记录实体。
- 不改变现有 `assistant/attempt` 与 `llm/retry` 的 attempt 警告折叠行为；不为 `llm/retry-started` 增加交互、快捷键、点击或持久化状态。
- 不改变非折叠思考下的布局、已结束轮布局、非工具结尾的运行中轮布局，以及工具卡自身内部行数。
- 不新增依赖、不改 DSH 宿主包/预设/profile，不实现 `2.10`、`2.12` 等其他缺口。

## 4. Acceptance criteria

- **A1**：折叠 `llm/retry-started` 为一条 `notice` 条目：`level === 'info'`、`messageKey === 'notice.retryStarted'`、`params.retry` 保留正整数；同一轮多次重试各自产生按事件顺序排列的 notice；有打开的轮时该条目归属当前轮；渲染行显示 `Retrying model request (attempt N)…` 且走既有 notice 样式与 i18n。
- **A2**：`llm/retry-started` 单独到达也能使 `applySessionEvent` 返回更新后的 transcript；重复 `seq` 不重复追加；畸形事件（缺 `retry`、`retry` 非正整数等）被忽略；`llm/retry` 仍折叠 `assistant/attempt` 警告且自身不生成重试提示；成功后的 `assistant/message` 不删除已生成的 retry started notice。
- **A3**：进行中轮最后可见块为工具卡、思考折叠且无可见流式草稿时，工具卡后固定有两行空行（总行数比无预留多 2）；同一状态下流式思考草稿出现后渲染为工具行 + 空行 + `Thinking…` 行，总行数与预留时完全相同；流式思考消失后恢复工具行 + 两行空行且总行数不变；工具运行中与已落定（`ok`）状态均适用。
- **A4**：以下情况不预留两行空行：思考展开（全局 `expand` 或当前草稿未被强制折叠）、轮已结束、最后非空块不是工具（如用户/助手正文、notice、可见草稿）、`always fold` 已强制折叠但最后块非工具；`always fold` 强制折叠当前流式思考时仍按 A3 预留。
- **A5**：预留布局在多宽度（80/120 及窄宽度）下每行宽度不越界、颜色关闭时无 ANSI、运行中工具动画帧切换后行数与末尾空行保持稳定，且不改变工具卡块自身标题/结果内容和既有鼠标命中/复制行为。
- **A6**：文档与门禁：版本文档 `6.1.1` 为 `✅` 且描述 `llm/retry-started` 提示与测试证据，`6.1.2` 为 `🟥` 且保留未实现统一显示/查看入口说明，`6.2` 仍为 `⏸️`；结论/基线与 README 引用一致，不再把已实现的 retry 提示列为未实现缺口；功能目录 03 中英文同步；`test/version-change-docs.test.ts` 更新；`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check` 全部退出码 0。

## 5. Constraints

- 仅使用现有分层与依赖：事件折叠在 `src/adapters/dsh/`，公共类型在 `src/core/transcript/types.ts`，文案在 `src/i18n/en.ts`，渲染在 `src/ui/transcript-view.ts`；遵守 `scripts/check-arch.ts`。
- 不新增第三方依赖，不导入 `@deepseek-ai/dsh-client-*` 或 Web 客户端包；`LlmRetryStartedEventData` 以结构化本地窄化解析，不新增对 `dsh-llm-retry` 的依赖。
- 新增用户可见文案只进入英文 i18n 目录并通过 `test/i18n.test.ts` 的字面量键与占位符校验。
- 保持 TUI 纯文本、无边框、弱色 notice 风格；不改变现有布局缓存与增量渲染的复杂度级别。

## 6. Assumptions and open questions

| Assumption | Basis | Status (confirmed / unverified) |
|---|---|---|
| “只实现提示 llm/retry-started”指在 transcript 追加既有 notice 风格的信息行，提示重试开始及 `retry` 序号，不新增独立重试卡片或交互 | 用户要求“维持现在 tui 的样子”，现有 `notice.attempt`/`llm/retry` 使用 notice 行 | confirmed |
| `llm/retry-started` notice 像其他 info notice（如 compaction）一样保留在 transcript，不因后续成功而删除 | 用户只要求“提示 llm/retry-started”；Web 也保留已开始的重试行 | confirmed |
| 预留两行空行只适用于进行中轮且思考折叠、最后可见块为工具卡；片段场景与“工具行+空行+思考行”对应 | 用户描述与截图；不预留会令思考行出现/消失导致对话跳动 | confirmed |
| 流式思考消失指草稿不再可见（如 `setState(..., undefined)` 或空草稿），而非已落定 assistant 条目被折叠 | 当前 streaming draft 由 `setState` 过滤空草稿；用户描述围绕执行中工具/思考切换 | confirmed |
| 版本文档 6.1 进一步拆为 `6.1.1`（retry 提示，✅）与 `6.1.2`（其余统一显示/查看，🟥），`6.2` 保持 `⏸️` | 用户要求拆分 6.1、只实现 retry-started、其他不管 | confirmed |
| 本任务只需自动化测试证据，无需真实模型网络重试运行验收即可将 `6.1.1` 标为 ✅ | 事件折叠与渲染完全由本地事件驱动，可用 fixture 确定性覆盖 | confirmed |
