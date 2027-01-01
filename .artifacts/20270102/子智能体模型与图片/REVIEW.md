# Review - 子智能体模型切换与图片附件

## Phase status
| Phase | Status | Notes |
|---|---|---|
| P1 子智能体模型切换与图片附件实现 | completed | 实现提交 `7c1fe90` 仅改 11 个 `src/` 文件；`SessionFeed.selectModel`、`SubagentsLike.selectModelByUser`/图片 `content`、冷快照 `model/selection` 解析与状态投影、只读拒绝、错误映射、旧错误/文案清理均已落地。A1–A6 均有应用层与适配器/运行时层测试。**FIX 后**：Important #1 已由 `3ee3040`（测试）与 `cd8285e`（实现）修复，主线程复跑全部门禁通过。 |
| P2 功能目录与版本状态同步 | completed | 文档提交 `e5e6406` 更新 04/08/09 中英文、版本 README 与 alpha.3 版本记录 2.2 行/结论；文档测试 `0ac0b3d` 先于文档实现并有过红证据；HEAD 21/21 文档测试通过。**FIX 后**：Important #2 已由 `3ee3040`（测试）与 `cd8285e`（文档恢复 `4.12.1、4.12.2`）修复，文档测试 21/21 通过。 |

### 验收标准映射（SPEC A1–A7）
| 验收项 | 覆盖测试（均在 `test/`） | 结论 |
|---|---|---|
| A1 live `/model` 经 `selectModelByUser`、状态/`next request`/`[current]`、不写默认 | `subagent-model-images.test.ts`：`/model in a live continuable subagent calls selectModelByUser...`、`/provider Choose model in a live continuable subagent...`、`main session model and effort changes...`；`runtime.test.ts`：`live subagent model selection delegates to selectModelByUser without mutating the borrowed Agent`；`session-adapter.test.ts`：`subagent model selection delegates to the subagent hook...` | 通过 |
| A2 失败/只读路径保留原状态、不写默认、失败提示、只读不调用宿主 | `subagent-model-images.test.ts`：`selectModelByUser rejection or absence keeps the old selection...`、`read-only live one-shot subagent rejects model and effort switches...`、`unknown-mode live and cold subagents are read-only...`；`provider-controller.test.ts`：`showModel reports a failed apply...`、`showModel skips the global default save...`、`showEffort reports a failed apply...`；`runtime.test.ts`：`subagent model selection fails when selectModelByUser is missing or rejects, and read-only rejects before host calls`；`session-adapter.test.ts` / `subagent-history-adapter.test.ts` 只读与缺 hook 用例 | 通过 |
| A3 冷快照持久化 `model/selection` 初始显示与切换、不写默认 | `subagent-model-images.test.ts`：`cold continuable snapshot shows the recorded model and switches through selectModelByUser via /model and /effort`；`runtime.test.ts`：`cold subagent snapshots reflect the latest durable model selection and ignore malformed records`、`cold snapshot model selection delegates to selectModelByUser and updates the snapshot selection`；`subagent-history-adapter.test.ts`：`cold status starts from the facade current model and modelChanged updates and emits status`、`cold model selection delegates to the selectModel hook...` | 通过 |
| A4 live 图片发送 text-first/顺序/base64、queue/steer、成功清理/失败保留 | `subagent-model-images.test.ts`：`live continuable subagent sends pending images through host prompt and clears them on success`；`runtime.test.ts`：`live continuable subagent prompt forwards ordered text and base64 images`；`session-adapter.test.ts`：`subagent prompt hook receives text, ordered images and the delivery mode` | 通过 |
| A5 冷快照图片发送、首次接受后重绑、只读拒绝输入 | `subagent-model-images.test.ts`：`cold continuable subagent sends images through host prompt and rebinds live`、`read-only subagent rejects text and images with the read-only notice...`；`runtime.test.ts`：`cold continuable subagent prompt forwards images through the same host route`、`read-only live subagent adapter exposes no prompt or interrupt route`（扩展图片断言）；`subagent-history-adapter.test.ts`：`cold prompt hook forwards ordered images and image-only sends`、只读用例 | 通过 |
| A6 宿主图片错误映射、旧文案消失、未准入不发送 | `subagent-model-images.test.ts`：`subagent image prompt maps MODEL_DOES_NOT_SUPPORT_IMAGES...`、`other subagent attachment-invalid errors map to the image-rejected notice...`、`missing attachments service fails a subagent image send before host prompt...`；`runtime.test.ts`：`subagent image prompt errors map to image domain errors and other host errors propagate`、`cold subagent image prompt errors map to the same image domain errors`、`subagent image sends without an attachments service fail before calling host prompt`；`session-adapter.test.ts` / `subagent-history-adapter.test.ts` 旧断言已替换 | 通过 |
| A7 文档与门禁 | `version-change-docs.test.ts`：2.2 行、结论缺口、README 摘要、04/08/09 中英 8 组文档测试；本轮复跑全部门禁 exit 0（见 TDD checks） | 通过（但整体状态行存在无关引用误改，见 Important finding） |

