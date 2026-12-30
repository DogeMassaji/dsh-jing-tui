# PLAN - TUI 会话已读未读状态

> Date: 2026-12-31 | Status: draft

## 1. Approach

以现有 `SessionStatusStore` 作为唯一的会话状态管理器，在其内部同时维护“观察到的原始状态”“当前会话”和“未读结果”：

- 顶层会话的原始状态仍为 `running` / `completed` / `failed` / 未知。
- 只有“非当前顶层会话”在结算时产生未读结果：正常完成为未读绿点，异常结束为未读红点。
- 当前会话结算直接视为已读；切换到某会话时清除其未读结果；运行中状态始终为黄点并优先于未读。
- 对子代理会话，管理器保持原有的原始结果语义，不套用顶层会话的已读/未读规则。
- 取消打开会话时用历史日志播种状态的做法；会话切换在提交成功后把新会话设为当前会话，切换失败不改变当前会话与已读状态。
- `/resume`、`/bg` workspace 会话行、工作区聚合点、dock `sessions` 组、后台刷新判断、退出确认与 park 判断全部读取同一管理器；退出确认与子代理存活性判断复用共享的会话状态查询规则。
- 同步更新 feature-catalog 的中英文会话状态说明。

### 关键决策

- **复用现有 store，不新增服务或包**：TUI 仍不接入 `dsh-client-ui-session-status`，保持现有 Cordis 插件与依赖边界。
- **已读由“当前会话”驱动**：当前会话身份由会话协调器在提交成功后写入管理器，而不是在切换开始时写入，避免失败切换误清未读或误标已读。
- **`get(sessionId)` 继续作为视图读取入口，但语义变为“有效状态点”**：顶层会话返回运行中或未读完成/失败；已读/未知返回空；子代理返回其原始最后结果。现有 UI 与 dock 规则无需各自再判断已读。
- **移除 `seed` 与按 transcript 推导状态的生产路径**：旧会话打开不产生状态点；仅保留实时宿主事件与显式状态记录作为状态来源。
- **未读只在进程内保存**：不写磁盘、不跨 TUI 进程。
- **保留 `set(sessionId, state)` 作为状态记录/测试入口**：其行为纳入统一规则（运行中清除未读；非当前顶层结算记为未读；显式清空同时清原始状态与未读），同值重复记录不通知。
- **共享逻辑判断**：退出确认的“其他运行中顶层会话”查询、子代理存活性判断集中到共享状态模块，避免 App、park 决策和 dock 各自推导。
- **状态管理器查询约束**：顶层会话的 `topLevelSessions()` 只返回有效状态非空的顶层会话；子代理分类由 header 的 `origin: 'subagent'` 决定；活动时间记录与上限裁剪行为保持不变。

### 风险与应对

- **`get` 对顶层与子代理语义不同**：在共享契约中明确，并用管理器单测覆盖两类会话；UI 侧不自行区分。
- **现有测试编码了旧语义**（当前会话失败显示红点、打开旧会话播种结果、后台完成未读不随切换清除）：TEST 阶段按 SPEC 更新这些期望；实现阶段不改测试。
- **切换竞态**：在提交成功后激活新会话；若旧会话在新会话提交前结算，仍按当前会话已读处理；提交后结算才产生未读。用应用级切换测试覆盖。
- **测试先于实现的可编译性**：TEST 阶段不依赖尚未存在的新管理器方法，只通过现有 `SessionStatusStore` 接口与 App 的打开/切换行为观察新语义，保证测试提交可编译，新行为测试在旧实现上按断言失败。
- **无当前会话的独立组件**：没有任何会话被激活时，所有顶层结算都按未读处理；应用级测试通过会话切换建立当前会话，独立模态测试可直接记录未读结果。
- **历史列表删除/清空**：继续通过统一状态管理器的显式清空操作移除已删会话的原始状态与未读，不影响当前会话。

