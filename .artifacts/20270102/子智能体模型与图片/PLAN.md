# PLAN — 子智能体模型切换与图片附件

> 日期：2027-01-02 | 依据：`.artifacts/20270102/子智能体模型与图片/SPEC.md`（已确认）与 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` §2.2

## 1. 方案与关键决策

### 1.1 总体方案

- 不新增依赖，沿用 TUI 的结构化宿主端口 `SubagentsLike`（`src/core/ports/services.ts`）：扩展 `prompt` 请求的 `content` 以支持 text + base64 image，新增可选的 `selectModelByUser(request, signal)`，分别对应宿主 `@deepseek-ai/dsh-subagent@0.2.3-alpha.3` 的 `SubagentRuntime.prompt` / `selectModelByUser`。
- 子智能体的模型/强度切换统一经由会话适配层委托宿主 `selectModelByUser`，不再直接改子智能体 Agent 的模型；`SessionFeed` 增加异步模型选择入口并返回是否应持久化全局默认（主会话为是，子智能体为否），`ProviderController` 据此决定是否写入 DSH 全局默认模型。
- 子智能体图片发送由适配层把「文字 + 顺序图片」交给宿主会话适配层，再组装为宿主 `prompt` 的 `content`（文字在前、图片在后、base64 编码、保留可选 `name`）；不调用本地 `admitPromptContent`，由宿主完成图片准入与模型图片能力校验；宿主返回的图片错误映射为与主会话一致的领域错误与提示。
- 冷历史快照（`SubagentHistoryAdapter`）与 live 借用子智能体走同一套契约：从持久化事件中读取最近一次 `model/selection` 作为初始当前模型；模型选择成功后更新本地快照当前选择；首次 prompt 接受后仍按既有路径重绑 live；只读子智能体（one-shot/未知）拒绝模型切换与输入。
- 同步移除过时的「子智能体只接受文本」限制错误与提示文案，并更新功能目录 04/08/09 中英文、版本改动文档 2.2 行、版本目录摘要及对应文档测试。

### 1.2 关键决策

- **模型切换只走宿主控制面**：宿主 `selectModelByUser` 负责模型目录校验、effort 解析、child lock 串行化、持久化 barrier、冷子智能体 maintenance restoration 与结构化失败码；直接调用 `Agent.model.select` 会绕过校验与持久化确认，且对冷快照 facade 是空操作，因此对所有子智能体统一委托宿主。
- **子智能体切换不写全局默认**：主线 `ProviderController` 现有逻辑在模型/强度应用后总是保存 DSH 全局默认；子智能体路径必须通过返回值或契约让调用方跳过保存，仅更新当前子智能体的会话状态与界面。
- **冷快照的当前模型来自持久化历史**：冷快照 Agent facade 的 `model.current()` 反映日志最近一次 `model/selection`；宿主切换成功后更新快照当前选择，使状态栏、模型选择器 `[current]` 与 `/effort` 的当前值一致；冷快照的状态显示也要实现模型变更投影而不是空操作。
- **图片准入交给宿主**：宿主 `prompt` 明确要求调用方传 base64 图片片段并在宿主侧准入；TUI 本地只检查附件服务缺失（缺失时提前给出与主会话一致的不可用错误），其余模型不支持/附件被拒绝映射宿主结构化错误。
- **只读仍严格拒绝**：只读子智能体不注入 `selectModel`/`prompt` 路由，适配层在读取前就拒绝文字、图片与模型切换，不产生宿主调用，不丢草稿与图片。
- **主会话行为保持不变**：主会话模型选择仍直接应用到当前 Agent 并返回需要持久化默认；主会话图片路径仍使用本地附件准入与原有错误类型/提示。
- **旧限制清理**：删除已无使用场景的子智能体附件不支持错误类与旧提示 key/文案，避免残留误导。

### 1.3 共享契约

1. **宿主子智能体服务端口**
   - `SubagentsLike.prompt(request, signal)` 的 `content` 支持两类片段：`{ type: 'text', text }` 与 `{ type: 'image', mediaType, data(base64), name? }`，顺序为文字在前、图片按发送顺序在后；其余字段 `requestId`、`childSessionId`、`delivery`、`clientTimeZone` 语义不变。
   - `SubagentsLike.selectModelByUser(request, signal)` 为可选方法，请求包含 `childSessionId`、`provider`、`model`、可选 `reasoningEffort`，返回含可选 `selected` 的回执；方法缺失视为不可用并显式失败，不得静默成功。
   - 宿主调用失败保持结构化错误属性（如 `code === 'subagent/attachment-invalid'`、`details.reason`），TUI 以结构判断而非 `instanceof` 识别宿主远程错误。

2. **模型选择与状态契约**
   - `SessionFeed` 提供异步模型选择方法：输入完整选择 `{provider, model, reasoningEffort?}`；主会话应用到当前 Agent 并返回需要保存全局默认；子智能体（live 与冷快照）委托宿主 `selectModelByUser` 并返回不保存全局默认；服务缺失、只读或宿主拒绝时抛出错误，不改变当前模型展示与全局默认。
   - `SessionFeed.modelChanged(model, pending)` 在 live 子智能体沿用既有状态与 `next request` 标记逻辑；冷快照必须更新其状态模型并清理/设置 pending 后通知状态刷新，不能是空操作。
   - `ProviderController` 的模型/强度应用入口接收异步结果：仅当返回要求持久化全局默认时才保存默认模型；失败时保留原模型/强度与状态栏，显示既有失败提示（`/model`、`/provider` 选择模型用 `modal.model.applyFailed`，`/effort` 用 `command.effort.failed`）；模型选择器在应用流程完成后关闭/结算，失败路径也给出提示。
   - 冷快照进入时：若持久化事件末尾存在 `model/selection`，快照 facade 的当前模型、状态栏模型与模型选择器 `[current]` 显示该选择；宿主切换成功后本地选择同步更新。
   - 子智能体运行中切换模型时状态栏显示 `next request`，空闲/冷快照切换后直接显示新模型且无 pending 标记。

3. **子智能体发送与错误映射契约**
   - `SubagentAdapterHooks.prompt` 与冷历史适配器的 prompt 路由接受文字与图片（顺序为文字、图片列表）及投递模式；two adapters 保持共享同一投递语义（`interject`→`steer`、`queue`→`queue`、保持串行链）。
   - 宿主 `SubagentService` 请求组装：文字非空时在前，随后按附件条顺序的图片 base64 片段（`mediaType`、`data`、可选 `name`）；仍保留 `requestId` 与规范化本地时区。
   - 子智能体发送时若携带图片且附件服务缺失，在调用宿主前给出与主会话一致的附件不可用错误；若宿主返回 `subagent/attachment-invalid` 且 `details.reason === 'MODEL_DOES_NOT_SUPPORT_IMAGES'`，映射为 `ImageUnsupportedError`；其他 `subagent/attachment-invalid` 映射为 `ImageRejectedError`（原因取宿主消息）；其他宿主错误原样传播。
   - 成功发送后只移除本次发送快照里的待发送图片；任何失败（只读、附件服务缺失、模型不支持、附件被拒绝、宿主错误）都不移除图片且保留草稿，并展示对应既有提示；不再出现子智能体仅支持文本的提示。
   - 只读子智能体（one-shot/未知模式）对文字与图片均在调用宿主前以只读错误拒绝，不发起 prompt 或模型选择调用。

4. **文档与状态契约**
   - 功能目录 08（中英）§8.4 更新子智能体续聊与模型切换行为：continuable 子智能体支持文字与图片经 `subagents.prompt` 发送、宿主准入与模型图片校验；模型/强度经 `subagents.selectModelByUser` 只作用于子智能体且不写全局默认；冷快照读取持久化 `model/selection` 并支持切换；只读子智能体拒绝输入与模型切换；删除「不接受图片/文件附件」的旧描述。
   - 功能目录 04（中英）补充在进入的 continuable 子智能体中发送图片沿用主会话规则（顺序、错误提示、发送成功/失败后的图片与草稿状态）；09（中英）§9.1–§9.2 补充子智能体中的 `/model`、`/provider` Choose model、`/effort` 不写全局默认并在状态栏/当前标记反映子智能体选择。
   - 版本文档 2.2 行由 `🟥` 更新为 `✅`（以自动化适配器/应用测试与宿主源码核对为证据，不虚标真实模型在线验收），描述覆盖 live/冷 continuable 的模型切换与图片发送、只读拒绝、不写全局默认及测试证据；结论「TUI 明确缺口」与基线整体行移除 2.2，保留其他未完项与实验性口径；`docs/version-changes/v0.1.1/README.md` 摘要同步移除 2.2。
   - `test/version-change-docs.test.ts` 的未实现行清单移除 2.2，新增 2.2 状态/描述断言、结论/基线不再把 2.2 列为缺口的断言、以及功能目录 04/08/09 中英文关键行为与 README 摘要断言；其他未完成项与实验性条目断言保持不变。

### 1.4 公共观察缝与测试边界

- **应用层端到端**：`App` + 假终端输入 `/subagents` 进入子智能体，再用 `/model`、`/provider`、`/effort` 与图片粘贴提交；通过注入的 `DshRuntime` 假宿主服务观察 `selectModelByUser`/`prompt` 请求、全局默认是否保存、状态栏与提示文案。
- **运行时/适配器层**：`DshRuntime.prepareSubagent` + `createSessionAdapter` + `SessionAdapter`/`SubagentHistoryAdapter` 的 `load`、`send`、`modelChanged` 与状态输出；通过假 `SubagentsLike` 的 `prompt`/`selectModelByUser` 观察请求形状、错误映射与只读拒绝；通过构造带 `model/selection` 的持久化事件观察冷快照当前模型。
- **兼容性要求**：测试作者只能使用当前已存在的生产类型与公共入口；对新端口方法或新 hook 形态在测试中通过局部扩宽类型/结构断言表达期望，确保测试提交时 `npm run typecheck` 通过、新测试的失败是行为断言失败而非编译/导入错误。
- **不 mock 被测单元**：只伪造 DSH 宿主服务、终端、文件系统/剪贴板等外部边界；不拦截适配器内部 helper，不断言实现内部字段名。

## 2. 阶段拆分

### P1 子智能体模型切换与图片附件实现

- **Outcome**：TUI 中 live 与冷 continuable 子智能体可通过 `/model`、`/provider` Choose model、`/effort` 经宿主 `subagents.selectModelByUser` 切换模型/强度（不写全局默认、失败保留原状），可随消息经宿主 `subagents.prompt` 发送图片（含错误映射、只读拒绝与发送后图片清理）；主会话行为保持兼容；旧文本限制被移除。
- **Depends on**: none
- **Parallel**：serial（涉及共享端口、适配器、应用控制器与状态投影，写入范围重叠；不与 P2 并行）
- **Test scope**：
  - `test/subagent-model-images.test.ts`（新建，覆盖应用层与运行时/适配器层 A1–A6）
  - `test/session-adapter.test.ts`（更新子智能体 hook/图片旧期望，补模型选择契约）
  - `test/subagent-history-adapter.test.ts`（更新冷适配器 hook/图片旧期望）
  - `test/runtime.test.ts`（更新子智能体 prompt 请求类型与旧期望，补冷快照模型/图片路由）
  - `test/provider-controller.test.ts`（适配异步 `applySessionModel` 返回是否持久化默认，补失败与不保存路径）
  - `test/session-coordinator.test.ts`（FakeFeed 补齐新增会话 feed 方法）
  - `test/app-subagent-navigation.test.ts`（如子智能体假服务需要补齐可选方法或请求类型）
- **Impl scope**：
  - `src/core/ports/services.ts`
  - `src/core/ports/session.ts`
  - `src/core/errors.ts`
  - `src/core/transcript/types.ts`
  - `src/i18n/en.ts`
  - `src/adapters/dsh/attachments.ts`
  - `src/adapters/dsh/session-adapter.ts`
  - `src/adapters/dsh/subagent-history-adapter.ts`
  - `src/adapters/dsh/session-host.ts`
  - `src/adapters/dsh/subagent-*.ts`（如需独立的宿主错误映射辅助文件）
  - `src/app/tui-app.ts`
  - `src/app/provider-controller.ts`
- **Test contract**：
  - 通过 `App`/`DshRuntime` 假服务验证：
    - `/model` 在 live continuable 子智能体中调用 `selectModelByUser`（请求含 `childSessionId`、完整 provider/model/effort），状态栏立即更新、运行中显示 `next request`、重新打开选择器标记 `[current]`，且全局默认保存回调未调用；宿主拒绝或方法缺失时显示 `Could not switch model: …` 并保留原模型/effort/全局默认。
    - `/effort` 通过同一条宿主选择路径提交 provider/model+新 effort；成功只更新子智能体状态与 effort，不写全局默认；失败显示 `Could not change effort: …` 并保留原状态。主会话下两种入口仍调用 Agent 模型选择并保存全局默认。
    - 冷 continuable 快照历史末尾含 `model/selection` 时，进入后状态栏/模型选择器当前选择即为该值；通过 `/model` 或 `/effort` 切换后 `selectModelByUser` 收到该 child session id，快照当前模型与状态栏立即更新，不写全局默认。
    - 只读子智能体（one-shot/未知）执行 `/model` 或 `/effort` 不调用 `selectModelByUser`、不改变模型与全局默认，并给出失败提示；不发文字/图片。
    - 向 live 与冷 continuable 子智能体发送带文字+多张图片（及仅图片）时，`subagents.prompt` 的 `content` 为文字在前、图片按待发送顺序在后的 base64 片段（含 mediaType 与 name），delivery 正确映射 queue/steer；成功后仅移除本次图片，失败保留草稿与全部图片。
    - 子智能体图片发送遇到假宿主返回 `subagent/attachment-invalid`（`MODEL_DOES_NOT_SUPPORT_IMAGES`）时用户看到 `The current model does not support image input.`；其他附件拒绝原因显示 `Could not attach the image: <原因>`；附件服务缺失时用户看到 `Image attachments are unavailable in this profile.` 且不调用宿主 prompt；只读子智能体发送图片只显示只读提示且不调用宿主 prompt。
    - 旧行为断言（子智能体图片被本地拒绝、旧文本限制提示）被新契约替换；主会话既有模型/图片测试保持通过。
  - 适配器/运行时层验证：
    - `SessionAdapter` 与 `SubagentHistoryAdapter` 的 `send` 将 `(text, images, delivery)` 传给子智能体 prompt 路由；主会话仍走本地附件准入与既有错误；模型选择方法对子智能体委托 hook、对主会话应用 Agent 并返回持久化标记；冷快照状态能反映初始/切换后的模型。
    - 假宿主服务缺失 `selectModelByUser` 时模型选择显式失败；`modelChanged` 在冷快照更新状态模型并触发状态回调。
- **Inputs**：SPEC A1–A6；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` §2.2 与结论/基线缺口描述；宿主 alpha.3 `dsh-subagent` 的 `prompt`/`selectModelByUser`/`control-types`/`control.ts`/`manager.ts` 语义；现有 `src/core/ports/services.ts`、`session.ts`、`src/adapters/dsh/session-adapter.ts`、`subagent-history-adapter.ts`、`session-host.ts`、`src/app/tui-app.ts`、`provider-controller.ts`、`test/session-adapter.test.ts`、`test/subagent-history-adapter.test.ts`、`test/runtime.test.ts`、`test/provider-controller.test.ts`、`test/app-subagent-navigation.test.ts`、`test/app-e2e-models.test.ts`、`test/app-e2e-media.test.ts`；共享契约 1–3。
- **Acceptance**：SPEC A1–A6
- **Notes**：测试文件与生产文件写入范围严格不重叠；实现不得修改测试文件。保留 `scripts/check-arch.ts` 层级约束，不新增运行时/开发依赖，不导入宿主 `dsh-subagent` 或 Web 客户端包。移除旧 `notice.subagent.attachmentsUnsupported`/`NoticeMessageKey`/错误类时同步更新 `test/i18n.test.ts` 依赖的目录与类型。异步模型应用需注意已有 `/model`、`/provider`、`/effort` 测试等待时序；冷快照 model/selection 解析需兼容缺失或畸形事件。

