# Review - 补齐 2.8 `web_fetch` 错误码与可读原因

> 审查范围：`a06f2f9..HEAD`（61c22b8 plan、300865f test、dcd18bc implementation、551c018 docs）
> 依据：`.artifacts/20270101/网页抓取失败提示/PLAN.md`、`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md` §2.8（第 8 条）
> 独立审查者：review-webfetch（非测试作者、非实现者）

## 阶段状态

| 阶段 | 状态 | 说明 |
|---|---|---|
| P1 失败 `web_fetch` 错误码与可读摘要 | completed | 共享契约 1–4 在代码与测试中均有对应实现：7 条宿主英文摘要进入 i18n（契约 1）；普通工具卡折叠/展开标题行在 `failed` 后追加错误色摘要，原始 `error.reason` / `Name (CODE)` 保留在展开结果区，宽度不超限（契约 2）；非 `web_fetch`、未知码、无错误码、成功状态不显示摘要（契约 3，原型键边界见 Suggestion）；PTC 子调用同样显示摘要（契约 4）。展开态窄宽度的标题分隔符存在 Important 修复项，见下文。 |

## 验证记录

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `node --import tsx --test test/web-fetch-failure.test.ts` | 0 | tests 7 / pass 7 / fail 0 |
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 无报错 |
| `npm test` | 0 | tests 1838 / pass 1838 / fail 0 |
| `npm run lint` | 0 | Checked 336 files in 144ms. No fixes applied. |
| `npm run format:check` | 0 | Checked 336 files in 86ms. No fixes applied. |
| `npm run arch:check` | 0 | `arch check passed (157 source files, 335 total files, zero baseline)` |

红证据复核：将 `300865f` 导出到临时目录（不修改仓库工作区）后运行 `node --import tsx --test test/web-fetch-failure.test.ts`，退出码 1，tests 7、pass 5、fail 2，失败均为断言而非编译/导入错误：

- `WEB_FETCH_DNS_FAILED: collapsed header must show the summary after failed with the separator`（`test/web-fetch-failure.test.ts:110`）
- `PTC child must show the localized summary at 80`（`test/web-fetch-failure.test.ts:217`）

同一测试提交上 `npm run typecheck` 退出码 0，与记录一致。

## TDD 检查

- **历史与归属：pass** - `git log --name-only a06f2f9..HEAD` 显示 `300865f`（test，仅 `test/web-fetch-failure.test.ts`）先于 `dcd18bc`（feat，仅 `src/core/transcript/types.ts`、`src/adapters/dsh/transcript-fold.ts`、`src/ui/tool-card-view.ts`、`src/i18n/en.ts`）；实现提交无测试文件改动，测试文件自 `300865f` 后未被再编辑。
- **证据：pass** - 新行为测试在实现前按预期红（2 个断言失败，5 个负向/边界用例因既有行为通过），实现后目标测试 7/7 绿、全量 1838/1838 绿，所有静态门禁通过；红证据已独立复现。
- **测试质量：pass** - 测试仅通过 `applySessionEvent`（`tool/result`、`tool/ptc-dispatch-start`、`tool/ptc-dispatch`）与 `renderToolCard` 公共渲染缝观察行为，未导入内部映射 helper、未 mock 被测单元、未直接断言 `errorCode` 字段名；覆盖 7 个错误码 × 有/无 `reason`、错误色、折叠行分隔符、展开完整摘要、原始错误/错误码保留、宽度边界、无色无 ANSI、非 `web_fetch`、未知码、无码、成功状态、PTC 子调用。缺口见 Suggestion（展开态标题格式与原型键未知码未被断言）。
- **过度拟合：pass** - 实现为通用的错误码→i18n 键查表和通用标题行拼接，无测试专用分支、无硬编码测试字符串；7 条文案来自 PLAN 共享契约 1，与测试中独立列出的期望值一致。
- **测试变更：none** - 仅新增 `test/web-fetch-failure.test.ts`；无既有测试被修改、跳过、删除或弱化。

## 五轴审查

### 正确性

发现 1 项 Important（展开态窄宽度标题分隔符）与 1 项 Suggestion（未知错误码原型键查表），见 Findings。其余检查通过：7 个错误码映射完整且与 PLAN 共享契约 1 逐字一致；`errorCode` 在普通 `tool/result` 与 PTC `settledPatch` 两条折叠路径均保留，`failureStatus` 仍决定状态；无码/非失败/非 `web_fetch` 路径保持既有展示；原始错误文本仍在展开结果区；无色模式与宽度边界由测试覆盖；`fit` 的 ANSI 剥除仅在 `theme.color === false` 时生效，且发生在 `truncateToWidth` 之后（SGR 为零宽序列，不改变可见宽度），未发现行为回归。

### 可读性

none。命名清晰（`webFetchFailureSummary`、`WEB_FETCH_ERROR_KEYS`、`summaryRows`、`continuationIndent`），注释说明了折叠错误码与展开独立摘要块的原因；无调试残留。展开分支重复调用 `headerText` 组装基础标题属于轻微重复，但配合下方 Important 修复一并整理即可，不单列。

### 架构

none。`ToolCardData.errorCode` 放在核心转录类型，折叠层只保留结构化码、不解析 message 文本，错误码到 i18n 键的映射留在 UI 展示层，文案进入 i18n 目录，符合现有 presenter/渲染/i18n 分层与 PLAN 决策；无新增依赖、无反向依赖。

### 安全

