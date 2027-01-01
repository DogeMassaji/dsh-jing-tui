# PLAN — 补齐 2.8 `web_fetch` 错误码与可读原因

> 日期：2027-01-01 | 依据：用户请求“优化和补齐2.8的错误码和可读原因”与 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md` §2.8；对照 DSH `0.2.3-alpha.2` 的 `dsh-web-fetch-http`、`dsh-client-ui-tool` 和 `dsh-client-ui-conversation`

## 1. 目标与范围

让 TUI 中失败的 `web_fetch` 工具卡在折叠行与展开行都显示对应 `WEB_FETCH_*` 错误码的本地化可读原因与处理建议，并让折叠状态的数据保留结构化错误码，不再只显示 `failed`。

范围包含：

- DSH 会话事件折叠（普通 `tool/result` 与 PTC 子调用 dispatch）保留工具失败错误码。
- `web_fetch` 工具卡对 7 种传输类失败错误码显示本地化“原因 + 处理建议”摘要。
- i18n 文案、相关行为测试与行为文档同步。

不在范围：修改 DSH 宿主包、解析错误消息文本、为其他工具错误码新增专用文案、新增 `WEB_FETCH_TIMEOUT` / `WEB_FETCH_TOO_LARGE` 等非传输类错误码摘要。

## 2. 技术方案与关键决策

- **结构化保留错误码，不解析消息文本**：遵循 DSH 升级指南“不要解析 message 文本”，会话折叠时把 `error.code` 作为独立字段保留到工具卡数据，供展示层按码映射；原有 `error` 展示文本保持兼容，展开卡片仍显示原始错误/结果。
- **映射范围与宿主 Web 端一致**：仅对 `web_fetch` 且状态为 `failed` 的 7 种传输类失败码显示摘要，与 `dsh-client-ui-tool` 的 `WebRow` 行为对齐；未知码、非 `web_fetch` 工具、非失败状态保持现有展示。
- **摘要复用宿主英语文案**：沿用 DSH `dsh-client-ui-conversation` 中 7 条英文可读原因与处理建议，保证 TUI 与 Web 端措辞一致；文案放入 TUI i18n 目录以保持可替换。
- **摘要放在状态词之后、错误色显示**：工具卡标题行元信息保持“耗时 · 状态词”，随后追加 ` · <本地化摘要>`；折叠行仍为单行并按宽度截断，展开行按宽度完整折行显示完整摘要。原始错误文本仍在展开结果区保留，形成“可读摘要 + 原始诊断/错误码”两层信息。
- **拒绝在测试中读取实现内部辅助**：测试通过会话事件折叠与 `renderToolCard` 公共渲染缝观察行为，不依赖内部映射函数名或错误码字段实现细节。

### 共享契约

1. **可读摘要映射（7 个码）**：
   - `WEB_FETCH_DNS_FAILED` → `Couldn't resolve the host name. Check your network, proxy, or DNS settings.`
   - `WEB_FETCH_CONNECTION_REFUSED` → `Connection refused. Check the address, port, or proxy.`
   - `WEB_FETCH_CONNECTION_TIMEOUT` → `Connection timed out. Check your network or proxy, then retry.`
   - `WEB_FETCH_CERTIFICATE_INVALID` → `Certificate verification failed. Check the system clock, proxy, or certificates.`
   - `WEB_FETCH_CONNECTION_INTERRUPTED` → `Connection interrupted. Try again later.`
   - `WEB_FETCH_NETWORK_UNREACHABLE` → `Network or host unreachable. Check your network connection or proxy.`
   - `WEB_FETCH_NETWORK_ERROR` → `Network request failed. See the output for details.`
2. **折叠/渲染行为**：由 `tool/result`（含 `error.code`）或 PTC dispatch（含 `error.code`）折叠出的失败 `web_fetch` 工具卡，其标题行在 `failed` 状态词后以错误色追加上述摘要；折叠态单行且不超宽，足够宽度下完整可读，展开态完整折行可读。原始错误文本（`error.reason` 或 `Name (CODE)`）在展开结果区继续显示。
3. **边界行为**：非 `web_fetch` 工具即使带相同错误码也不显示该摘要；未知错误码或非 `failed` 状态不显示该摘要；未带 `error.code` 的既有失败行为不变。
4. **PTC 一致性**：嵌套在 PTC 父卡中的失败 `web_fetch` 子调用与普通工具卡显示相同的可读摘要。

## 3. 阶段拆分

### P1 失败 `web_fetch` 错误码与可读摘要

- Outcome: TUI 中 `web_fetch` 的 7 种传输失败在折叠行与展开行显示本地化原因与建议；普通与 PTC 工具卡均从事件中保留并识别错误码。
- Depends on: none
- Parallel: serial
- Test scope: `test/web-fetch-failure.test.ts`
- Impl scope: `src/core/transcript/types.ts`、`src/adapters/dsh/transcript-fold.ts`、`src/ui/tool-card-view.ts`、`src/i18n/en.ts`
- Test contract: 共享契约 1–4；通过 `applySessionEvent`（`tool/result`、`tool/ptc-dispatch-start`、`tool/ptc-dispatch`）构造状态，再用 `renderToolCard` 在折叠/展开与不同终端宽度下观察标题行摘要、错误色、原始错误区、宽度边界与负向边界；不导入内部映射 helper，不直接断言内部字段名。
- Inputs: `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md` §2.8；`docs/feature-catalog/03-transcript.md` §3.4；`test/fixtures/events.ts`；`test/tool-presenters.test.ts`、`test/transcript-fold.test.ts` 现有测试风格；共享契约 1–4。
- Acceptance: 共享契约 1–4
- Notes: 测试为纯黑盒行为断言；新增 i18n 键值受 `test/i18n.test.ts` 的目录完整性与占位符检查约束。测试文件与生产文件写入范围不重叠。

## 4. 集成顺序与验证

1. 独立测试作者提交 P1 测试，记录红证据（断言失败而非编译/导入错误）。
2. 独立实现者按 PLAN 实现 P1，不修改测试文件；运行目标测试转绿并提交实现。
3. 主线程更新行为文档 `docs/feature-catalog/03-transcript.md`、`docs/feature-catalog/zh-CN/03-transcript.md` 与 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md` §2.8 状态并提交文档。
4. 运行全量门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check`。
5. 独立 reviewer 按 `tdd-review` 审查并产出 `REVIEW.md`；如有问题执行单轮 FIX。

## 5. 风险与 TBD

- **窄宽度截断**：80 列下“标题 + 耗时 + failed + 长摘要”必然截断摘要尾部；契约只要求在足够宽度下完整可读、窄宽度不超宽且摘要前缀可见，避免为塞入全文破坏标题/状态词展示。
- **错误色断言**：主题开启颜色时摘要以错误色显示；关闭颜色时不得引入 ANSI，沿用现有无色测试约束。
- **宿主文案变更**：7 条文案按 `0.2.3-alpha.2` 固定，后续 DSH 升级若调整文案需同步核对；不在本次运行时读取宿主 locale。