## 2. Shared contracts

### 2.1 会话状态读取接口

`SessionStatusSource` 保持现有读取形状：`get(sessionId)`、`lastActivityAt?`、`subscribe`。

- `get(id)`：有效状态点。
  - 顶层会话：`running`（黄）；非当前会话结算后的未读 `completed`（绿）/ `failed`（红）；当前会话结算、已读结果、未知状态返回空。
  - 子代理会话：原始最后状态（`running` / `completed` / `failed` / 空），不因已读规则隐藏。
- `lastActivityAt` 与 `subscribe` 不变；任何原始状态或未读状态变化都应通知订阅者。

### 2.2 统一会话状态管理器

`SessionStatusStore` 仍是唯一管理器，事件入口、当前会话切换与查询语义如下：

- 分类：`observe(id, header)` 继续按 `header.origin === 'subagent'` 区分顶层会话与子代理，并修正重新分类时的可见结果。
- 当前会话：新增当前会话激活入口（由会话协调器在会话提交成功后调用），激活会清除该会话的未读；被替换的当前会话不会因离开而追溯变成未读，运行中的会话切换后仍保持运行中。
- 记录：`set(id, state)`、`applyAgentStatus`、`applySessionEvent` 遵循同一规则：
  - `turn/start` 或运行中状态：置为运行中并清除未读；
  - 结算 `completed` / `failed`：顶层会话不在当前会话时记未读；在当前或子代理会话时只保留原始结果；
  - `forked` 或显式空值：清除原始状态与未读；
  - `agent/status` 的 `idle` 不清除已有结果（保留现有语义）；
  - 状态或未读真正变化才通知；同值重复记录不通知。
- 查询：
  - `topLevelSessions()` 只返回有效状态非空的顶层会话，按首次观察顺序；
  - 新增“除当前会话与指定排除项外是否还有其他运行中顶层会话”的查询，供退出确认使用；未读结果不计入运行中；
  - `trackedSessionCount`、`activityCount`、`lastActivityAt`、`dispose`、容量裁剪保持既有约束，裁剪时同时清理未读与分类，`dispose` 清空当前会话。
- 移除 `seed` 与 `statusFromTranscript` 的生产用途和公开契约；纯规则 `statusFromTurnEnd` / `statusFromReasonKind` / `aggregateStatus` 保持。

### 2.3 会话协调器与视图接入

- 会话打开/切换：提交成功后记录会话分类并激活为当前会话；不再根据 transcript 历史推导或播种状态；失败/取消的切换不改变当前会话和已读状态。
- `/resume` 行、`/bg` workspace 会话行：直接使用有效状态点。
- `/bg` workspace 分组聚合：对子会话的有效状态点做最坏聚合（红 > 黄 > 绿），无有效状态留空。
- dock `sessions` 组：来自统一管理器的有效顶层会话快照，仍排除当前会话与当前会话的子代理。
- 运行中检查（后台刷新定时器、退出确认、park 决策）：使用有效状态中的运行中含义或共享子代理存活规则，不能把未读绿/红当作运行中。
- 历史列表删除/清空：通过统一管理器清除对应会话状态。
- 不改变 `jobs` / `team` / `subagents` 标签与 dock 的 `subagents` / `jobs` 分组规则。

## 3. Phases

### P1 统一会话状态管理与已读未读语义