### Test contract 映射（PLAN P1/P2）
| 契约要求 | 覆盖测试 | 结论 |
|---|---|---|
| `/model` live continuable：请求形状、状态立即更新、运行中 `next request`、重开 `[current]`、不保存默认；拒绝/缺失提示并保留原状态 | `subagent-model-images.test.ts` `/model...`、`selectModelByUser rejection or absence...`；`runtime.test.ts` live selectModel 委托/缺失/拒绝；`provider-controller.test.ts` 异步 result 与失败用例 | 已覆盖 |
| `/effort` 同路由、不写默认、失败提示；主会话仍走 Agent 并保存默认 | `subagent-model-images.test.ts` `/effort in a live...`、`main session model and effort changes...`、失败用例；`provider-controller.test.ts` `showEffort...` 两例；`session-adapter.test.ts` `main session model selection...` | 已覆盖 |
| 冷快照持久化 `model/selection` 初始状态/选择器当前标记；`/model` 或 `/effort` 带 child id 调宿主并更新快照，不写默认 | `subagent-model-images.test.ts` `cold continuable snapshot...`；`runtime.test.ts` 冷快照解析/畸形忽略/委托更新 facade；`subagent-history-adapter.test.ts` 冷状态与 modelChanged | 已覆盖 |
| 只读（one-shot/未知）`/model`、`/effort` 不调宿主、不改模型/全局默认且提示；不发文字/图片 | `subagent-model-images.test.ts` 只读 live one-shot、未知 live+cold、只读输入用例；`runtime.test.ts` 只读模型选择与只读图片发送；两个适配器测试 | 已覆盖 |
| live 与冷 continuable 发送文字+多图/仅图片：text-first、顺序、base64、`mediaType`/`name`、delivery 映射；成功仅移除本次图片、失败保留草稿与全部图片 | `subagent-model-images.test.ts` live 两图（含 `name`、steer、本地准入 0）、冷图+重绑、失败保留草稿/图片；`runtime.test.ts` live text+2 图与仅图片（steer/queue）、冷图；`session-adapter.test.ts` steer/queue 与仅图片；`subagent-history-adapter.test.ts` 顺序与仅图片 | 已覆盖（快照隔离清理复用既有 `TuiApp.submit` 共享逻辑，本轮未为此新增子智能体专属并发粘贴测试） |
| 子智能体图片错误映射；附件服务缺失不调 prompt；只读发送仅只读提示且不调 prompt | `subagent-model-images.test.ts` 三个错误/缺失用例与只读输入用例；`runtime.test.ts` 两映射用例、其他宿主错误原样传播、缺附件服务两路径 | 已覆盖 |
| 旧子智能体图片拒绝/文本限制断言被新契约替换；主会话既有测试保持通过 | 测试提交 diff 移除了旧 `SubagentAttachmentUnsupportedError`/文本限制用例并替换为新契约；`npm test` 全量 1928 pass / 0 fail | 已覆盖 |
| 适配器/运行时层：`send` 传 `(text, images, delivery)`；主会话仍走本地附件准入；模型选择 hook/持久化标记；冷状态反映初始/切换模型；缺 `selectModelByUser` 显式失败；冷 `modelChanged` 更新并回调 | `session-adapter.test.ts`、`subagent-history-adapter.test.ts`、`runtime.test.ts` 对应新增用例；主会话图片/附件既有测试在 `npm test` 中全部通过 | 已覆盖 |
| P2：2.2 行状态与描述（`selectModelByUser`/prompt 图片/live+冷/只读/不写默认/测试证据/无旧缺口措辞） | `version-change-docs.test.ts` `item 2.2 records...` | 已覆盖 |
| P2：结论与整体行不含 2.2；未实现行仅 2.6.1/2.10/2.12；实验性条目保持 ⏸️；其他章节不误改 | `version-change-docs.test.ts` `version baseline statuses...`、`conclusion TUI gap statement no longer lists 2.2`、`unimplemented TUI feature rows remain 🟥`、`experimental entries remain ⏸️`、4.1/4.6/4.8/4.12/4.18/4.19 既有断言；整体行中无关的 4.12 引用回归未被断言捕获 → finding | 已覆盖但存在文档回归 |
| P2：功能目录 08/04/09 中英文说明行为、删除旧限制描述；README 摘要移除 2.2 | `version-change-docs.test.ts` 08 EN/ZH、04 EN/ZH、09 EN/ZH 共 6 个测试 + `version changes README alpha.3 summary...` | 已覆盖 |

