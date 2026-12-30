# Review - SDK 时区处理（DSH 0.2.3-alpha.1 §4.1）

> 审查范围：`ecee169..3da1822`（`ecee169` 为 PLAN 提交，`04547d7` 为测试提交，`3da1822` 为实现提交）
> 审查角色：独立 reviewer（非测试作者、非实现者）。只读审查，未修改 `src/`、`test/`、`docs/`。
> 需求依据：`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md` §4.1（该文件工作区已有与本任务无关的未提交修改，未改动/未提交）

## Phase status

| Phase | Status | Notes |
|---|---|---|
| P1 TUI 提示提交上报本地时区 | completed | Impl scope 的 4 个文件均按 PLAN 落地；普通会话（空闲 followup、运行中 steer/queue、图片消息）与子代理续聊均上报规范化 `clientTimeZone`；本地不可用时省略且不阻塞提交；公开门禁全部通过。实现满足共享契约 1–4；缺口在测试侧（见 Important #2）与测试依赖声明（见 Important #1）。 |

### Outcome 与契约映射

| 契约 / Test contract 项 | 实现位置 | 测试位置 | 结论 |
|---|---|---|---|
| 共享契约 1：普通用户消息源 `{kind:'user', rpcId, clientTimeZone?}` | `src/adapters/dsh/session-adapter.ts:820-831`（所有文本/图片提交共用 `createUserMessage`，见 `:353`、`:367`） | `test/session-adapter.test.ts:238-259`（idle/steer/queue，rpcId 三次互异）；`:1067-1082`（图片） | 满足；与 DSH `dsh-time-context` `reportedBrowserTimeZone` 要求（`kind==='user'`、字符串 `rpcId`、字符串 `clientTimeZone`）完全一致 |
| 共享契约 2：子代理续聊请求携带 `clientTimeZone`，既有字段不变 | `src/adapters/dsh/session-host.ts:1014-1032`（冷/热路径共用 `continueSubagent`，冷路径 `:1060`、热路径 `:1093`）；端口 `src/core/ports/services.ts:327-334` 增加可选字段 | `test/runtime.test.ts:1849-1899`（热路径请求形状）；既有冷/热测试 `test/runtime.test.ts:1755-1847` 未退化 | 满足（冷路径经共享方法与既有测试间接覆盖，直接断言可补，见 Suggestion #2） |
| 共享契约 3：时区规范化等价于 DSH `canonicalizeTimeZone` | `src/adapters/dsh/time-zone.ts:1-26`：trim/空串检查、`UTC` 或 `Area/Location` 正则、`en-US` Intl 询问、规范化后再校验，与上游 `dsh-util-time/src/instant.ts` 的 `canonicalizeTimeZone` 逐步一致 | `test/session-adapter.test.ts:82-107`、`test/runtime.test.ts:1890-1897` 通过 `Intl.DateTimeFormat` 对照并调用上游 `canonicalizeTimeZone` 校验 | 满足；不出现空串、数字偏移、非规范别名 |
| 共享契约 4：解析异常/不可用时省略 `clientTimeZone`，消息仍提交 | `src/adapters/dsh/time-zone.ts:17-25`（`try/catch` + `isAcceptedZone`，不可用返回 `undefined`）；`session-adapter.ts:829`、`session-host.ts:1029` 以条件展开省略字段 | 无直接测试；且 See Important #2：现有测试在本地时区不可用时反而失败 | 实现满足；测试未覆盖且环境假设与契约 4 冲突 |
| Test contract：既有提交顺序、pending 投影、子代理只读拒绝、附件错误行为不变 | 实现仅新增 `source` 字段与可选端口字段，未改路由/顺序逻辑 | 全量 `npm test` 1762 项通过；目标测试 114 项通过 | 满足 |

## 五轴审查

| 轴 | 结论 |
|---|---|
| Correctness | none。普通消息 source 与 `reportedBrowserTimeZone` 精确匹配；时区规范化与 `canonicalizeTimeZone` 语义一致；字段省略遵循契约 4；现有提交路径与字段语义未破坏。 |
| Readability | Suggestion #1（`as unknown as UserMessage['source']` 双重断言）。其余命名与控制流清晰。 |
| Architecture | none。新增 `time-zone.ts` 位于 dsh adapter 层，普通会话与子代理共用单一解析入口；端口字段可选、向后兼容现有 fake；未引入不必要的抽象层。重复实现上游边界规则是有意避免新增运行时依赖，注释已说明。 |
| Security | none。安全预检逐行检查新增内容：无硬编码 secret；无 SQL/shell 字符串拼接；`rpcId` 为 `randomUUID()`；`clientTimeZone` 来自内部 `Intl` 并经理性校验，非未验证请求输入；子代理请求的 `clientTimeZone` 由宿主 `canonicalClientTimeZone` 再次校验。 |
| Performance | none。每次提交仅执行两次 `Intl.DateTimeFormat` 解析，提交频率低，无循环 I/O 或无界增长。 |

## TDD checks