- Outcome：会话状态只由统一管理器维护；顶层会话具备已读/未读语义，旧会话打开不再播种状态，后台结算产生未读并在切换查看后清除；所有视图与逻辑判断接入同一状态来源；feature-catalog 中英文文档同步更新。
- Depends on：none
- Parallel：serial
- Test scope：`test/`（仅修改或新增与会话状态相关的测试；实现文件不得改动测试）
- Impl scope：`src/`、`docs/feature-catalog/`
- Test contract：
  - 管理器单测（通过现有 `SessionStatusStore` 公开方法与事件入口）：
    - 未激活任何会话时，顶层 `set('a','completed')` / `set('a','failed')` 后 `get` 为对应结果且 `topLevelSessions()` 返回该行；`set('a', undefined)` 清除；同值重复 `set` 不通知；容量上限同时裁剪状态与未读。
    - `running` 清除已有未读；`turn/start` 置运行中；`turn/end` 的 `completed`/`failed`/其它异常原因/`forked` 映射符合现有规则；`agent/status` 的 `idle` 不清除已有结果；活动时间仍独立保留。
    - 被 `observe` 标记为 `origin: 'subagent'` 的会话：`get` 始终返回原始结算结果；不进入 `topLevelSessions()`；不作为顶层未读或“其他运行中会话”来源。
    - 重新分类（子代理/顶层切换）后可见状态与列表结果符合当前分类；`dispose` 清空状态、未读、分类与活动时间。
  - 应用级行为（通过 App 打开/切换会话与现有测试入口观察，不依赖尚未实现的新方法名）：
    - 打开历史日志最后为 `completed` 或 `failed` 的旧会话后，状态无绿/红点；切走也不产生点（覆盖 A1）。
    - 会话 A 运行中切到 B 后，A 在后台完成/失败：A 在 `/resume`、`/bg` workspace 会话行显示绿/红点，workspace 聚合点反映该结果，dock `sessions` 组按绿/红计数（覆盖 A2、A3）。
    - 切换到未读会话后绿/红点消失；再切走时不再出现、dock 不再计数（覆盖 A4）。
    - 当前会话运行中显示黄点；当前会话自身完成/失败后不显示绿/红点，切走后也不产生未读点（覆盖 A5）。
    - 未读会话重新运行后显示黄点且不计入未读完成/失败；再次在后台结算后按最新结果重新标记未读（覆盖 A6）。
    - 同一组状态事件下，`/resume`、`/bg` workspace、dock `sessions` 组与退出确认结论一致；未读绿/红不触发“agent working”退出确认，运行中会话触发（覆盖 A7）。
    - 现有 jobs/team/subagents 与 dock 相关测试保持通过（覆盖 A9）。
  - 测试仅断言公开行为：UI 渲染文本/颜色点、`get`、`topLevelSessions`、事件订阅重绘；不读取私有字段，不为新方法添加编译期依赖。
- Inputs：`SPEC.md` A1-A10；`docs/feature-catalog/zh-CN/02-interface-and-status-presentation.md` §2.3-2.4；`docs/feature-catalog/zh-CN/06-session-management.md` §6.2；`docs/feature-catalog/zh-CN/08-background-view.md` §8.2；`src/core/session/status.ts`；`src/adapters/dsh/session-status.ts`；`src/plugin/capabilities.ts`；`src/app/session-coordinator.ts`；`src/app/tui-app.ts`；`src/app/background-controller.ts`；`src/app/background-modal.ts`；`src/ui/resume-modal.ts`；`src/core/session/dock.ts`；`src/core/session/subagent.ts`；`src/core/session/park-decision.ts`；现有状态测试文件。
- Acceptance：SPEC A1, A2, A3, A4, A5, A6, A7, A8, A9, A10
- Notes：测试提交必须先于实现提交且可编译/类型检查；新行为测试应在旧实现上因断言失败。实现提交包含源码与 feature-catalog 文档更新，不修改测试文件。实现后需运行完整类型检查与测试套件，并确认没有其它视图各自维护已读/未读或运行中规则。

## 4. Integration order

1. TEST：测试作者先更新受影响的旧期望并补充 A1-A9 的行为测试，提交测试（新行为红）。
2. BUILD：实现统一状态管理器、协调器接入、消费者与逻辑判断收敛，并更新文档，提交实现（绿）。
3. REVIEW：独立审查正确性、集中化程度、测试质量与 TDD 不变量；如有问题进入一轮 FIX。
