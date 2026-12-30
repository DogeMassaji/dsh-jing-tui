# PLAN - Ctrl+Q 退出当前空闲会话

## 1. Approach

在根会话主界面把 `Ctrl+Q` 接入一个受保护的“退出当前会话”流程，并保留子代理内原有的返回父 agent 分支：

1. 触发前检查主界面、无弹层、无进行中的切换/退出流程；子代理链非空时继续走既有返回父 agent 路径。
2. 在改动任何历史或会话状态之前先做两个只读预检：当前会话是否仍有未完成工作；当前会话是否还是新会话。任一成立就只显示对应警告 notice，不切换、不释放、不改访问历史。
3. 通过预检后，从持久化访问历史中按最近访问顺序选择当前会话之后、仍可见于 `/resume` 的下一个会话（跳过当前、归档和已不存在的会话）；没有可用目标时在当前工作区新建会话。
4. 复用现有会话切换事务完成准备、提交、释放与失败回滚。只有切换成功后才从访问历史与状态存储中移除旧会话；切换失败时保持当前会话和原历史不变，并沿用现有错误提示。
5. 更新 `/help` 文案、i18n 文案以及中英文特性文档，说明根会话退出行为与子代理返回父 agent 的例外。

## 2. Key decisions

- **保留子代理分支**：已进入子代理时 `Ctrl+Q` 仍返回直接父 agent；仅根会话执行退出当前会话。拒绝“全局替换子代理返回键”和“子代理内提示不可退出”方案。
- **只移除 `/resume` 历史**：不删除会话日志、目录或工作区数据，与 `/resume` 内 `d` 删除历史条目的边界一致。
- **目标来自 `/resume` 可见集合**：以持久化访问历史顺序（当前在首位）为准，取紧邻当前的下一个可见会话；归档记录和已不存在的记录被跳过；没有剩余可见会话时在当前工作区新建会话。不采用“按活动时间重排”或“按 `/resume` 固定展示顺序相邻”方案。
- **进行中按现有驻留判定**：当前会话存在任何未完成工作（运行/取消/压缩中、未闭合 turn、排队消息、运行中的后台 job 或子代理）都拒绝退出，而不是只看 agent 是否正在生成。这样退出后不会把仍有工作的会话留在不可见驻留状态。
- **新会话按空白会话判定**：尚无用户/助手内容且未越过初始空白状态的会话视为新会话；启动后尚未使用的会话和 `/new` 后尚未发消息的会话都属于此类。
- **复用现有切换事务**：不直接操作 host 释放会话，确保释放、空会话回收、失败回滚、状态订阅和终端焦点行为一致；成功切换并记录新目标后再移除旧会话历史。
- **提示采用现有 notice 机制**：不能退出时在主界面显示警告 notice，文案走 i18n；不引入新的弹层或确认流程。

## 3. Shared contracts

- **触发入口**：主界面无弹层、无进行中的会话切换/退出流程时按 `Ctrl+Q`（终端输入 `\u0011`）。
- **根会话成功退出**：
  - 旧当前会话 id 不再存在于持久化的 `/resume` 历史中；
  - 界面当前会话变为访问历史中紧邻旧会话的下一个可见会话；没有时变为一个新会话；
  - 旧空闲会话按现有切走规则释放；
  - 新目标是会话切换事务成功后记录为当前访问记录，旧记录随后移除。
- **根会话拒绝退出**：
  - 当前会话仍在进行：显示英文文案 `Cannot exit the current session while it is still working.`；
  - 当前会话是新会话：显示英文文案 `Cannot exit a new session.`；
  - 两种情况都不切换会话、不创建/释放会话、不修改持久化历史与状态。
- **子代理内**：`Ctrl+Q` 仍返回直接父 agent，不触发上述退出逻辑，不改写 `/resume` 历史。
- **失败与并发**：有弹层或切换/退出进行中时 `Ctrl+Q` 保持不触发/不抢占；目标切换失败时保留当前会话及原历史，并沿用现有切换失败错误提示。
- **帮助与文档文案**：`/help` 的 `ctrl+q` 行说明根会话退出空闲会话、子代理中返回父 agent；中英文特性文档同步更新。
- **测试观测面**：通过真实 App + DshRuntime 测试夹具、终端按键输入、屏幕输出、`DefaultsStore` 持久化历史、registry 的创建/恢复/释放记录和 `/resume` 弹层列表断言行为；不依赖内部 helper 名称。

## 4. Phases

### P1 根会话 Ctrl+Q 退出空闲会话

