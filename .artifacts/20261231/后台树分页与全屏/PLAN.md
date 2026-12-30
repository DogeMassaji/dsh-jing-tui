# PLAN - /bg 工作区分页、快捷展开与全屏切换

> 日期：2026-12-31 | 依据：`SPEC.md`（已确认）| 现有实现：`src/ui/workspace-tree.ts`、`src/app/background-modal.ts`、`src/app/background-controller.ts`、`src/ui/layout.ts`、`src/app/tui-app.ts`、`src/i18n/en.ts`、`src/ui/help-modal.ts`

## 1. 方案与关键决策

- **分页在纯树投影与弹层状态之间分工**：可见行投影负责按每工作区的显示上限生成会话行与“查看更多”说明行；弹层持有每个工作区当前显示数量（默认 20），并负责增量展开、`Ctrl+A` 展开/收起、重置与光标规则。这样折叠、搜索、归档过滤和重绘都走同一套可见行计算，不引入第二个列表数据源。
- **分页只作用于普通展开视图**：搜索视图保持“列出全部命中会话”的既有语义（SPEC Don't）；折叠工作区、关闭/重开 `/bg`、切换标签时清除该工作区的分页记录（SPEC A4）；仅移动光标不重置。
- **初始 20 条上限优先于当前会话自动选中**：当前会话若排在第 20 条之后则不可见，沿用现有“当前行不可见时回退到当前工作区父行”的规则，不突破 20 条（SPEC A11）。
- **整屏是弹层自身状态 + 布局可见性协作**：`BackgroundModal` 持有 `fullscreen` 状态并接收“整屏可用总行数”与重绘回调；整屏时用终端总行数替代半屏行预算、取消 `maxVisible` 窗口上限，并保留所有标签/搜索/光标/展开状态。`AppLayout` 根据当前弹层的 `fullscreen` 声明隐藏 transcript，从而与既有 composer 隐藏规则一起让弹层独占整屏；关闭或收回时恢复。整屏状态不持久化，新弹层默认普通 modal。
- **不新增依赖、不改变数据源**：分页、快捷键和整屏都只基于现有 `WorkspaceBoard`、`BackgroundModal` 选项与 App 布局；i18n 文案集中在 `src/i18n/en.ts`，帮助与文档同步更新。
- **测试兼容性**：测试作者只能通过现有公开接口（`buildWorkspaceTree` 现有参数、`BackgroundModal` 现有构造选项与 `handleInput`/`render`、`createLayout`/`App` 的现有选项、`HELP_SECTIONS`）编写可在实现前通过类型检查的测试；需要观察新增状态时用结构化对象/类型断言，不得在测试阶段修改 `src/` 类型。

### 共享契约

