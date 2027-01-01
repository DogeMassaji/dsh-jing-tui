# Review - 系统指令更新

> 审查范围：`d451279..HEAD`（分支 `feat/system-prompt-updates`）；基准 `d451279`；提交 `564c6de`、`195daa8`、`66367ad`、`b2b0f40`、`3b19a0f`、`63841c1`、`aef2dbb`。审查者独立于测试作者与实现者，未修改任何生产代码、测试、SPEC 或 PLAN。

## Phase status

| Phase | Status | Notes |
|---|---|---|
| P1 系统提示词更新折叠、渲染与交互 | completed | 有效事件范围内 A1–A7 全部实现：`transcript-fold.ts` 按宿主 `inspectSystemPrompt` 语义维护保留节点/replace/uncertain/来源分类；`system-prompt-update-view.ts` 完成折叠头部、来源摘要、展开顺序、清洗与宽度限制；`transcript-view.ts` 完成头部命中、临时折叠状态、`reset()`/`dispose()` 清空、步骤/复制隔离；`test/system-prompt-update.test.ts` 14 项测试全绿。与宿主 `inspectSystemPrompt` 独立做了 1200 组、11352 个事件步的随机对齐比对，节点/records/生效来源/update 文本/message 内容均 0 差异。**缺口**：SPEC §5「畸形事件不得使折叠崩溃或产生空更新块」仍有两处边界未覆盖（见 Important #1/#2），故记为 partial。**FIX 后**：两项 Important 已由 `486b30d`（测试）与 `75aa4f3`（实现）修复，主线程复跑全部门禁通过（`npm test` 1883/1883），P1 已完成。 |
| P2 功能文档与版本状态同步 | completed | `docs/feature-catalog/03-transcript.md` 与 `zh-CN/03-transcript.md` 新增 3.12 节（显示范围、折叠/展开、摘要规则、交互、步骤/复制隔离、i18n、宽度与清洗）；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 将 2.1.1 行标为 ✅ 并从结论及整体状态表的 TUI 缺口清单移除，未声称运行态验收；`test/version-change-docs.test.ts` 12/12 通过（含新增的 2.1.1 状态/描述、结论缺口、功能目录 3 项断言），其它未完成项仍保持 🟥/⏸️/🟨。 |

### 验收标准与 Test contract 映射

| SPEC / 契约 | 测试映射（`test/system-prompt-update.test.ts` 除注明外） | 结论 |
|---|---|---|
| A1 初始/替换/追加更新判定 | `:302` 初始隐藏与空首条、`:340` replace 不显示及替换清空后再次追加 | 通过 |
| A2 来源折叠、动作分类、顺序、notice/reset/text、仅来源更新、原始位置、幂等与重放 | `:419` 六种动作/reset/顶层 notice/来源 notice/文本顺序，`:509` 仅来源变化，`:571` 畸形/空事件，`:714` 跨 turn 位置，`:749` seq 幂等与逐条/批量/分段重放一致 | 通过（畸形边界见 Findings） |
| A3 折叠态标题与来源摘要 | `:419`、`:466`（1 个、2 个、>2 个、无元数据不显示分隔符） | 通过 |
| A4 展开态顺序与多行/旧式文本 | `:419` 展开顺序，`:509` 仅来源展开，`:545` 旧式多行，`:571` 畸形不生成空条目（常规畸形） | 通过 |
| A5 鼠标整行点击与临时折叠状态 | `:789` 左键头部切换、右键/修饰/拖拽/按下/滚轮/正文不触发、`setState` 保持、`reset()`/`dispose()` 清空 | 通过 |
| A6 步骤视图与复制隔离 | `:1020` 三种 `steps view` 可见、`Show steps` 计数不含更新、更新不出现在复制候选且无 `[copy]` | 通过 |
| A7 宽度/清洗/无 ANSI/i18n | `:890` 120/80/40/12 列可见宽度与点击；`:919` ESC/控制字符清洗与无色输出无 ANSI；`:971` 切换目录文案跟随；`test/i18n.test.ts` 全绿 | 通过 |
| A8 文档与门禁 | `test/version-change-docs.test.ts:355/390/414`；下述 5 条门禁与目标测试全部退出码 0 | 通过 |

## TDD checks