### P2 功能目录与版本状态同步

- **Outcome**：功能目录 04/08/09 中英文文档描述子智能体模型切换与图片附件的新行为；版本文档 2.2 状态与实现/测试一致，不再列为 TUI 缺口；文档测试通过。
- **Depends on**: P1
- **Parallel**：serial
- **Test scope**：
  - `test/version-change-docs.test.ts`
- **Impl scope**：
  - `docs/feature-catalog/04-input-completion-and-attachments.md`
  - `docs/feature-catalog/zh-CN/04-input-completion-and-attachments.md`
  - `docs/feature-catalog/08-background-view.md`
  - `docs/feature-catalog/zh-CN/08-background-view.md`
  - `docs/feature-catalog/09-models-providers-and-accounts.md`
  - `docs/feature-catalog/zh-CN/09-models-providers-and-accounts.md`
  - `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`
  - `docs/version-changes/v0.1.1/README.md`
- **Test contract**：
  - 版本文档 2.2 行状态为 `✅`（或按实现证据诚实标注，不得仍为 `🟥`），描述提及 `selectModelByUser`/子智能体模型切换、`prompt` 图片附件、live 与冷 continuable 支持、只读拒绝、不写全局默认以及自动化测试证据；不得保留旧缺口措辞。
  - 结论「TUI 明确缺口」与基线整体行不再把 2.2 列为未实现缺口（消除 `2.2.2` 旧引用）；`unimplemented TUI feature rows remain 🟥` 清单只保留 2.6.1、2.10、2.12；实验性条目仍全为 `⏸️`，其他章节状态不被误改。
  - 功能目录 08 中英文说明 continuable 子智能体支持文字/图片发送与宿主准入、模型/强度通过宿主选择只作用于子智能体不写全局默认、冷快照读取持久化模型选择并可切换、只读拒绝输入与模型切换，且不再出现过时的「不接受图片/文件附件」描述。
  - 功能目录 04 中英文说明子智能体会话中的图片发送沿用主会话顺序/错误提示/草稿与图片保留规则；09 中英文说明子智能体中的 `/model`、Choose model、`/effort` 不保存全局默认并同步状态栏与当前标记。
  - `docs/version-changes/v0.1.1/README.md` 摘要的剩余 TUI 缺口不再包含 2.2。