none。摘要全部是静态本地化文案，不解析、不执行、不渲染错误消息中的控制内容；错误码仅作为查表键；无密钥、注入、越权、SSRF 或文件访问路径。错误码查表的原型键边界问题归入正确性 Suggestion，不构成安全漏洞。

### 性能

none。渲染期仅一次常量查表与一次 `i18n.t`，摘要折行与既有标题折行同阶；`fit` 在关闭颜色时多一次小字符串正则替换，开销可忽略；无循环内 I/O、无状态增长。

## Findings

### Critical

（无）

### Important

- [x] `src/ui/tool-card-view.ts:490` - 展开卡片在摘要无法与状态同行时，该行拼接为 `${baseHeader}${theme.error(' ·')}${toggleHint}`；根工具卡的 `toggleHint` 本身以 ` · ` 开头（`tool-card-view.ts:460`），两者叠加导致常见的 80 列展开输出出现双重分隔符并把 `ctrl+o` 提示夹在空分隔符后：实际渲染为 `" ✗ web_fetch · 0.0s · failed · · ctrl+o"`，下一行才是缩进摘要（PTC 子卡因无 `toggleHint` 表现为行尾单独 `failed ·`）。这不符合 PLAN §2“标题行保持耗时 · 状态词，随后追加 ` · <摘要>`”的格式，也影响该任务核心的展开态失败卡片观感。建议：在摘要独立成块的窄宽度分支中，`toggleHint` 非空时直接折行 `${baseHeader}${toggleHint}`（得到 `failed · ctrl+o`），仅在无 `toggleHint` 时保留单个续行分隔符（或把分隔符移到摘要块行首），确保不出现 `· ·`；修复后确认 80 列展开根卡与 PTC 子卡的标题/摘要对齐与宽度边界仍通过现有测试。

**FIX（`796209b`）**：摘要独立成块分支仅在 `toggleHint === ''` 时追加单个 ` ·`，根卡保留 `failed · ctrl+o`；独立测试作者在 `3a19008` 补充 80 列展开根卡/PTC 子卡不出现 `· ·` 的回归断言（修复前根卡断言红，退出码 1）。

### Suggestion

- [x] `src/ui/tool-card-view.ts:49` - `WEB_FETCH_ERROR_KEYS` 是普通对象字面量，`WEB_FETCH_ERROR_KEYS[tool.errorCode]` 会命中 `Object.prototype` 上的继承属性。实测 `errorCode: 'constructor'`（未知码）时渲染出 `failed · function Object() { [native code] } · ctrl+o`，违反共享契约 3“未知错误码不显示该摘要”。建议改用 `Object.hasOwn(WEB_FETCH_ERROR_KEYS, tool.errorCode)` 守卫、`Object.create(null)` 字典或 `ReadonlyMap`；未知码边界用例可在修复轮后由独立测试作者补充 `constructor` / `toString` / `__proto__` 之类键名（见下条）。

**FIX（`796209b`）**：查表前使用 `Object.hasOwn(WEB_FETCH_ERROR_KEYS, tool.errorCode)` 守卫；独立测试作者在 `3a19008` 补充 `constructor` / `toString` / `__proto__` 原型键未知码负向用例（修复前泄漏断言红，退出码 1）。
- [x] `test/web-fetch-failure.test.ts:116` - 展开态断言先把所有行 `normalize` 并拼接，只断言 `expandedText.includes(summary)` 与行宽上限，未断言标题行分隔符和 `ctrl+o` 提示位置，因此没有捕获上述 Important 的 `failed · · ctrl+o` 输出；未知码测试也只覆盖大写业务码（`test/web-fetch-failure.test.ts:150` 附近），未覆盖原型键。建议按 TDD 约定由独立测试作者在修复轮后补充展开态标题行格式断言（如不出现 `· ·`、提示位于标题行尾）以及原型键未知码负向用例。

**FIX（`3a19008`）**：独立测试作者补充 3 条回归用例（80 列展开根卡与 PTC 子卡无 `· ·`、原型键未知码不泄漏 `[native code]` / `[object Object]`），修复前 `node --import tsx --test test/web-fetch-failure.test.ts` 退出码 1（10 tests / 8 pass / 2 fail 断言），修复后 10/10 通过。

## FIX 记录

| 项 | 状态 | 证据 |
|----|------|------|
| 单轮 FIX：Important 展开态分隔符/`ctrl+o` 位置；Suggestion 原型键查表与测试覆盖缺口 | fixed | `3a19008` test（仅 `test/web-fetch-failure.test.ts`，红：10 tests / 8 pass / 2 fail）；`796209b` fix（仅 `src/ui/tool-card-view.ts`）后目标测试 10/10 退出码 0；主线程复跑 `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm test`（1841 tests / 1841 pass / 0 fail）全部退出码 0 |

- 修复后 80 列展开根卡标题行为 `failed · ctrl+o`，摘要以缩进块完整显示；PTC 子卡保持单个续行分隔符。
- 未知原型键 `constructor` / `toString` / `__proto__` 不再命中摘要，负向测试覆盖所有宽度与折叠/展开状态。

## Verdict

- [ ] Approve (no items to fix)
- [x] Request changes (Critical or Important items exist)

结论：Request changes。存在 1 项 Important（展开态窄宽度标题分隔符/`ctrl+o` 位置错误）与 2 项 Suggestion；按约定执行单轮 FIX 后不再复审。FIX 后 1 项 Important 与 2 项 Suggestion 均已修复/补齐测试并由主线程复跑全部门禁通过，无剩余待办项。