- History and ownership: pass - 提交顺序为 SPEC/PLAN（`564c6de`、`195daa8`）→ P1 测试（`66367ad`）→ P2 测试（`b2b0f40`）→ 测试修正（`3b19a0f`）→ P1 实现（`63841c1`）→ P2 文档（`aef2dbb`）。测试提交全部早于其使能的实现提交；`63841c1` 仅改 `src/`（6 个文件），不含任何测试文件；`aef2dbb` 仅改 3 个文档。git 作者名相同，无法仅从 git 证明不同 agent 身份，但提交范围与顺序符合 TDD 所有权分离。
- Evidence: pass - 在仓库外临时导出基准 `d451279` 源码并覆盖测试阶段文件（`3b19a0f` 的 `test/system-prompt-update.test.ts` 与 `test/transcript-fold.test.ts`）后重放：`node --import tsx --test test/system-prompt-update.test.ts` 退出码 1，tests 14 / pass 0 / fail 14，全部为 AssertionError；同树 `npm run typecheck` 退出码 0，证明红来自行为缺失而非编译/导入失败。P2 用 `d451279` 源码 + `b2b0f40` 的 `test/version-change-docs.test.ts` 重放：退出码 1，tests 12 / pass 9 / fail 3（2.1.1 状态/描述、结论缺口、功能目录断言）；文档补齐后 12/12 绿。当前实现下全量 `npm test` 1882/1882 通过。补充：基准 `d451279` 原有 `test/version-change-docs.test.ts` 因精确匹配序号与子序号行（1.1/4.8/4.12）已有 3 项失败；`b2b0f40` 的 `matchesNumber` 修复把序号匹配扩展为 `number` 或 `number.` 前缀，并用标题/谓词保持行定位，未削弱状态断言，修复后基准文档上仅剩 3 项新断言失败，红证据成立。
- Test quality: pass - 测试通过 `applySessionEvent(s)`、`TranscriptView`（`setState`/`render`/`handleMouse`/`reset`/`dispose`）、`buildStepPlan`、`collectLabelCopyCandidates`、`I18n` 等公共缝断言可见行为；未 mock 被测单元，未导入实现内部 helper，未断言内部字段（仅使用 `TranscriptState` 既有公共结构做幂等/条目数校验）。14 项测试覆盖 A1–A7 与共享契约 1–5 的主要行为及交互边界。仅见未覆盖的畸形/窗口边界（见 Findings 与 Test changes）。
- Overfitting: pass - `63841c1` 实现无测试字符串、无测试分支：事件解析按宿主结构通用校验，动作文案全部走 `src/i18n/en.ts` 的 `transcript.systemPrompt.*` key，来源摘要与排序规则由数据决定；`src/ui/system-prompt-update-view.ts` 中无 `alpha`/`beta`/`solo` 等测试专用值。
- Test changes: 需要测试作者在单独 test 提交中补充（不得由修复者直接改测试）：
  1. 在 `test/system-prompt-update.test.ts:571` 的畸形事件列表加入空字符串/纯空白 section `name`（含空 contentIndex 文本且无 reset/notice），断言不抛异常且不新增条目/更新块。
  2. 在 `test/system-prompt-update.test.ts:571` 加入超大 `noticeIndex`（如 150000 个索引）畸形事件，断言不抛异常且不新增条目。
  3. （对应 Suggestion）在 `test/system-prompt-update.test.ts:340` 增加“折叠窗口起始即包含引用窗口外 seq 的 replace（未知端点）”用例，断言进入 uncertain 状态、不产生更新条目且后续追加不会被误判为更新。
  - `3b19a0f` 的两处测试修正合理：`view.setToolsExpanded(true)` 修正测试前置状态（工具正文在默认折叠时本就不渲染，原断言会因错误原因失败，且未删除任何断言）；`test/transcript-fold.test.ts` 给 `label()` 加 `default: return 'other'` 解决新增 `TranscriptEntry` 成员后的穷尽返回编译问题，不跳过/弱化该测试比较。
  - `486b30d`（仅 `test/system-prompt-update.test.ts`）已在独立 test 提交中补齐上述 3 项：空/空白 section name、150000 项 `noticeIndex` 畸形事件、窗口起点未知端点 replace 的 uncertain 分支；目标测试 15/15。
- 测试质量/边界另记：`customEnglishCatalog` 用替换英文目录构造新目录验证文案跟随，属于公共 I18n 行为；鼠标测试覆盖了 x=0 与 x=99 整行及全部非触发事件；宽度测试同时覆盖彩色主题与无色主题。

## 五轴审查