- History and ownership: pass - `git rev-list --parents` 显示线性顺序 `3da1822 -> 04547d7 -> ecee169`；`04547d7` 仅新增 `test/runtime.test.ts`、`test/session-adapter.test.ts`（+130 行，均为新增测试，无 `.skip`/`.only`/删除/弱化）；`3da1822` 仅改 4 个 `src/` 文件（+38/-1），不含任何测试文件改动。
- Evidence: pass（附复跑说明）- 测试提交记录：`npm run typecheck` 退出码 0；目标测试 114 项中 111 通过、3 项新增断言失败（`source.rpcId` / `clientTimeZone` 为 `undefined`），属于行为断言红灯而非编译/导入/harness 错误，且与 `04547d7` 的 diff 一致（实现提交才加入对应字段）。为保持工作区只读，未在 `04547d7` 检出复跑红证据。绿证据已在 `3da1822` 独立复跑：目标测试 114/114 通过；全量 1762/1762 通过；typecheck/lint/format/arch/pack 全部退出码 0（命令与输出见下表）。
- Test quality: fail - 断言通过公共接缝（`FakeAgent.followups` / `steers` 与 `SubagentsLike.prompt` 请求）观察行为，未 mock 被测单元、无实现内部 helper 断言、无 test-only 生产分支；Test contract 的普通消息、图片、子代理请求与 DSH 边界校验均映射到测试。但共享契约 4 的降级分支没有测试，且测试无条件要求运行时时区为 DSH 可接受的规范名，在合法的非规范运行时区环境（如 `TZ=EST5EDT`、`TZ=GMT`）会失败，而实现此时按契约正确省略字段（见 Important #2）。
- Overfitting: pass - 实现通用地解析运行时 `Intl` 时区并规范化，无硬编码时区、无针对测试输入的特判；测试期望由运行时 `Intl` 与 DSH `canonicalizeTimeZone` 推导，未硬编码 `Asia/Shanghai`。
- Test changes: 需要 test-author 处理（不得由 fixer 直接改测试）：`test/session-adapter.test.ts` 与 `test/runtime.test.ts` 需按 Important #2 兼容运行时区被拒绝的场景并覆盖契约 4；`test/runtime.test.ts:1755-1800` 冷路径可在同一测试作者动作中补 `clientTimeZone` 断言（Suggestion #2）。`package.json` 的依赖声明修复不属于测试文件编辑（见 Important #1）。

- Process note: DESIGN/TEST 后的用户确认门在会话中两次 `ask_user_question` 返回 `ASK_ABORTED`，未取得用户对测试集的显式确认；用户原始请求明确要求按 `/tdd` 实现 §4.1。此处如实记录为流程偏差，不据此修改代码或测试。

## 门禁与独立复跑证据

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 通过 |
| `npm test` | 0 | `tests 1762` / `pass 1762` / `fail 0` / `skipped 0` |
| `npm run lint` | 0 | `Checked 331 files in 116ms. No fixes applied.` |
| `npm run format:check` | 0 | `Checked 331 files in 71ms. No fixes applied.` |
| `npm run arch:check` | 0 | `arch check passed (156 source files, 330 total files, zero baseline)` |
| `npm run pack:check` | 0 | `pack check passed: dist imports resolved in minimal profile, tarball clean` |
| `npx tsx --test test/session-adapter.test.ts test/runtime.test.ts` | 0 | `tests 114` / `pass 114` / `fail 0` |
| `TZ=EST5EDT npx tsx --test test/session-adapter.test.ts test/runtime.test.ts` | 1 | `tests 114` / `pass 111` / `fail 3`：3 项新增时区测试均断言 `source/prompt clientTimeZone is a string` 失败 |
| `TZ=GMT npx tsx -e "import { localTimeZone } from './src/adapters/dsh/time-zone.ts'; console.log(localTimeZone())"` | 0 | `undefined`（`TZ=EST5EDT` 同为 `undefined`；`TZ=Asia/Shanghai` 为 `Asia/Shanghai`） |
| `npm ls @deepseek-ai/dsh-util-time` | 0 | 仅作为传递依赖出现：`dsh-session-query -> dsh-session-format-catalog -> dsh-session-format-v0-to-v1 -> dsh-util-time` |

## Findings

### Critical
无。