- **Outcome**：根会话空闲且非新会话时 `Ctrl+Q` 从 `/resume` 历史移除当前会话并切到最近的可见旧会话（没有则新建）；运行中或新会话时拒绝并显示对应提示；子代理内保持返回父 agent；帮助、i18n 与文档同步更新。
- **Depends on**: none
- **Parallel**: serial（唯一阶段）
- **Test scope**: `test/app-exit-session.test.ts`、`test/help-modal.test.ts`
- **Impl scope**: `src/app/tui-app.ts`、`src/app/session-coordinator.ts`、`src/i18n/en.ts`、`src/core/transcript/types.ts`、`src/ui/help-modal.ts`、`docs/feature-catalog/`
- **Test contract**:
  - 使用 App 级测试夹具与 `\u0011` 按键驱动，不直接调用实现内部方法。
  - 会话内容夹具：空白、无任何内容事件的会话按新会话处理；要构造非新会话，测试必须记录用户/助手内容或 turn 事件（例如发出用户消息事件）。
  - **A1 正常退出**：访问历史含当前会话与更早的可见目标会话时，`Ctrl+Q` 后旧会话从持久化历史移除，当前会话切到紧邻旧会话的下一个可见历史项；旧会话被释放；再次打开 `/resume` 时旧标题/条目消失、目标显示为当前会话。
  - **A2 无可用目标**：访问历史只有当前会话（或其余都不可见）时，`Ctrl+Q` 后旧会话从持久化历史移除并被释放，registry 记录创建一个新会话，新会话成为当前会话。
  - **A3 进行中拒绝**：至少覆盖“agent 正在运行/有未闭合 turn”以及“另一类未完成工作（例如排队消息、运行中后台 job 或运行中子代理）”两种场景；按 `Ctrl+Q` 后当前会话、历史、registry 记录均不变，屏幕显示 `Cannot exit the current session while it is still working.`；工作结束后再次按 `Ctrl+Q` 正常退出。
  - **A4 新会话拒绝**：启动或 `/new` 后尚无内容事件的空白会话按 `Ctrl+Q` 后当前会话、历史、registry 记录均不变，屏幕显示 `Cannot exit a new session.`；记录内容后再次按 `Ctrl+Q` 正常退出。
  - **A5 子代理例外**：进入子代理后按 `Ctrl+Q` 仍回到直接父 agent，且不修改 `/resume` 历史。
  - **A6 边界**：有弹层打开时（如 `/help` 或 `/resume`）按 `Ctrl+Q` 不触发会话退出；会话切换进行中不抢占。
  - **A7 目标可见性**：访问历史中当前之后存在归档或已不存在记录时跳过它们，选择下一个可见会话；没有可见目标则新建。
  - **帮助文案**：`/help` 中 `ctrl+q` 行显示 `Exit idle session (subagent: back to parent)`，原有快捷键集合不丢失。
  - **文档**：中英文会话管理、快捷键与子代理文档同步描述根会话新行为及子代理例外。
- **Inputs**: `SPEC.md` A1-A7；`docs/feature-catalog/zh-CN/06-session-management.md` §6.2/§6.3、`docs/feature-catalog/zh-CN/13-keyboard-and-mouse.md` §13.1、`docs/feature-catalog/zh-CN/08-background-view.md` 子代理导航；对应英文文档；`src/app/tui-app.ts`、`src/app/session-coordinator.ts`、`src/core/ports/session.ts`、`src/ui/help-modal.ts`、`src/i18n/en.ts`、`test/harness/app-harness.ts`、`test/app-resume.test.ts`、`test/app-subagent-navigation.test.ts`、`test/help-modal.test.ts`。
- **Acceptance**: SPEC A1, A2, A3, A4, A5, A6, A7
- **Notes**: `src/app/tui-app.ts`、`src/i18n/en.ts`、`src/core/transcript/types.ts`、`src/ui/help-modal.ts` 与文档为共享文件，集中在唯一阶段修改；实现不得修改 Test scope 中任何测试文件。

## 5. Risks

- **预检与切换之间的竞态**：`Ctrl+Q` 的 busy/new 检查含异步步骤，期间可能再次按键或用户继续输入；退出流程需要自己的进行中守卫，并在真正提交前与现有 coordinator busy 状态保持互斥。
- **“新会话”与“空闲会话”的测试夹具差异**：测试用的 fake agent 默认不会因输入文本产生会话事件；测试必须按契约显式记录内容，实现也要在运行时空白判定缺失时退回到可观测的内容判断。
- **目标会话可见性读取失败**：`/resume` 语料读取失败或没有 session query 时不能误删当前历史；目标选择应有保守回退，且切换失败时保持原会话/原历史。
- **子代理快捷冲突回归**：修改 `Ctrl+Q` 分发时容易破坏子代理返回链；A5 与现有 `app-subagent-navigation` 测试必须同时保持通过。
- **帮助/文档遗漏**：快捷键帮助的全局集合断言要求键不重复遗漏；文档需同时更新中英文与子代理说明。