| Axis | 结果 |
|---|---|
| Correctness | 发现 2 项（Important #1/#2，均属畸形 section 元数据边界）；有效事件语义与宿主 `inspectSystemPrompt` 随机对拍 11352 步 0 差异；replace/uncertain/幂等/状态克隆/顺序/动作分类正确。 |
| Readability | none - 命名清晰，解析/折叠/渲染分层明确，无调试残留或硬编码文案；`foldSystemMessage` 与宿主同构但注释与类型足够。 |
| Architecture | none - 折叠在 `src/adapters/dsh/`、类型在 `src/core/transcript/`、渲染在 `src/ui/`、文案在 `src/i18n/`，无 `@deepseek-ai/dsh-client-*` 或新依赖，`arch:check` 通过（158 source files，zero baseline）。 |
| Security | 存在 1 项与畸形输入相关的边界缺陷（Important #2，超长 `noticeIndex` 触发 `RangeError`，本地恶意/损坏会话日志可致折叠抛错）。其余通过：新增生产代码无硬编码密钥/token、无拼接 SQL/shell、无 `eval`/子进程；外部文本先 `stripTerminalSequences` 再 `sanitizeLine`，标题/来源名同样清洗；目标文本折行由 `wrapTextWithAnsi`+`truncateToWidth` 限制宽度；颜色关闭输出无 ANSI（A7 测试断言无 ESC/C0/C1）；未引入外部网络/文件访问。 |
| Performance | none - 折叠为 O(节点数×事件) 且与宿主语义一致，渲染结果进入既有块缓存（`basePlanKey` 含折叠态，`invalidateFromEntry` 精确失效），无 I/O 循环或 N+1 请求。 |

## Verification

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `ln -s /home/gnimux/workspace/dsh-jing-tui/node_modules node_modules`（临时，提交前已删除） | 0 | 链接建立 |
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 无错误 |
| `npm test` | 0 | 构建后 `tests 1882 / pass 1882 / fail 0`（`duration_ms 11224`） |
| `npm run lint` | 0 | `Checked 340 files in 411ms. No fixes applied.` |
| `npm run format:check` | 0 | `Checked 340 files in 275ms. No fixes applied.` |
| `npm run arch:check` | 0 | `arch check passed (158 source files, 339 total files, zero baseline)` |
| `node --import tsx --test test/system-prompt-update.test.ts` | 0 | `tests 14 / pass 14 / fail 0` |
| `node --import tsx --test test/version-change-docs.test.ts` | 0 | `tests 12 / pass 12 / fail 0` |
| 红证据重放（临时目录）：`d451279` + `3b19a0f` 测试文件，`node --import tsx --test test/system-prompt-update.test.ts` | 1 | `tests 14 / pass 0 / fail 14`，全为 AssertionError |
| 红证据重放（临时目录）：`d451279` + `3b19a0f` 源码/测试，`npm run typecheck` | 0 | 无编译错误（证明红为行为失败） |
| 红证据重放（临时目录）：`d451279` + `b2b0f40` 文档测试，`node --import tsx --test test/version-change-docs.test.ts` | 1 | `tests 12 / pass 9 / fail 3`（3 项新文档断言） |
| 独立宿主对拍（临时脚本 `/tmp/parity2.ts`，引用宿主 `inspectSystemPrompt` 与 `applySessionEvents`） | 0 | `checked 11352 mismatches 0`（节点/records/sections/update 文本/message） |

`npm test` 会重建 `dist`；运行结束后除临时 `node_modules` 符号链接外工作区干净，符号链接已在提交前删除。

## Findings

### Critical

none

### Important