1. **工作区可见会话分页**：普通（非搜索）视图中，每个已展开工作区先按现有归档过滤得到可见会话列表；默认最多显示前 20 条。若可见会话数大于显示上限，则在第 `limit` 条会话后输出且仅输出一条可被光标选中的“查看更多”行，正文为 `Show more ({remaining} remaining)`（`remaining = 可见会话数 - limit`），无状态点、无时间、缩进与会话子行一致；其行 id 在同一工作区重建时保持稳定。搜索视图中不出现“查看更多”行且不截断命中会话。
2. **增量展开、光标与重置**：在“查看更多”行按 `→` 或 `Enter` 使该工作区显示上限增加 10（不超过可见会话总数）；仍有剩余时“查看更多”行继续存在且光标保持在它上面；最后一批展开使说明行消失时，光标落到本次新显示的最后一条会话子行。工作区初始可见上限为 20；按 `←` 折叠工作区、切换标签、关闭后重新打开 `/bg` 会清除该工作区的分页记录（重新展开回到 20）；仅移动光标离开再回到同一工作区不重置。
3. **`Ctrl+A` 展开/收起**：焦点在当前工作区父行、其任意会话子行或“查看更多”行时，`Ctrl+A` 作用于该工作区。工作区当前折叠时，展开工作区并显示其全部可见会话；工作区已展开且未显示全部会话时，显示全部可见会话；工作区已展开且已显示全部会话时，恢复为最多 20 条（超出时重新出现“查看更多”行），保持工作区展开；若焦点原在随后被隐藏的会话行，光标回到该工作区父行。可见会话数不超过 20 时切换不产生可见变化。
4. **初始光标回退**：打开 `workspace` 标签时当前工作区仍自动展开；若当前会话位于前 20 条内则光标选中当前会话，否则选中当前工作区父行（不为了显示当前会话增加显示上限）。
5. **分页相关文案与帮助**：`workspace` 标签底部提示包含 `ctrl+a` 的展开/收起提示；“查看更多”行获得焦点时提示包含 `enter`/`ctrl+a` 的相应动作；`/help` 的 Background 分区新增 `ctrl+a` 条目说明展开/收起当前工作区全部会话。已有其他提示/帮助项保持可用。
6. **`Ctrl+Z` 整屏切换**：`BackgroundModal` 初始处于普通 modal 状态；在任意标签（包括加载中、失败、空态）按 `Ctrl+Z` 切换整屏/普通 modal，切换时请求重绘且不把该键交给搜索输入、不改变当前标签、搜索文本、光标、展开集合或分页记录。整屏时弹层行预算使用终端总行数而非半屏预算，列表不再受 `maxVisible` 条数上限限制，按终端宽高完整渲染且不溢出；终端尺寸变化后按新尺寸重排。关闭后重新打开 `/bg` 默认回到普通 modal。
7. **整屏布局协作**：当活动弹层声明 `fullscreen === true` 时，`AppLayout` 隐藏 transcript，且既有规则继续隐藏 Working/附件条/编辑器/状态栏，使弹层独占整屏；切换回普通 modal 或关闭弹层后 transcript 恢复可见。无弹层时全局 `Ctrl+Z` 撤销 pending 消息的行为不变；`/bg` 打开时 `Ctrl+Z` 只切换弹层形态。
8. **整屏相关文案与帮助**：所有 `/bg` 标签的底部提示包含 `ctrl+z` 整屏/modal 切换提示；`/help` 的 Background 分区新增 `ctrl+z` 条目；全局与编辑器分区的 `ctrl+z` 撤销条目保留。

## 2. 阶段拆分

### P1 工作区会话分页与 `Ctrl+A`

- **Outcome**：`/bg` 的 `workspace` 标签按工作区默认只显示最多 20 条会话，超出时显示可选择的“查看更多”行，`→`/`Enter` 每次再显示 10 条；`Ctrl+A` 切换当前工作区全部/最多 20 条；折叠/切标签/重开重置分页；搜索视图保持完整命中列表；相关底部提示与 `/help` 的 `ctrl+a` 条目可用。
- **Depends on**：none
- **Parallel**：与 P2 共享 `background-modal.ts`、i18n 与 help 文件，serial
- **Test scope**：`test/background-modal.test.ts`、`test/app-e2e-background.test.ts`、`test/help-modal.test.ts`（必要时更新其中既有 40 条会话用例的期望）
- **Impl scope**：`src/ui/workspace-tree.ts`、`src/app/background-modal.ts`、`src/i18n/en.ts`、`src/ui/help-modal.ts`
- **Test contract**：
  - 通过 `BackgroundModal` 的现有构造选项注入含 25/45 条可见会话（以及归档会话）的 `workspace` 数据：初始渲染只出现前 20 条会话与 `Show more (N remaining)` 行，不出现第 21 条及其后会话；工作区行尾计数仍为总可见会话数。
  - 以 `\u001b[C`（右键）或 `\r`（Enter）在选中的 `Show more` 行上触发：每次增加 10 条，剩余数为 25→15→5→说明行消失；每次仍有剩余时选中行仍为 `Show more` 行，最后一批后选中行为本次最后显示的会话；纯树投影 `buildWorkspaceTree` 使用既有参数/返回结构可验证默认 20 条与分页行，但不得依赖尚未存在的公开选项名（若确需构造扩展选项，应保证测试在实现前仍能类型检查）。
  - 折叠（`←`）后重新展开（`→`）、关闭并重建 `BackgroundModal`、切换标签再切回后回到 20 条；仅移动光标离开当前工作区再移回不重置已增加的数量。
  - 25/45 条会话数据下，在工作区父行、会话行或 `Show more` 行按 `\u0001`（`Ctrl+A`）：先展开全部会话；再次按同一键回到最多 20 条并恢复 `Show more` 行；对折叠工作区按 `Ctrl+A` 会展开并显示全部；收起时焦点原在被隐藏会话上则落到该工作区父行；20 条以内工作区按 `Ctrl+A` 不丢失会话。
  - 当前会话排在第 40 条（共 40 条）时，初始只显示前 20 条与 `Show more (20 remaining)`，光标在当前工作区父行；移动到 `Show more` 行追加到 30 条仍不显示第 40 条，再追加到 40 条后当前会话可见。
  - 搜索查询命中某工作区超过 20 条会话时仍显示全部命中会话且没有 `Show more` 行；清空搜索后恢复搜索前的展开集合、光标与分页状态。
  - 底部 `workspace` 提示包含 `ctrl+a` 相关动作；`Show more` 行获得焦点时提示包含 `enter` 与 `ctrl+a`；`HELP_SECTIONS` 的 Background 分区包含 `ctrl+a` 条目且所有 help 文案键存在。
  - 端到端：通过真实 `/bg` 命令与工作区注册表加载超过 20 条会话的工作区，验证初始 20 条 + `Show more`、`Enter`/`→` 追加、折叠/重开重置与 `Ctrl+A` 全量/回收；既有工作区操作回归用例继续通过。
