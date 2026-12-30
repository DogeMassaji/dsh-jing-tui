# PLAN — 实现 SDK 时区处理（DSH 0.2.3-alpha.1 §4.1）

> 日期：2026-12-31 | 依据：用户请求“实现 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md` 中 4.1 的 SDK 时区处理”；DSH `0.2.3-alpha.2` 的 `dsh-time-context`、`dsh-subagent`、`dsh-api-session-controller` 源码与 `dsh-llm` 消息源契约

## 1. 目标与范围

TUI 提交用户消息时向 DSH 上报当前运行时的本地 IANA 时区，使标准 / PTC / Creator 预设中的 `dsh-time-context` 能按请求时区向模型输出时区说明，而不是 `Browser time zone for this request: unavailable.`。

范围包含 TUI 的全部用户提示提交路径：

- 普通会话的 `SessionAdapter.send`（空闲 followup、运行中 steer / queue，文本与图片消息）。
- 子代理续聊的 `SubagentHistoryAdapter` / `SessionAdapter` 子代理路径（经 `DshRuntime` 的 subagent continuation 服务）。

不在范围：修改内置预设的 `time-context` 配置、实现 DSH SDK JSON-RPC 协议本身的时区字段、改造 `dsh-time-context` 插件、为历史消息补写时区。

## 2. 技术方案与关键决策

- **上报请求时区，而不是仅配置回退时区**：`dsh-time-context` 只有看到带 `rpcId` 与 `clientTimeZone` 的 `user` 消息源才会输出确定的浏览器/运行时区；仅配置 `time-context.timeZone` 只改变回退时间戳格式，模型仍会收到 `unavailable` 并要求澄清，无法满足 §4.1 的“按运行时时区回退”目标。因此采用上报本地时区。
- **沿用 DSH 的 `user-rpc` 消息源形态**：普通会话直接构造带 `rpcId` 与 `clientTimeZone` 的用户消息源（与 `dsh-api-session-controller` 的 `BrowserPromptSource` 一致），使 `dsh-time-context` 的 `reportedBrowserTimeZone` 能识别；`rpcId` 每次提交唯一。
- **子代理续聊走宿主既有 `clientTimeZone` 入口**：`SubagentsLike.prompt` 请求增加可选 `clientTimeZone`，由宿主 `dsh-subagent` 校验并写入子消息源，不在 TUI 侧重复构造子消息源。
- **时区取值与规范化**：从运行时 `Intl` 解析本地时区，并按 DSH 的严格边界规范化为 `UTC` 或 `Area/Location` 形式；无法取得可用时区时省略 `clientTimeZone`，不阻塞消息提交（`dsh-time-context` 仍按进程时区格式化时间戳）。
- **共享单一解析入口**：普通会话与子代理续聊共用同一本地时区解析逻辑，避免两条提交路径行为漂移。
- **不改动内置预设数据**：预设继续与 DSH 上游保持一致；时区事实由每条用户提示携带。

### 共享契约

1. **普通用户消息源**：`SessionAdapter` 提交的每条用户消息（文本、图片、空闲 followup、运行中 steer / queue）的 `source` 为 `{ kind: 'user', rpcId, clientTimeZone? }`；`rpcId` 为非空字符串且每次提交不同；`clientTimeZone` 为当前本地时区的规范 IANA 名（`UTC` 或 `Area/Location`），本地时区不可用时省略该字段。
2. **子代理续聊请求**：`DshRuntime` 经 `SubagentsLike.prompt` 续聊时，请求除 `requestId`、`childSessionId`、`delivery`、`content` 外，携带与契约 1 相同的 `clientTimeZone`（不可用时省略）。
3. **时区规范化**：上报值必须能被 DSH 的 `canonicalizeTimeZone` 接受，即 `UTC` 或 `Intl` 可解析的规范 `Area/Location` 名；不接受别名、数字偏移或空字符串。
4. **失败降级**：本地时区解析异常或结果不可用时，消息仍正常提交，仅不携带 `clientTimeZone`。

## 3. 阶段拆分

### P1 TUI 提示提交上报本地时区

- **Outcome**：TUI 的普通会话与子代理续聊提交都携带规范化后的本地 IANA 时区，`dsh-time-context` 不再输出 `unavailable`；本地时区不可用时提交仍成功且省略时区。
- **Depends on**：none
- **Parallel**：serial（普通会话与子代理路径共享本地时区解析入口与端口契约）
- **Test scope**：`test/session-adapter.test.ts`、`test/runtime.test.ts`
- **Impl scope**：`src/adapters/dsh/session-adapter.ts`、`src/adapters/dsh/session-host.ts`、`src/adapters/dsh/time-zone.ts`（新增）、`src/core/ports/services.ts`
- **Test contract**：
  - 通过 `SessionAdapter.send` 提交的普通用户消息（空闲 followup、运行中 steer、运行中 queue，以及经附件准入的图片消息）的 `source.kind` 为 `'user'`，`source.rpcId` 为非空字符串且多次提交互不相同，`source.clientTimeZone` 等于运行时本地时区的规范 IANA 名（`UTC` 或 `Area/Location`）。
  - 通过 `DshRuntime` 创建的子代理适配器（冷/热 continuable 路径）提交续聊时，`SubagentsLike.prompt` 收到的请求包含非空 `clientTimeZone`，等于同一规范本地时区；既有 `requestId` / `childSessionId` / `delivery` / `content` 字段语义不变。
  - 上报的时区值能被 DSH 的时区边界接受（测试可用 `Intl.DateTimeFormat` 对照或直接导入宿主校验规则），不出现空串、数字偏移或非规范别名。
  - 既有提交顺序、pending 投影、子代理只读拒绝、附件错误行为保持不变。
- **Inputs**：`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md` §4.1；本机 DSH `0.2.3-alpha.2` 的 `dsh-time-context/src/request-zone.ts`、`dsh-util-time/src/instant.ts`、`dsh-subagent/src/control-types.ts`、`dsh-llm/src/message.ts`；当前 `src/adapters/dsh/session-adapter.ts`、`src/adapters/dsh/session-host.ts`、`src/core/ports/services.ts`、`test/fake-dsh.ts`、`test/fixtures/events.ts`、相关测试。
- **Acceptance**：§4.1 目标；共享契约 1–4
- **Notes**：测试不得依赖实现内部 helper 名称；普通会话断言通过 `FakeAgent.followups` / `steers` 的消息源观察，子代理断言通过 `SubagentsLike.prompt` 请求观察。`src/core/ports/services.ts` 的端口扩展保持可选字段，兼容现有 fake。

## 4. 集成顺序与验证

1. 测试作者独立提交 P1 测试（红证据：新断言失败，且编译/类型检查通过）。
2. 用户确认测试集后，实现者在独立上下文实现 P1（不修改测试文件），运行相关测试转绿并提交实现。
3. 默认门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check`。
4. 独立 reviewer 按 `tdd-review` 审查并产出 `REVIEW.md`；若需修复，单轮 FIX。
5. 行为验证通过后，按非行为变更直接编辑流程更新版本文档 §4.1 的实现状态（仅暂存该行改动，保留工作区中已有的无关文档修改），并提交文档 commit。

## 5. 风险与 TBD

- **运行时区差异**：测试环境时区可能变化，测试应以运行时 `Intl` 解析结果作为期望值，不硬编码 `Asia/Shanghai`。
- **Node ICU 对别名/UTC 的处理**：不同平台 `Intl` 对别名的规范化结果可能不同；实现需以 DSH 的 `canonicalizeTimeZone` 语义为准，测试断言“可被 DSH 边界接受”而非特定别名字符串。
- **本地时区不可用分支**：运行时通常总能取得时区，该分支主要靠实现降级保证；若测试需要覆盖，需避免依赖修改全局 `Intl` 或仅测试内部 helper。
- **子代理热/冷路径**：两条路径共用 `DshRuntime` 的 continuation 方法，测试至少覆盖一条端到端请求形状并保留既有两条路径测试不退化。
