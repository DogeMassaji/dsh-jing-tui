# ADR — committed transcript 投影与唯一事实源

> 日期：2026-12-20 | 状态：已接受（2026-12-20 DESIGN 门控批准） | 关联：Q21、P3、`1823480`–`1f519a1`、`bd602d9`
>
> P5 复核（2026-12-20）：继续采用选项 B，仓库内不存在 TUI transcript projection 注册；架构不变量映射见 [`架构不变量检查清单.md`](./架构不变量检查清单.md)。

## 1. 背景

DSH 会话事件日志是唯一持久事实源。TUI 需要在日志之上得到可渲染的 transcript（用户/助手条目、工具卡与 PTC 子调用树、回合分隔与状态、步骤折叠、复制/展开等），同时 DSH 宿主提供 `ctx.sessionProjections` 投影注册表（`@deepseek-ai/dsh-session-projection` 0.2.2-rc.5）：

- 每个投影单元按 `key` 注册，提供 `stateSchema`（Zod）、`init(header, inheritedEventCount)`、`apply(state, event)`、可选 `wire` 客户端视图与 `stateVersion`；状态必须是纯 JSON。
- 注册表对已提交事件主动驱动单元，`stateOf(session)` 与 `snapshot(session, keys)` 返回当前值/一致切口 `asOfSeq`；宿主可通过 `sessionProjectionCache` 持久化 checkpoint（`ver`/`seq`/`val`），按 `stateVersion` 与日志尾部恢复。
- 当前宿主已有投影键覆盖 `title`、`agentPreset`、`turnBoundary`、`modelSelection`、`sessionListMetadata`、token/context 计量、`todos`、`approvalState`、`userQuestions` 等会话元数据；不存在 TUI 可直接渲染的完整 transcript 条目/工具卡/PTC 树视图。
- TUI 现状：
  - committed transcript 由 `src/dsh/transcript-fold.ts` 的纯函数对 `SessionEvent` 增量折叠为 `TranscriptState`（按 `seq` 幂等、未知事件忽略、PTC 深度上限 256、批量 O(N) 且批内不逐事件复制 turn 索引，`3062744`）；
  - 流式草稿由独立的 live stream 状态（`stream-draft.ts`）驱动；
  - 本地 notice、pending 行与临时展开由 `App` 的本地 overlay 合并（`mergeLocalEntries`）渲染；
  - resume 已在 `agents.resume` 的 setup 内通过 `presetForSession` 读取宿主 `agentPreset` 投影 cell（`bd602d9`），并在其缺失/不可读/版本不适配时回退 `observeSession` 精确读取；`sessionProjectionCache` 只作为缓存快路径，须由 `sessionPersistence.stat().eventCount` 与 `asOfSeq` 证明新鲜；上下文压力读取宿主 `contextPressure` 投影并在缺失时回退 `tokenMeter`。

Q21 要求：不能同时存在两套重放同一日志的 committed fold；必须明确流式草稿与本地 overlay 的边界，并覆盖既有 `presetForSession` 宿主投影消费及其回退。

## 2. 选项

### 选项 A：采用宿主 `sessionProjections` 作为 committed transcript fold

在插件 activation 的 ctx effect 中注册 TUI transcript 投影单元（声明 `key`、`stateSchema`、`stateVersion`、`apply` 与可选 `wire`），由宿主注册表驱动并读取其 cell 作为唯一 committed transcript 状态；流式/overlay 仍留在 app。

### 选项 B：保留 TUI 专属 adapter fold，作为唯一 committed transcript fold（仅把宿主 projection 作为可选元数据输入）

committed transcript 仍由 `adapters/dsh/transcript-fold.ts` 的纯增量 fold 生成；宿主投影 cell 只用于 `presetForSession`、列表/标题缓存、context pressure 等元数据。流式草稿与本地 overlay 保持 app 层非持久 overlay。ADR 记录偏离通用 projection 建议的 TUI 专属理由，并提供等价的增量/引用/切口测试。

## 3. 比较