- **Inputs**：SPEC A7；P1 的提交、测试与实现证据；`docs/feature-catalog/04-input-completion-and-attachments.md`、`08-background-view.md`、`09-models-providers-and-accounts.md` 及其中文版本现有结构；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 当前 2.2 行、结论与基线；`test/version-change-docs.test.ts` 现有断言风格；共享契约 4。
- **Acceptance**：SPEC A7
- **Notes**：仅改文档与对应文档测试；不改变官方条目顺序、编号、实验性口径，不把其他未完成项或未做的运行态验收误标为完成。

## 3. 集成顺序与验证

1. 独立测试作者按 P1 Test scope / Test contract 编写/更新测试并提交测试提交；验证 `npm run typecheck` 通过，运行目标测试记录红证据（断言失败而非编译/导入错误）。
2. 独立实现代理按 P1 Impl scope 实现，不修改任何测试文件；主线程集成后运行 P1 目标测试与全量门禁，记录绿证据并提交实现提交。
3. 独立测试作者按 P2 Test scope / Test contract 更新 `test/version-change-docs.test.ts` 并提交红证据；独立实现代理更新文档并提交，运行文档测试通过。
4. 主线程运行全量门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check`。
5. 独立 reviewer 按 `tdd-review` 审查并产出 `REVIEW.md`；如有问题执行单轮 FIX，不重新 review。

## 4. 风险与 TBD

- **异步模型应用与现有测试时序**：`/model`、`/provider`、`/effort` 从同步应用改为等待宿主结果，需确保模型选择器关闭/提示时序、运行中 `next request` 标记和失败回滚在应用层测试中稳定，不留下并发重复应用的窗口。
- **冷快照模型状态同步**：宿主切换冷子智能体模型走 maintenance restoration，不会产生 live Agent 事件；TUI 必须同时更新快照 facade 当前选择、适配器状态模型与模型选择器当前标记，避免「选了但下次打开不显示 current」或恢复后仍显示旧模型。初始解析需兼容历史缺少或畸形 `model/selection`。
- **宿主错误形状**：远程错误以结构化字段识别，不依赖 `instanceof`；映射需只处理 `subagent/attachment-invalid`，避免把模型不可用、未授权、暂时不可用等误报为图片问题。
- **全局默认隔离**：主会话必须继续保存全局默认；子智能体（含 `/provider` Choose model 与 `/effort`）绝不能误保存。若实现返回标记不清晰，容易把子智能体选择泄漏到用户默认设置。
- **测试先编译约束**：新端口方法与 hook 形态在测试提交时类型尚未实现，测试作者必须以当前存在类型 + 局部结构化断言编写，保证红证据来自行为断言；实现者不得为通过测试而修改测试。
- **无真实模型在线验收**：本任务以自动化适配器/应用测试与宿主源码对齐作为证据，版本表按 `✅` 记录但不声称真实模型请求抓包验收；若 reviewer 认为必须保留 `🟨`，应在 REVIEW 中说明，不改实现范围。
