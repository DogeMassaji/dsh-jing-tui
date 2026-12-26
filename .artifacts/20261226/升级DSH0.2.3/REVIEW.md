# Review - 升级 DSH 0.2.3-alpha.2

> 日期：2026-12-26 | 范围：`7f98b97..HEAD`（6 个提交，含测试与实现） | 审查者：独立 reviewer（非测试作者、非实现者）

## 审查范围与输入

- PLAN：`.artifacts/20261226/升级DSH0.2.3/PLAN.md`
- 需求：`docs/version-changes/v0.1.1/README.md`、`v0.2.3-alpha.1.md`、`v0.2.3-alpha.2.md`
- 提交：
  - `cb1b798` docs(artifacts): add DSH 0.2.3 upgrade plan
  - `4bf1461` test(dsh): cover DSH 0.2.3-alpha.2 upgrade contracts
  - `a79ba5b` feat(deps): upgrade DSH baseline to 0.2.3-alpha.2（P1）
  - `2bde3ba` test(ci): expect DSH 0.2.3-alpha.2 in smoke workflow（补充测试修订）
  - `6c0653b` feat(session): adapt fork source, cwd events and attachment errors（P3）
  - `58c1d81` feat(presets): sync DSH 0.2.3-alpha.2 presets and include parser（P2）
- 上游对照：本机 `$HOME/.local/dsh/0.2.3-alpha.2/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai`（`dsh-web-app/presets/*.patch.yml`、`dsh-web-app/cordis.patch.yml`、`cordis-plugin-include`、`dsh-attachment`、`dsh-tool-cordis`、`dsh-cordis-host-runner`）

## Phase status

| Phase | Status | Notes |
|---|---|---|
| P1 运行时基线、Bundle 宿主行与文档/CI 同步 | completed（R2 宿主能力不完整） | `package.json` / `package-lock.json` 的 DSH 依赖与 `@deepseek-ai/cordis` 已精确对齐 `0.2.3-alpha.2` / `4.2.1`；`engines.node = ^24.22.3 \|\| >=26.13.1`；`cordis.patch.yml` 已插入条件 `dsh-cordis-host-runner` 行；`pack-check` allowlist 与 `preset-host` 动态宿主表已收窄；README、feature catalog 14/15 与 smoke workflow 已同步。测试合同缺失/迟交见 Findings（I2、T1）。R2 的 `cordisInspect` 提供商未接（C1）。 |
| P2 内置预设数据与 preset-host YAML 解析适配 | completed | 四个预设 `agent.cordis.yml` 经 `parseEntryYaml` 与上游 `config.plugins` 逐项 JSON 对比完全 MATCH（standard 24 / ptc 24 / minimal 4 / cordis 23 行）；来源注释与元数据版本均为 `0.2.3-alpha.2`；`resolveHostModules` 已改为只解析 `@deepseek-ai/dsh-agent-preset-registry` 与 `@deepseek-ai/cordis-plugin-include.parseEntryYaml`，不再解析 `js-yaml`；相关测试绿。提交顺序在 P3 之后，偏离 PLAN §4 的 P1→P2→P3（S1）。 |
| P3 会话宿主兼容 | completed | `prepareFork` 非空分支传 `seed`/`inheritedEventCount=boundary+1`/`parentSource={sessionId,endSeq:boundary+1}`，空分支与 `null` 不传；`workspace-root/change` 更新 `SessionAdapter.workspaceRoot` 并回调，水合后打开优先于 header cwd，实时变更更新协调器 `currentCwd` 并重绑位置；`working-directory/change` 被忽略；`src` 无 `working_directory` 残留；本地 `isAttachmentError` 与宿主 18 个错误码逐项一致（实测 18/18，0 不匹配）。 |

### 验收要求与测试映射