### Important
- [ ] `test/session-adapter.test.ts:6`、`test/runtime.test.ts:8`（对照 `package.json:74-89`）- 测试直接 `import { canonicalizeTimeZone } from '@deepseek-ai/dsh-util-time'`，但该包未声明在 `package.json` 的 `dependencies`/`devDependencies` 中，当前仅靠 npm 依赖提升从传递依赖链（`dsh-session-query -> dsh-session-format-catalog -> dsh-session-format-v0-to-v1 -> dsh-util-time`）解析到；一旦依赖树变化、改用隔离布局（pnpm 等）或升级 DSH 调整传递链，测试会在导入阶段失败，属于未声明直接依赖与维护风险。建议：在 `devDependencies` 显式声明 `"@deepseek-ai/dsh-util-time": "0.2.3-alpha.2"` 并同步 `package-lock.json`（按 tdd 规则新增依赖需先取得用户同意）；若不同意新增依赖，则测试改用本地 `Intl.DateTimeFormat` 对照与与 DSH 同形的边界校验，不直接导入该包。
- [ ] `test/session-adapter.test.ts:82-87`、`test/session-adapter.test.ts:99-106`、`test/runtime.test.ts:1888-1897` - 测试无条件断言运行时时区是 DSH 接受的规范名并要求 `clientTimeZone` 为字符串，与共享契约 4（本地时区不可用时省略且提交成功）冲突。在 `TZ=EST5EDT` / `TZ=GMT` 下 Node 的 `Intl.DateTimeFormat().resolvedOptions().timeZone` 分别为 `"EST5EDT"` / `"+00:00"`，实现按契约返回 `undefined` 并正常提交（已验证：`localTimeZone()` 返回 `undefined`，消息提交不受阻），但 3 项新增测试均断言失败（`TZ=EST5EDT` 下 114 项中 111 通过、3 失败，退出码 1）。建议由 test-author 修改两处测试：先用 `canonicalizeTimeZone(new Intl.DateTimeFormat().resolvedOptions().timeZone)` 得到 `resolved`；当 `resolved.kind === 'accepted'` 时断言上报值等于 `resolved.timeZone` 且规范化后不变；当 `resolved.kind !== 'accepted'` 时断言消息提交成功且 `source.clientTimeZone` / 请求 `clientTimeZone` 键省略（`=== undefined`），从而同时覆盖共享契约 4。

### Suggestion
- [ ] `src/adapters/dsh/session-adapter.ts:826-830` - `source` 使用 `as unknown as UserMessage['source']` 双重断言，绕过了类型检查（本地依赖的 `@deepseek-ai/dsh-llm` 未加载 `dsh-api-session-controller` 的 `user-rpc` 模块扩展）。建议把 `source` 提升为带本地类型（如 `{ kind: 'user'; rpcId: string; clientTimeZone?: string }`）的局部常量后再以属性简写赋给返回对象，或将 `user-rpc` 形状做局部类型声明，避免未来字段拼写/契约变化被双重断言掩盖。
- [ ] `test/runtime.test.ts:1755-1800` - 现有冷路径续聊测试只断言 `promptCalls.length`，未断言请求中的 `clientTimeZone`；虽然冷/热共用 `continueSubagent` 且 PLAN §5 允许至少覆盖一条路径，建议在 test-author 处理 Important #2 时顺带在冷路径测试中补同样的 `clientTimeZone` 断言，防止未来路径分叉未被发现。

## Verdict
- [ ] Approve (no items to fix)
- [x] Request changes (Critical or Important items exist)

说明：实现侧未发现 Critical/Correctness 缺陷，P1 共享契约 1–4 的实现满足要求；两项 Important 分别在测试直接依赖声明与测试环境假设/降级分支覆盖，其中测试文件改动须走独立 test-author 动作，fixer 不得就地修改测试。

## FIX 记录（单轮 FIX，无二次 REVIEW）

- Important #1（未声明直接依赖）：由独立 test-author 在 `6c5ab32` 移除两个测试文件对 `@deepseek-ai/dsh-util-time` 的直接 import，改用测试内本地 `Intl.DateTimeFormat` 期望 oracle（与 DSH `canonicalizeTimeZone` 同形），未新增依赖，`package.json`/`package-lock.json` 未改动。
- Important #2（契约 4 环境假设与省略分支）：同一测试提交中，普通消息与子代理续聊测试按运行时本地时区是否被接受分支断言；新增确定性测试临时设置 `TZ=EST5EDT` 并在 `finally` 恢复，分别覆盖普通提交与子代理续聊在时区不可用时仍成功提交且省略 `clientTimeZone`。
- Suggestion #1（双重类型断言）：`4d7d32c` 在 `src/adapters/dsh/session-adapter.ts` 用本地 `UserPromptSource` 类型构造 source，去掉 `as unknown as`，仅保留带注释的单次 `UserMessage['source']` 断言。
- Suggestion #2（冷路径断言）：`6c5ab32` 在 `test/runtime.test.ts` 冷子代理续聊测试补充 `childSessionId`、`content` 与 `clientTimeZone` 期望/省略断言。
- FIX 后验证（主线程复跑）：`npm run typecheck`、`npm test`（1764 tests / 1764 pass / 0 fail）、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check` 均退出码 0；`npx tsx --test test/session-adapter.test.ts test/runtime.test.ts` 在默认环境、`TZ=EST5EDT`、`TZ=GMT` 下均 116/116 通过、退出码 0。
- 提交：测试修订 `6c5ab32`（仅两个测试文件，先于实现清理提交）、实现清理 `4d7d32c`（仅 `src/adapters/dsh/session-adapter.ts`，不含测试文件，提交信息带 `#review`）。