- **Inputs**：`SPEC.md` A1–A6、A11；共享契约 1–5；`docs/feature-catalog/08-background-view.md` §8.2；`docs/feature-catalog/13-keyboard-and-mouse.md` §13.1；现有 `src/ui/workspace-tree.ts`、`src/app/background-modal.ts`、`src/i18n/en.ts`、`src/ui/help-modal.ts` 与对应测试。
- **Acceptance**：SPEC A1、A2、A3、A4、A5、A6、A11（以及 A10 的 `workspace`/`/help` `ctrl+a` 部分）
- **Notes**：40 条会话且当前会话在末尾的既有 `maxVisible` 测试需按新契约更新期望，不能保留“打开即显示第 40 条”的旧断言；搜索视图不得被分页改变。

### P2 整屏 `Ctrl+Z` 切换

- **Outcome**：`/bg` 任意标签按 `Ctrl+Z` 可在普通 dock modal 与整屏之间切换；整屏独占终端并利用全部高度显示列表，收回后恢复半屏 modal 与 transcript；切换保留弹层内状态；关闭重开默认普通 modal；关闭弹层后编辑器/状态栏恢复；主界面 `Ctrl+Z` 撤销 pending 行为不变；相关提示与 `/help` 条目可用。
- **Depends on**：P1（共享 `background-modal.ts`、`src/i18n/en.ts`、`src/ui/help-modal.ts` 与测试文件）
- **Parallel**：与 P1 serial
- **Test scope**：`test/background-modal.test.ts`、`test/layout-status.test.ts`、`test/app-e2e-background.test.ts`、`test/help-modal.test.ts`
- **Impl scope**：`src/app/background-modal.ts`、`src/app/background-controller.ts`、`src/app/tui-app.ts`、`src/ui/layout.ts`、`src/i18n/en.ts`、`src/ui/help-modal.ts`
- **Test contract**：
  - `BackgroundModal` 通过现有选项构造后，`\u001a`（`Ctrl+Z`）在 `workspace`/`jobs`/`subagents`/`team` 任一标签、加载中或空态下均可切换状态；可在测试中用结构化读取断言其 `fullscreen` 布尔状态先 false 后 true 再 false，且切换不改变当前标签、搜索文本与选中行。需要求重绘时通过可注入的既有/新增回调观察，但测试文件不得引用尚未存在的类型声明（可用结构化对象/断言）。
  - `createLayout` 在活动弹层对象声明 `fullscreen: true` 时渲染结果不包含 transcript 文本，只包含弹层内容且不包含编辑器/状态栏；同一弹层对象改为 `fullscreen: false` 或移除后 transcript 重新出现。测试中使用带可选 `fullscreen` 属性的普通对象变量，确保实现前也能通过类型检查。
  - 端到端（`createAppHarness` 或等价 App 测试，终端如 100×40）：打开 `/bg` 为普通 modal（沿用半屏高度断言）；按 `\u001a` 后屏幕不出现 transcript/编辑器/状态栏，弹层顶线位于首行并占满整屏高度，能显示超过半屏预算的列表行；再按 `\u001a` 恢复半屏高度且 transcript 重新出现（编辑器/状态栏在弹层打开时仍按既有规则隐藏，关闭弹层后恢复），当前标签、搜索文本、光标与工作区展开/分页数量保持不变。
  - 端到端验证四个标签均可整屏切换；整屏下改变终端尺寸后不溢出且重新按整屏高度布局；整屏关闭后重新打开 `/bg` 默认普通 modal 状态。
  - 端到端验证 `/bg` 打开时按 `Ctrl+Z` 不撤销 pending 消息，而关闭 `/bg` 后主界面 `Ctrl+Z` 仍按既有行为撤销；相关既有测试继续通过。
  - 所有 `/bg` 标签底部提示包含 `ctrl+z` 相关动作；`HELP_SECTIONS` 的 Background 分区包含 `ctrl+z` 条目，全局/编辑器 `ctrl+z` 撤销条目仍存在且所有 help 文案键存在。