## TDD checks
- History and ownership: pass。提交顺序与文件范围核对：`50e712b`（仅 SPEC.md）→ `12f3400`（仅 PLAN.md）→ `6faf93e`（仅 7 个测试文件）→ `06882f8`（仅 `test/runtime.test.ts` 测试夹具修正）→ `7c1fe90`（仅 11 个 `src/` 文件，无测试文件）→ `0ac0b3d`（仅 `test/version-change-docs.test.ts`）→ `e5e6406`（仅 8 个 docs 文件）。测试提交均先于其实现提交；实现提交未改测试；测试提交中未发现 `skip`/`todo` 或删减既有无关断言；旧契约断言替换属于契约变更本身。
- Evidence: pass。主线程记录：`6faf93e` 后 `npm run typecheck` exit 0，新测试对旧行为出现断言红；`06882f8` 修正测试夹具后 `test/runtime.test.ts` 71 pass / 9 fail（均断言失败而非编译错误）；`7c1fe90` 后 `npm run typecheck` exit 0、7 文件目标套件 196 pass / 0 fail、`npm test` 1919 pass / 0 fail、lint/format/arch 均 exit 0；`0ac0b3d` 后 typecheck exit 0、文档测试 10 断言失败/12 通过；`e5e6406` 后文档测试 21/21、`npm test` 1928 pass / 0 fail、其余门禁 exit 0。本轮在 HEAD `e5e6406` 独立复跑结果：
  - `npm run typecheck` → exit 0
  - `npm test` → exit 0；`tests 1928`、`pass 1928`、`fail 0`、`cancelled 0`、`skipped 0`
  - `npm run lint` → exit 0（`Checked 341 files`）
  - `npm run format:check` → exit 0（`Checked 341 files`）
  - `npm run arch:check` → exit 0（`arch check passed (158 source files, 340 total files, zero baseline)`）
  - 安全预检：`git diff f6bba0a..HEAD -- src/ | grep -nE '^\+.*(api_key|secret|token|exec\(|execSync|spawn|child_process|...)` 无匹配；300 行新增 `src/` 代码中未见硬编码密钥、字符串拼接 SQL/shell、或未校验输入直接使用；新增选择请求来自模型目录/选择器，图片 base64 负载仅在 continuable、非只读且附件服务存在时交给宿主 `subagents.prompt`。
- Test quality: pass。新增测试通过公开边界断言可观察行为：应用层经 `App` + `FakeTerminal` + `DshRuntime` 假宿主服务观察宿主请求、状态栏、提示与草稿/图片保留；适配器/运行时层经 `prepareSubagent`/`createSessionAdapter`、`send`/`selectModel`/`currentStatus`/facade `model.current()` 断言，不 mock 被测单元、无实现细节字段断言、无 test-only 生产分支；错误映射测试同时覆盖结构化映射与无关宿主错误原样传播。文档测试断言用户可见文档内容与契约关键词，非内部实现细节。定向应用层测试使用固定 `settle` tick 次数，但均为本地确定性异步；本轮全量通过。
- Overfitting: pass。生产实现无测试专用分支、无测试模型名/路径硬编码；`normalizeModelSelection`、`mapSubagentPromptError`、`lastModelSelection` 均通用处理缺失/畸形输入与结构化错误；主会话路径保持兼容；未新增依赖或越层导入，`arch:check` 通过。
- Test changes: 已由独立测试作者在 `3ee3040` 补充（仅 `test/dialog-host.test.ts`、`test/provider-controller.test.ts`、`test/version-change-docs.test.ts`）：`DialogRequest.canCancel` 忽略取消守卫、ProviderController apply 在途时 Esc/外部取消被忽略且仅由完成路径结算一次、文档测试改用精确 2.2 边界并断言保留 `4.12.1`/`4.12.2`。测试提交先于修复提交 `cd8285e`；实现提交未改测试。