| 维度 | 选项 A（宿主 projection） | 选项 B（adapter fold） |
|---|---|---|
| 数据模型匹配 | 宿主现有投影只有元数据，无完整 transcript/tool card/PTC 树；需新建并维护 TUI 专属投影键 | 现有折叠直接产出视图所需条目、工具卡、PTC 子调用与步骤分组 |
| JSON/checkpoint 约束 | 状态必须纯 JSON 且可 checkpoint；含工具卡视图、参数值、图片引用与嵌套 PTC 树的大对象会落入 `sessionProjectionCache`，增大持久化与版本迁移面 | 不需持久化；内存中保留 `Map` 索引（toolIndex/subCallIndex/turnIndexByKey）与不可变引用复用，支撑 O(N) 折叠与块缓存 |
| 冷/水合路径 | 投影 cell 读取需要活 Session/句柄；冷历史水合来自 `observeSession` 事件数组，仍需本地折叠，易出现“宿主 fold + 本地 fold”双轨 | 同一纯函数既折叠 `observeSession` 快照，也折叠订阅缓冲的后续事件；天然单轨 |
| 事件驱动与宿主影响 | 注册单元会被宿主进程对所有相关 Session 驱动；插件热重载/卸载需严格 effect 释放；混合 profile（web/TUI 共用宿主）会额外承担 TUI transcript 投影成本 | 只为当前 TUI 观察的会话折叠；插件卸载即丢弃，不影响其他客户端；宿主注册表保持元数据专用 |
| 工具视图与本地解析器 | 工具 `callView`/`resultView` 依赖 TUI 注入的本地 presenter 解析器，不能作为纯 JSON 状态函数稳定产出 | 折叠时直接应用本地 `ToolResolvers`，视图模型是纯数据但仅内存使用 |
| 既有性能与切换契约 | 需重新证明单帧最终页、reset 次数、块缓存引用复用、used 标记跳过扫描等契约 | 已由现有 O(N) 折叠、`emitHydrationFrames=false`、单次 reset、used 检测与测试支撑，可增量加固 |
| 升级/卸载复杂度 | `stateVersion`、checkpoint 失效、投影行清理、与 `sessionProjectionCache` 版本演进耦合 | 无新增持久投影行/版本；宿主 projection 升级由宿主契约负责，TUI 只消费可选元数据并保留回退 |

## 4. 决策

**选择选项 B：保留 TUI 专属 `adapters/dsh/transcript-fold.ts` 作为唯一 committed transcript fold；不把 TUI transcript 注册为宿主投影单元。** 宿主 `ctx.sessionProjections` 继续作为可选元数据来源（`presetForSession`、`sessionProjectionCache` 列表元数据、`contextPressure` 等），不作为第二套 transcript fold。

偏离 DSH 通用 projection 建议的 TUI 专属理由：

1. 宿主 projection 是面向客户端的整值会话元数据，现有键不包含 TUI 所需的完整条目/工具卡/PTC 树/步骤计划；为它新增投影键等于把 TUI 视图模型及其 presenter 依赖固化为宿主持久 schema。
2. 纯 JSON + checkpoint 约束与 TUI 的引用复用/Map 索引/O(N) fold 及“流式更新只重渲染变化块”的性能契约冲突；持久化大 transcript 会额外放大冷启动/版本迁移成本。
3. 冷会话水合走 `observeSession` 事件切面而没有活 Session 可读 cell；若宿主与本地各折叠一次会违背 Q21“唯一事实源”，只保留本地 fold 才能让快照与后续 live 后缀共用同一函数。
4. TUI 专属 fold 已承担唯一 committed 事件折叠，现有行为测试与 `3062744` 性能不变量直接覆盖它；新增宿主注册会扩大宿主进程影响面与卸载/代次所有权复杂度。

## 5. 约束与保证