- [x] `src/adapters/dsh/transcript-fold.ts:557` - `parseSystemSections` 只校验 `name` 为 string，未拒绝空字符串/纯空白；宿主会话校验明确要求 `section.name.length > 0`。当畸形事件只有 `{ name: '', state: 'active', order: 0, contentIndex: 0 }` 且 `content[0].text === ''`、无 reset/notice 时，折叠会生成一个 `systemPrompt` 条目：折叠头部为 ` ▸ System prompt update`（无摘要、正文无任何来源名/文本），展开后仅有 `  Added `，违反 SPEC §5「畸形事件不得…产生空更新块」与 PLAN 共享契约 1「存在可展示内容才生成条目」。复现已确认（`entries.length === 1`）。建议：在 `parseSystemSections` 中拒绝 `item.name.trim() === ''` 的 section（整条事件按畸形跳过），或至少在过滤不可展示变化后无可展示内容时不建条目，并同步补输入校验；测试由测试作者在 `test/system-prompt-update.test.ts:571` 的畸形列表加入空/空白 name 用例（期望不新增条目与渲染块）。**FIX（`486b30d` 测试、`75aa4f3` 实现）**：`parseSystemSections` 现拒绝 `name.trim() === ''`，畸形事件整条跳过；测试加入空/空白/retired 空 name 用例，修复前断言红（`malformed seq 16 adds no entry` / `3 !== 2`），修复后 15/15 绿。
- [x] `src/adapters/dsh/transcript-fold.ts:650`、`src/adapters/dsh/transcript-fold.ts:665` - `Math.min(...noticeIndex, Infinity)` 与 `Math.min(section.contentIndex, ...noticeIndex)` 把未经长度约束的 `noticeIndex` 展开为函数参数；`parseNoticeIndex` 接受任意长度的数组。构造 150000 个索引的畸形 `system/message`（`sections: [{ name: 'B', state: 'retired', noticeIndex: big }]`）实测抛出 `RangeError: Maximum call stack size exceeded`，违反 SPEC §5「畸形事件不得使折叠崩溃」及 PLAN 共享契约 1「不抛异常」。宿主 `inspectSystemPrompt` 为同构代码，但 TUI 已独立承担畸形持久化事件的解析校验，应避免在 `foldOne` 中向外抛异常。建议：改为循环/reduce 求最小值（如 `noticeIndex.reduce((min, i) => Math.min(min, i), Infinity)`，active 分支同样对 `contentIndex` 与 `noticeIndex` 做循环取最小），或在 `parseNoticeIndex` 限制异常长度；测试由测试作者在 `test/system-prompt-update.test.ts:571` 加入超大 `noticeIndex` 用例，断言不抛异常且不新增条目。**FIX（`486b30d` 测试、`75aa4f3` 实现）**：`readSystemSections` 改用 `minimumBlockIndex()` 循环求最小值；`parseNoticeIndex` 同时拒绝重复块索引（对齐宿主 disjoint-attribution 校验）；150000 项畸形 `noticeIndex` 不再抛出且不新增条目。

### Suggestion

- [x] `test/system-prompt-update.test.ts:340` - replace 语义测试只覆盖端点都存在于当前折叠窗口内的 replace，未覆盖窗口起点即遇到引用更早未见 seq 的 replace 的 `uncertain` 分支（`src/adapters/dsh/transcript-fold.ts:713-724`）；该分支目前在仓库测试中零覆盖。建议测试作者补充一个仅折叠窗口后半段（首事件为 `surfaceOp: { op: 'replace', startSeq: 2, endSeq: 5 }` 且事件 seq 更大）的用例，断言不抛异常、不生成更新条目，且 uncertain 状态下后续 append 不会被误判为更新（可在窗口补齐前保持无更新块）。**FIX（`486b30d`）**：新增 `a replace with endpoints outside the folding window stays uncertain and hides later appends` 特征测试，修复前即通过（现有实现正确），补齐零覆盖分支。

## FIX 记录

| 项 | 状态 | 证据 |
|---|---|---|
| 单轮 FIX：Important #1 空/空白 section name；Important #2 超大 `noticeIndex` 展开栈溢出；Suggestion uncertain replace 测试覆盖 | fixed | `486b30d` test（仅 `test/system-prompt-update.test.ts`，红：15 tests / 14 pass / 1 fail，空 name 断言失败；150000 noticeIndex 直接探测为 RangeError）；`75aa4f3` fix（仅 `src/adapters/dsh/transcript-fold.ts`）后目标测试 15/15 退出码 0；主线程复跑 `test/version-change-docs.test.ts` 12/12、`npm run typecheck`、`npm test`（1883 tests / 1883 pass / 0 fail）、`npm run lint`、`npm run format:check`、`npm run arch:check` 全部退出码 0 |

## Verdict

- [ ] Approve (no items to fix)
- [x] Request changes (Critical or Important items exist)

结论：Request changes。存在 2 项 Important（畸形 section 元数据边界）与 1 项 Suggestion（uncertain replace 覆盖）。已按流程执行单轮 FIX 并由独立测试作者先补测试、独立实现者修复：`486b30d`（仅 `test/system-prompt-update.test.ts`）提前加入 3 项用例，`75aa4f3`（仅 `src/adapters/dsh/transcript-fold.ts`）修复解析与栈溢出并扩展重复索引校验；主线程复跑全部 5 条门禁与两个目标测试均退出码 0。按 TDD 约定单轮 FIX 后不再复审，所有 Findings 已关闭。