## Findings
### 五轴审查
- Correctness: 发现 1 个 Important（异步模型应用期间的取消/结算竞争，见 Important 1）；其余 A1–A7 主流程与边界经代码、测试和宿主 alpha.3 源码核对一致。
- Readability: none。
- Architecture: none。新增端口方法与 hook 符合现有适配层/核心端口分层，宿主调用集中在 `DshSessionHost`，未反向依赖宿主包或 Web 客户端。
- Security: none。已逐项核对 `tdd-review/references/security-checklist.md`：无硬编码密钥/日志泄漏、无 SQL/shell/HTML 拼接、无新增依赖；模型选择与图片 payload 仅转交宿主服务，子会话授权、图片类型/大小/数量准入与模型图片能力校验仍由宿主 `selectModelByUser`/`prompt` 负责，TUI 未新增绕过路径；只读子智能体在调用宿主前拒绝，附件服务缺失时在调用宿主前失败。
- Performance: none。`lastModelSelection` 仅在打开冷快照时对历史事件做一次从尾向前的线性扫描；无 N+1、循环 I/O 或无界增长。

### Critical
无。

### Important
- [x] `src/app/provider-controller.ts:244`（相关 `cancel` 在 `:270`） - `finish` 在 `await applySessionModel` 期间保持 picker 可交互，但 `cancel`/外部关闭仍立即 `settle(...)` 使选择器先以 `cancelled`/`back` 结束；在途的宿主选择不会被取消或丢弃，完成后仍会更新状态（主会话还可能执行 `persistDefaultSelection`），且 `/provider` 调用方会提前继续循环并可能并发打开新的选择流程。这使“选择器在应用流程完成后关闭/结算”失效，并留下在应用进行中取消/重开的竞态窗口。建议在 `applying` 为真时忽略取消/外部关闭（或在取消时标记并忽略在途结果/中止宿主请求），只由 apply 完成路径结算一次；同时由独立测试作者补充“apply 在途时按 Esc/关闭”回归测试。**FIX（`3ee3040` 测试、`cd8285e` 实现）**：`DialogRequest` 新增可选 `canCancel(reason)`，`DialogHost.cancelTop`/`closeOwner`/`closeSession`/`closeAll` 对拒绝取消的条目保持打开且不结算/不 dispose/不计数；`openModelPicker` 在 `applying` 期间对 Esc、effort 返回与外部取消均拒绝取消，只由 apply 完成路径 `settle('applied')` 一次；新增 dialog-host 与 provider-controller 回归测试，修复前断言红（`cancelTop` 返回 true、Esc 提前 settle 计数 1），修复后通过。
- [x] `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md:40` - 整体状态行把无关的 `4.12.1、4.12.2` 改为不存在的 `4.12`，丢失了 12.1/12.2 两个条目引用；这超出 A7 仅移除 2.2 缺口的要求，违反 PLAN P2“保留其他未完项口径/不误改其他条目”的约束，且现有文档测试未断言该部分。建议恢复为原措辞 `4.12.1、4.12.2`，只保留移除 2.2 的变更。**FIX（`3ee3040` 测试、`cd8285e` 文档）**：整体状态行恢复 `4.12.1、4.12.2`（仍移除 2.2），文档测试改用独立 2.2 边界断言并显式要求保留 `4.12.1`/`4.12.2`；修复前该新增断言红，修复后 `npm test` 1930/1930 通过。

### Suggestion
无。

## Verdict
- [ ] Approve (no items to fix)
- [x] Request changes (Critical or Important items exist)

## FIX 记录

| 项 | 状态 | 证据 |
|---|---|---|
| 单轮 FIX：Important #1 ProviderController apply 进行中取消/结算竞争；Important #2 版本整体状态行 `4.12.1、4.12.2` 引用回归 | fixed | `3ee3040` test（仅 3 个测试文件，红：49 tests / 46 pass / 3 fail，均为断言失败）；`cd8285e` fix（仅 `src/app/dialog-host.ts`、`src/app/provider-controller.ts`、`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`）后目标测试 49/49 退出码 0；主线程复跑 `npm run typecheck`、`npm test`（1930 tests / 1930 pass / 0 fail）、`npm run lint`、`npm run format:check`、`npm run arch:check` 全部退出码 0 |

结论：Request changes。存在 2 项 Important（异步模型应用取消竞争、版本整体行无关引用回归）。已按流程执行单轮 FIX 并由独立测试作者先补回归测试、修复者再修复：`3ee3040`（仅测试）先红，`cd8285e`（实现与文档）后绿；主线程复跑全部 5 条门禁与目标测试均退出码 0。按 TDD 约定单轮 FIX 后不再复审，所有 Findings 已关闭。