1. **唯一 fold**：任何 committed transcript 状态只由 `adapters/dsh/transcript-fold.ts` 生成；不得新增第二套重放 `SessionEvent` 的 transcript 折叠代码或注册 TUI transcript 投影单元。架构/代码检查与测试守护该边界。
2. **引用与幂等**：未知/未处理事件不改变 transcript 数据，复用 `entries`/`toolIndex`/`subCallIndex`/`turnIndexByKey` 引用（仅推进 `seenSeq`/`lastSeq` 水位，使 seq 覆盖无空洞）；`seq` 已见事件幂等并返回原状态引用；无新 `seq` 的批次返回原状态引用；批量 fold 为 O(N) 且批内不逐事件复制 `turnIndexByKey`（保持 `3062744`）。
3. **seq/asOfSeq 无空洞**：`seenSeq` 与 `lastSeq` 覆盖所有已折叠事件（含未知事件占用的 seq）；从快照切面（`observeSession` 返回的前缀）到缓冲/实时后缀按 seq 顺序应用后，与对同一前缀+后缀做一次全量重放得到的条目/索引/title/turn 状态等价；对任一切面单独重放等于顺序增量应用（无遗漏、无重复、无 seq 空洞）。
4. **流式草稿与本地 overlay**：流式 token 仍只消费 live stream（`stream-draft`）；本地 notice、pending 行、临时展开/折叠与复制反馈只在 app/UI overlay 中合并，不写入 DSH 会话日志、宿主投影或投影缓存，也不进入 committed `TranscriptState`。
5. **宿主 projection 的可选消费与回退**：
   - `presetForSession` 在 `agents.resume` setup 内优先实时读取宿主 `agentPreset` 投影 cell；调用不存在、缺失或抛错时回退 `observeSession` 精确读取；`sessionProjectionCache` 快路径仅在存在合法 `eventCount` 且 `asOfSeq >= eventCount - 1` 时使用，不以创建 header 兜底。
   - `presetForSession` / `sessionProjections` / `sessionProjectionCache` 缺失或异常均不阻塞会话打开或启动；按能力降级为 observe/默认/无标题，不伪造成功。
   - `contextPressure` 投影读取失败回退 `tokenMeter` provider 样本；`sessionTitle` 等元数据缺失继续按既有降级说明处理。
6. **升级/卸载所有权**：
   - 宿主 projection 单元与 `sessionProjectionCache` 行由宿主/对应领域插件注册与释放，属其 ctx fiber/effect 所有；TUI 不注册投影单元、不写投影缓存行，因此插件升级/卸载没有 TUI 投影行需要清理或版本失效。
   - 插件激活只保留对当前会话事件与可选元数据服务调用的引用；卸载/代次切换时取消订阅、丢弃本地 fold/overlay 状态，旧代次不再读取或写入新代次状态。
   - 若未来要改为注册宿主 transcript 投影单元，必须另立 ADR 并补齐：`ctx.effect` 注册/释放（含重复激活代次隔离）、`stateVersion` 及 bump 规则、`checkpoint + suffix` 与全量 replay 等价测试、plain-JSON state schema、禁止持久化视图专用缓存/本地 overlay 的边界。
7. **状态版本**：本决策不新增持久投影单元，因此不引入 TUI `stateVersion`；对宿主已有投影的消费只按宿主版本语义使用（不假设缓存行权威）。若未来引入 TUI 投影单元，适用上条要求。

## 6. 验收证据

1. ADR 文档存在并记录上述比较、选择与理由（本文件）。
2. `transcript-fold` 测试覆盖：未知事件返回原引用、已见 seq 幂等、无新 seq 批次原引用、批内 turn 索引不逐事件复制、快照切面+后缀增量与全量 replay 在多个切面等价、PTC 深度上限与 seq 覆盖无空洞；性能计数断言。
3. `resume-preset` / `preset-runtime` 测试覆盖：`presetForSession` 精确读取优先、缺失/异常回退 `observeSession`、`eventCount` 新鲜度快路径与回退，以及 preset 相关服务缺失降级。
4. 代码/架构检查确认不存在第二条 committed transcript fold 或 TUI transcript projection 注册；`SessionPresentationStore` 的 overlay 与流式草稿不进入持久投影。