| 验收 | 状态 | 映射测试 / 证据 |
|---|---|---|
| R1 依赖/Node/Cordis/lockfile/CI/文档基线 | completed | `test/bundle.test.ts:33-83`（manifest、lockfile、全部 `@deepseek-ai/dsh-*` 与 cordis 精确版本、engines）、`test/bundle.test.ts:17-32`、`test/platform-workflows.test.ts:30`；实测离线 gate 全绿。 |
| R2 预设数据同步 + include 解析适配 + `cordisInspect` 宿主行 | **partial** | `test/preset-data.test.ts`（预设数据/版本注释/excludedSkills/customSkillDirs）、`test/preset-host.test.ts:430-511`（parseEntryYaml 适配与缺依赖报错）、`test/bundle.test.ts:121-188`（host runner 行条件与顺序）、`test/pack-check.test.ts`（allowlist/动态宿主表）。上游 4 个预设实测逐项一致。**缺口**：仅插入 `cordis-host-runner`，未插入上游同处的 `cordis-inspect-providers`（`@deepseek-ai/dsh-tool-cordis/host`），标准/Creator 预设启用的 `tool-cordis` 没有任何 inspect provider（C1）。 |
| R3 分支 `parentSource` + `workspace-root/change` 当前目录 | completed | `test/runtime.test.ts:1137-1166,1241-1246`（`parentSource`/空分支/边界 0）；`test/session-adapter.test.ts:1315-1373`（水合与实时目录事件、legacy/空 cwd 忽略、折叠不退化）；`test/session-coordinator.test.ts:657-705`（水合打开绑定/实时更新 `currentCwd` 与 re-bind）；源码无 `working_directory` 引用。 |
| R4 附件错误码与宿主一致 | completed | `test/runtime-helpers.test.ts:12-59`；独立核验本地集合与 `@deepseek-ai/dsh-attachment@0.2.3-alpha.2` 的 18 个错误码逐项一致，含 `IMAGE_REQUEST_TOO_LARGE`。 |
| R5 文档/门禁/真实宿主验证 | completed（验证测试有缺口） | README、README.zh-CN、feature catalog 14/15 中英文已同步；`test/platform-workflows.test.ts:30` 校验 workflow 版本；本次以临时 PATH `dsh -> dsh-0.2.3-alpha.2` 独立复跑 contract、smoke 均通过。真实 contract 测试的版本/新行断言缺口见 I1。 |