- **Inputs**：`SPEC.md` A7–A10；共享契约 6–8；`docs/feature-catalog/08-background-view.md` §8.1；`docs/feature-catalog/13-keyboard-and-mouse.md` §13.1–13.2；`docs/visual-style-guide/04-modal-style.md` §4.2；现有 `src/app/background-modal.ts`、`src/app/background-controller.ts`、`src/app/tui-app.ts`、`src/ui/layout.ts`、`src/i18n/en.ts`、`src/ui/help-modal.ts` 与对应测试。
- **Acceptance**：SPEC A7、A8、A9、A10（以及 A3/A4/A6 的状态保持部分）
- **Notes**：不要新增整屏持久化；整屏高度每次渲染从终端行数读取以支持 resize；`Ctrl+Z` 必须由弹层优先消费，不能落回全局 undo。

## 3. 集成顺序与验证

1. 独立测试作者按 P1、P2 契约依次提交测试（修改同一测试文件时串行），并记录每阶段红证据（行为断言失败，而非编译/类型/harness 错误）。测试提交必须通过 `npm run typecheck`。
2. 经用户确认测试集后，独立实现者按 P1、P2 顺序实现（不得修改测试文件），分别运行目标测试并记录转绿证据，然后分别提交实现。
3. 门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check`。
4. 行为验证通过后同步文档：`docs/feature-catalog/08-background-view.md`、`docs/feature-catalog/13-keyboard-and-mouse.md` 及 `zh-CN/` 对应文件；`docs/visual-style-guide/04-modal-style.md` 及 `zh-CN/` 对应文件（说明 `/bg` 可由 `Ctrl+Z` 切换整屏，整屏不受半屏预算限制）。
5. 独立 reviewer 按 `tdd-review` 产出 `REVIEW.md`；如有问题执行单轮 FIX。

## 4. 风险与 TBD

- **既有测试期望变更**：40 条会话且当前会话在末尾的 `maxVisible` 用例、各标签底部提示精确文案、`/help` 键位集合断言会因新契约改变，必须由测试作者先更新，实现者不得直接改测试。
- **整屏布局耦合**：`AppLayout` 通过弹层可选 `fullscreen` 属性决定 transcript 可见性；需同时覆盖真实 pi-tui 布局渲染与直接 `layout.render(width)` 单元测试，避免只在其中一条路径生效。
- **整屏重绘**：弹层切换整屏后需要触发 force repaint，否则布局树变化不会立即反映到终端；端到端测试必须在不额外输入的情况下渲染验证。
- **i18n 共享**：P1/P2 都会改 `src/i18n/en.ts`、`src/ui/help-modal.ts` 和提示文案，必须串行并在 P2 更新 P1 的提示断言时保持 P1 行为不回退。