## 实际运行命令与结果（offline gate + 独立复核）

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` 通过 |
| `npm test` | 0 | `tests 1759 / pass 1759 / fail 0 / skipped 0 / todo 0` |
| `npm run lint` | 0 | `Checked 330 files ... No fixes applied` |
| `npm run format:check` | 0 | `Checked 330 files ... No fixes applied` |
| `npm run arch:check` | 0 | `arch check passed (155 source files, 329 total files, zero baseline)` |
| `npm run pack:check` | 0 | `pack check passed: dist imports resolved in minimal profile, tarball clean` |
| 临时 PATH 指向 `dsh-0.2.3-alpha.2` + `DSH_TUI_DSH_ROOT=$HOME/.local/dsh/0.2.3-alpha.2/lib/node_modules/@deepseek-ai/dsh`：`DSH_TUI_REAL_DSH=1 npm run test:contract` | 0 | `installed dsh: 0.2.3-alpha.2`；1/1 pass，`host presetForSession is available` |
| 同上环境：`DSH_TUI_PTY_SMOKE=1 npm run test:smoke` | 0 | `dsh 0.2.3-alpha.2; tmux 3.8`；1/1 pass，PTY 启动并 Ctrl-C 干净退出 |
| 对照：不切换 PATH（默认 `dsh` 为 `0.2.2-rc.5`）但 `DSH_TUI_DSH_ROOT` 指向 alpha.2：`DSH_TUI_REAL_DSH=1 npm run test:contract` | 0 | `installed dsh: 0.2.2-rc.5` 仍通过 —— 证明 contract 测试未校验版本匹配（I1） |
| 红证据独立复核：`git archive 4bf1461` 到临时目录并链接 `node_modules`，分别运行 bundle+pack-check、preset-host+preset-data、runtime+session 四个测试组 | 均为 1 | 与记录一致（记录为 8/6/7 fail）；实测分别为 `0.2.3-alpha.2` 版本断言、`cordis-host-runner` allowlist、`parseEntryYaml`/`js-yaml`、`parentSource`/`workspaceRoot` 等断言失败 |
| 提交可绿性复核：`git archive a79ba5b`，`npx tsx --test test/platform-workflows.test.ts` | 1 | 仍期待 `@deepseek-ai/dsh@0.2.2-rc.5`，与已改的 `smoke.yml` 冲突；`2bde3ba` 才修复（见 I2） |
| 预设对照脚本：用上游 `cordis-plugin-include.parseEntryYaml` 解析上游 patch 与仓库 preset，JSON 对比 | 0 | standard/ptc/minimal/cordis 全部 `MATCH` |
| 附件错误码对照脚本（18 codes 对本地与宿主） | 0 | `checked 18 bad 0` |
| Lockfile 结构审计（旧 `7f98b97:package-lock.json` vs 当前） | — | 新增 `dsh-cordis-host-runner`；移除 `js-yaml`、`argparse`；59 个版本变更（绝大多数 `@deepseek-ai/*`）；4 个非 DSH 传递依赖顺带升级（S4） |

## 安全预检

- 新增行扫描（排除 lockfile/PLAN）未发现硬编码 secret、凭据、私钥、token 赋值、SQL/命令拼接、`eval`/`new Function`、外部 URL 请求或未验证输入直用；唯一命中 `token` 为依赖名 `@deepseek-ai/dsh-token-meter`。
- 本次无登录、权限模型、上传、数据库 Schema 或网络接口变更；不改动 `.gitignore`（已覆盖 `.env`、`.env.local`、`*.pem`、`*.key`）。
- 新增运行时依赖为官方 `@deepseek-ai/dsh-cordis-host-runner@0.2.3-alpha.2`（精确版本，lockfile 含 resolved/integrity）；无新增 postinstall 脚本或第三方来源。
- 测试中 `runInNewContext` 只对仓库内静态 `cordis.patch.yml` 表达式求值，不接收外部输入；生产代码无新增动态求值路径。
- 结论：Security 轴 **none**。

## 五轴审查摘要

- Correctness：C1（缺失 inspect providers，标准预设工具不可用）、I1（真实 contract 测试版本/新行断言缺口）、I2（P1 提交时测试为红，测试修订迟到）。
- Readability：S2（`preset-host`/session 相关代码可读性整体良好；`workspace-root/change` 位于 presentation-only try/catch 内，注释与副作用范围不符）、S3（`jobs.ts` 版本注释过期）。
- Architecture：C1（TUI-only profile 与上游 web-app host 组合不对齐，缺 `cordis-inspect-providers` 行及对应依赖/allowlist）。其余端口扩展（`SessionFeed.workspaceRoot`、`onWorkspaceRootChange`）方向与现有模式一致，无反向依赖。
- Security：**none**（见安全预检）。
- Performance：**none**（无新增循环内 I/O、N+1、无界增长或重复计算；新增逻辑均为事件时 O(1) 状态更新与集合查询）。

## TDD checks

- History and ownership: **fail** — 主体顺序正确：`4bf1461` 测试提交先于 `a79ba5b`（P1）、`6c0653b`（P3）、`58c1d81`（P2）；三个实现提交均未修改任何 `test/` 文件（`git show --name-only` 核对）。但补充测试提交 `2bde3ba`（`test/platform-workflows.test.ts`）落在 P1 实现提交 `a79ba5b` **之后**，且 `a79ba5b` 已把 `smoke.yml` 改为 `0.2.3-alpha.2`，导致 `a79ba5b` 自身测试套件为红（独立复现退出码 1）；P1 的 Test scope 未包含 `test/platform-workflows.test.ts`。此外实际实现顺序为 P1→P3→P2，与 PLAN §4 的 P1→P2→P3 不一致（作用域互不重叠，无功能影响）。详见 I2、S1。
- Evidence: **pass** — 基线记录 1751 tests 绿；当前全量 `npm test` 1759 pass/0 fail（新增 8 个测试与 diff 对应）；`4bf1461` 红证据三组均独立复现退出码 1，且失败为断言/契约失败而非编译失败；`npm run typecheck` 在测试提交后记录退出码 0（当前亦 0）；补充修订测试当前绿。需注明 I2 所述 `a79ba5b` 曾短暂为红。
- Test quality: **fail** — 已有新增测试质量总体良好：覆盖公共行为/公共端口与真实宿主契约（`runtime-helpers` 直接对宿主 guard 对照、`preset-host` 使用真实文件布局、`session-adapter`/`session-coordinator` 通过公开事件与公开端口断言、无 mock 被测对象、无重言/实现细节断言）。缺口：没有测试覆盖 `cordis-inspect-providers`（`@deepseek-ai/dsh-tool-cordis/host`）插入行与真实 `tool-cordis` 可用性；真实 contract 测试仅断言 `dsh --version` 非空、未校验版本与 anchor/目标版本一致，也未断言新增 host 行，导致错误版本 `dsh 0.2.2-rc.5` 仍通过（I1）。
- Overfitting: **pass** — 未发现测试特判、硬编码输入分支或 test-only 生产分支；预设数据经独立上游对照逐项一致；实现为通用事件/端口逻辑。
- Test changes: **存在需要 test-author 处理的事项** — `2bde3ba` 对 `test/platform-workflows.test.ts` 的修订是测试作者独立提交且方向正确，但发生在实现提交之后（I2）；另需 test-author 先补充 inspect providers/真实版本契约测试（C1、I1）。未发现 BUILD 后测试被弱化、跳过或删除（无 `skip`/`todo`/`only` 新增，测试数 1751→1759）。

## Findings

### Critical

- [ ] `cordis.patch.yml:25`（另见 `presets/standard/agent.cordis.yml:121`、`presets/cordis/agent.cordis.yml:114`）— **TUI-only profile 只挂载 `dsh-cordis-host-runner`，缺少 `cordis-inspect-providers` 宿主行，导致标准/Creator 预设新启用的 `tool-cordis` 实际不可用**。`@deepseek-ai/dsh-tool-cordis` 的 `inject: ['tools', 'cordisInspect']` 只保证工具挂载；上下游 `dsh-web-app/cordis.patch.yml:172-179` 在 runner 旁还插入 `id: cordis-inspect-providers` / `name: '@deepseek-ai/dsh-tool-cordis/host'`，由 `dsh-tool-cordis/src/host.ts` 注册 Service/Event/Config/Runtime/Tool 五类 provider。缺少该行时 `ctx.cordisInspect.list()` 恒为 `[]`，任何带 `query` 的 `cordis_inspect` 调用都抛 `INSPECT_PROVIDER_NOT_FOUND`，违背 `v0.2.3-alpha.1.md` §五.2（标准模式默认启用 `cordis_inspect` 并支持查询运行中的 DSH 版本）及 R2「可用的 `cordisInspect` 宿主行」的端到端语义。**建议**：在 `cordis.patch.yml` 增补带同样去重 `disabled` 条件的 `cordis-inspect-providers` 行（`name: '@deepseek-ai/dsh-tool-cordis/host'`），在 `package.json` 增加精确 `@deepseek-ai/dsh-tool-cordis: 0.2.3-alpha.2` 运行时依赖，并同步 `scripts/pack-check.ts` 的 `ALLOWED_DSH_DEPENDENCIES` 与相关契约测试（先由 test-author 补测试）。若团队决定不引入该依赖，则必须收窄 R2/文档并处理预设中的 `tool-cordis`，不能默认暴露一个必定失败的模型工具。

### Important

- [ ] `test/live/dsh-contract-live.test.ts:31-32`、`test/live/dsh-contract-live.test.ts:72-75`（并对照 `test/bundle.test.ts:121-188`）— **真实 contract 测试不校验 DSH 版本与新增 host 行，测试契约存在缺口**。该测试只断言 `dsh --version` 非空，不校验其等于目标 `0.2.3-alpha.2` 或 `DSH_TUI_DSH_ROOT` 指向包的版本；实测默认 `dsh` 为 `0.2.2-rc.5`、anchor 为 alpha.2 时仍以退出码 0 通过。dump-config 断言只覆盖 `preset-host`、`dsh-jing-tui`、`dsh-jing-tui-workspace`、`preset-host/host.js`，不覆盖 `cordis-host-runner` 与缺失的 `cordis-inspect-providers`，因此 R2/R5 的真实宿主证据可能来自错误或混合版本且漏掉 C1。**建议**（独立 test-author 提交）：断言 `dsh --version` 等于 anchor 包版本（或显式目标版本），dump-config 断言 `id: dsh-jing-tui-cordis-host-runner`、`id: cordis-inspect-providers`（或对应官方行）存在，并补充对 `tool-cordis`/provider 注册的可用性验证。
- [ ] `.artifacts/20261226/升级DSH0.2.3/PLAN.md:49-50`（对应提交 `2bde3ba` 修改 `test/platform-workflows.test.ts:30`）— **P1 测试范围遗漏 smoke workflow 测试，测试修订晚于实现提交，a79ba5b 自身为红**。`a79ba5b` 已把 `.github/workflows/smoke.yml` 的安装版本改为 `0.2.3-alpha.2`，但既有 `test/platform-workflows.test.ts` 仍断言 `0.2.2-rc.5`；独立复现 `git archive a79ba5b` 后 `npx tsx --test test/platform-workflows.test.ts` 退出码 1。`2bde3ba` 直到实现之后才修复，违反「测试先于实现 / 实现期间测试冻结」不变量，且 PLAN P1 Test scope 未列出该文件。**建议**：将 `test/platform-workflows.test.ts` 纳入 P1 Test scope（测试作者提交先于实现）；记录本次历史顺序偏差（不重写已推送历史），后续升级按该门禁执行。

### Suggestion

- [ ] `.artifacts/20261226/升级DSH0.2.3/PLAN.md:92` — PLAN §4 要求按 P1→P2→P3 实现提交，实际顺序为 P1（`a79ba5b`）→ P3（`6c0653b`）→ P2（`58c1d81`）；两阶段写作用域不重叠且均只依赖 P1，无功能影响。**建议**：更新 PLAN 顺序或后续严格按计划顺序提交。
- [ ] `src/adapters/dsh/session-adapter.ts:723-752` — `workspace-root/change` 的目录更新与 `onWorkspaceRootChange` 回调被放进标注为 presentation-only 的 `try/catch`：若前置 `applyStatusEvent`/draft/context 投影抛错会静默跳过目录更新；回调抛错也会被当作展示错误吞掉，但该回调会修改协调器 `currentCwd` 并重绑会话位置。**建议**：将 `workspace-root/change` 处理移到展示投影 try/catch 之外（可单独捕获并明确失败策略），避免目录状态更新被展示路径的异常掩盖。
- [ ] `src/adapters/dsh/jobs.ts:94` — 注释仍写 `dsh-tool-bash` 契约版本 `0.2.2-rc.5`，基线已升级到 `0.2.3-alpha.2`；需核对 alpha.2 的 `started background job`/`moved to background job` 措辞（已抽查上游仍存在对应词句）后把目标版本注释更新为 `0.2.3-alpha.2`，避免残留过期基线。 
- [ ] `package-lock.json:1582`、`package-lock.json:1618`、`package-lock.json:1864`、`package-lock.json:2237` — `npm install` 顺带把非 DSH/Cordis 的传递/开发依赖 `@eslint-community/regexpp`（4.12.3→4.12.4）、`@types/node`（24.19.4→24.19.5）、`fast-deep-equal`（3.1.3→3.1.5）、`tsx`（4.23.15→4.23.16）也升级了，扩大升级差异面。**建议**：确认这些无关升级可接受，或在可行时还原以保持本次升级 lockfile 变更仅限 DSH/Cordis 基线。

## Verdict

- [ ] Approve (no items to fix)
- [x] Request changes (Critical or Important items exist)

## FIX 记录（单轮 FIX，无二次 REVIEW）

- Critical：已修复。`cordis.patch.yml` 条件插入 `dsh-jing-tui-cordis-inspect-providers`（`@deepseek-ai/dsh-tool-cordis/host`），`package.json`/lockfile 增加 `@deepseek-ai/dsh-tool-cordis@0.2.3-alpha.2`，`scripts/pack-check.ts` 允许该运行时依赖及 `/host` 子路径；测试补充提交 `d798c78`，修复提交 `d4cc449`。
- Important：真实 contract 测试已校验目标 DSH 版本与 anchor 版本，并断言 `cordis-host-runner` 与 inspect providers 行（`d798c78`）。默认 `dsh 0.2.2-rc.5` + alpha.2 anchor 红证据：退出码 1，`dsh --version must match the repository target DSH version`；alpha.2 下绿：退出码 0，`installed dsh: 0.2.3-alpha.2; target: 0.2.3-alpha.2`。
- Important（历史顺序）：测试修订 `2bde3ba` 晚于 P1 实现提交 `a79ba5b` 的偏差已记录，未重写本地历史；后续按“测试提交先于实现提交”的门禁执行。`d798c78` 为 review 修复测试，先于修复提交 `d4cc449`。
- Suggestion：`workspace-root/change` 处理已移出 presentation-only try/catch（`src/adapters/dsh/session-adapter.ts`）；`src/adapters/dsh/jobs.ts` 注释版本已更新；提交顺序 P1→P3→P2 与 lockfile 4 个非 DSH 传递依赖小版本升级作为已记录偏差接受。
- FIX 后验证：`npm run typecheck`、`npm test`（1759 tests / 1759 pass）、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check` 全部退出码 0；alpha.2 下 `DSH_TUI_REAL_DSH=1 npm run test:contract`（1/1）与 `DSH_TUI_PTY_SMOKE=1 npm run test:smoke`（1/1）退出码 0。实现提交不含测试文件。
