# Review - 启动器自动更新 Profile 与宿主行守卫

## Phase status
| Phase | Status | Notes |
| --- | --- | --- |
| P1 启动器按版本自动同步 profile 包 | completed | 测试 `97f4729`（仅 `test/launcher.test.ts`），实现 `c96ccc8`（`src/cli/launcher.ts`、`README.md`、`README.zh-CN.md`）。Test contract 全部映射：版本一致直接启动且仅一次 inherit（`test/launcher.test.ts:151`）、版本不同/不可读先更新并保留用户 `cordis.patch.yml`（`test/launcher.test.ts:302`、`test/launcher.test.ts:339`）、失败退出 1 且给出诊断/重试命令与 `-w` 重试（`test/launcher.test.ts:372`、`test/launcher.test.ts:411`、`test/launcher.test.ts:432`）、初始化序列保持且成功但缺失/版本不匹配判失败（`test/launcher.test.ts:172`、`test/launcher.test.ts:243`、`test/launcher.test.ts:471`、`test/launcher.test.ts:493`、`test/launcher.test.ts:528`）、`--help`/`--version` 不触碰 profile 与 dsh（`test/launcher.test.ts:545`）以及真实 spawn 的 built CLI 更新路径（`test/launcher.test.ts:686`）；README/中文 README 已同步。全量检查通过。 |
| P2 可选子智能体模型设置宿主行守卫与打包校验 | completed | 测试 `aba0236`（`test/bundle.test.ts`、`test/pack-check.test.ts`，另含允许的 signature-only stub），实现 `12e23c6`（`cordis.patch.yml`、`scripts/pack-check.ts`、`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`）。Test contract 全部映射：行 id/name 恰一次且位于 `preset-host` 前、守卫四种组合（`test/bundle.test.ts:266`）、`HOST_INSTALLATION_PATCH_ROWS` 精确键与免重复依赖（`test/pack-check.test.ts:126`、`test/pack-check.test.ts:193`）、未知/未声明 DSH 行仍拒绝（既有断言），版本改动文档记录条件挂载行为。全量检查通过。 |

## Prechecks
- `npm test` -> EXIT=0，tests 1940，pass 1940，fail 0。
- `npm run typecheck` -> EXIT=0。
- `npm run lint` -> EXIT=0（Checked 341 files）。
- `npm run format:check` -> EXIT=0（Checked 341 files）。
- `npm run arch:check` -> EXIT=0（arch check passed (158 source files, 340 total files, zero baseline)）。
- `npm run pack:check` -> EXIT=0（pack check passed: dist imports resolved in minimal profile, tarball clean）。
- 安全预检：新增行无硬编码 secret/token、无 SQL/shell 拼接、无未校验请求输入；`spawn` 沿用既有参数数组与 Windows 转义路径。
- 独立复现红证据：临时目录检出实现前测试提交并构建后运行——
  - `97f4729`：`node --import tsx --test test/launcher.test.ts` -> EXIT=1，tests 24，pass 15，fail 9，均为断言失败（缺少 update 调用、退出码/输出不符、旧版本仍启动等）。
  - `aba0236`：`node --import tsx --test test/bundle.test.ts test/pack-check.test.ts` -> EXIT=1，tests 22，pass 20，fail 2（bundle 行 0 !== 1；`HOST_INSTALLATION_PATCH_ROWS` 实际 `[]`，期望包含 `@deepseek-ai/dsh-tool-subagent/model-selection-settings`）。

## TDD checks
- History and ownership: pass - `97f4729` 仅修改 `test/launcher.test.ts`，`aba0236` 修改 `test/bundle.test.ts`/`test/pack-check.test.ts` 并包含 tdd-test 规则 4 允许的 signature-only stub（`scripts/pack-check.ts` 中 `HOST_INSTALLATION_PATCH_ROWS = {}`，无行为）；两者分别早于实现提交 `c96ccc8`、`12e23c6`；实现提交不含测试文件（`c96ccc8`: README.md、README.zh-CN.md、src/cli/launcher.ts；`12e23c6`: cordis.patch.yml、docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md、scripts/pack-check.ts）；`git log aa43b04..HEAD -- test/` 仅显示这两个测试提交，实现后测试未被修改/弱化/跳过/删除。
- Evidence: pass - 主线程记录与本次独立复现一致：P1 test commit 因断言失败红（24/15 pass/9 fail），P2 test commit 因行缺失与 allowlist 空集红（22/20 pass/2 fail）；HEAD 全量 `npm test` 1940/1940 绿，typecheck/lint/format/arch/pack 均 exit 0。
- Test quality: pass - 测试通过公开契约（`runLauncher` 注入的 runner/manifest/输出、真实 CLI spawn、YAML 行解析与公开校验函数）断言可观察行为，无实现细节/自测/测试专用生产分支；每条 Test contract 均有对应断言。注意 `test/bundle.test.ts:281` 的 `createRequire` 桩未断言基准参数，见 Suggestion。
- Overfitting: pass - 启动器实现为通用“版本读取+比较+共用安装路径”，未针对 `9.9.9` 或测试文件名做特判；守卫与白名单按精确 specifier/行 id/name 实现，未硬编码测试输入。
- Test changes: none - 实现提交无任何测试改动；既有 launcher 测试的 fixture 版本对齐（`TEST_VERSION`）已在实现前的测试提交 `97f4729` 内完成。

## 五轴检查
- Correctness: none - P1 版本比较/更新失败/校验失败/信号与退出码路径与 PLAN 一致，P2 行顺序/守卫真值表/白名单精确匹配，未发现功能缺陷。
- Readability: 见 Suggestion（`src/cli/launcher.ts:228` help 文案口径）。
- Architecture: none - 复用既有 `bootstrapArgs`/`installProfilePackage`/注入 `LauncherDeps`，未新增抽象层或依赖；宿主行由 `HOST_INSTALLATION_PATCH_ROWS` 显式白名单与真实宿主解析约定承载。
- Security: none - 无新增 secret/注入/越权路径；未引入新网络或文件写入点。
- Performance: none - 仅在启动时读取小体积 profile manifest/package.json，符合既有启动器模式。

## Branch dependency audit
- 核对方式：对五个本地 feat 分支用 TypeScript AST 提取 `src/`、`scripts/` 中所有非 type-only 的 `@deepseek-ai/*` 运行时值导入，对照各自 `package.json` 的 `dependencies`，并核对 patch 行与 lockfile 根 `packages[""].dependencies`。
- `feat/desktop-notifications`（0.2.2 线）：`src/dsh/runtime.ts` 值导入 `buildForkSeed`、`SessionLogOffset`、`SessionSeq` 自 `@deepseek-ai/dsh-session`；`548a00d^` 中该包仅在 `devDependencies`。`548a00d` 已将其移入 `package.json` 的 `dependencies` 并同步 `package-lock.json` 根 `packages[""].dependencies`（同时从根 `devDependencies` 移除），核对 diff 一致；未改动该分支。结论：修复有效，该分支无剩余运行时值导入未声明依赖。
- `feat/dsh-v0.2.3-alpha.2`：patch 行 `dsh-workspace`、`dsh-api-workspace-files`、`dsh-cordis-host-runner`、`dsh-tool-cordis/host` 对应的包均在 `dependencies` 中，无遗漏。
- `feat/system-prompt-updates`、`feat/tui-collapse-retry-hint`：无运行时值导入未声明在 dependencies 的情况。
- `feat/dsh-v0.2.3-alpha.3`（当前分支）：无运行时值导入缺失；`src/adapters/dsh/fork-seed.ts:1` 对 `@deepseek-ai/dsh-session` 仅为 `import type`（devDependencies 足够，编译产物无运行时导入）；新增 `cordis.patch.yml` 行 `@deepseek-ai/dsh-tool-subagent/model-selection-settings` 按 PLAN 由 `HOST_INSTALLATION_PATCH_ROWS` 作为宿主提供白名单，不写入 `dependencies`。对照本机 DSH alpha.3，宿主 `@deepseek-ai/dsh-tool-subagent/package.json` 导出该 subpath，官方 web 行 id/name 为 `subagent-model-selection-settings` / `@deepseek-ai/dsh-tool-subagent/model-selection-settings`，与守卫条件一致。

## Findings
### Critical
- none

### Important
- [x] `AGENTS.md:25` - 该条仍声称更新全局 `jing-tui` 包不会迁移已有 profile，且“the launcher skips bootstrap when a profile manifest already exists”，与本任务新行为（`src/cli/launcher.ts:265-279` 在已安装版本与 launcher 版本不一致或不可读时先执行 `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>`，失败或校验不通过则退出 1）直接矛盾；仓库级开发约束保留过时描述会误导后续代理和排障。建议改为：已安装版本与 launcher 版本一致时直接启动并跳过安装；版本不一致或不可读时启动前自动同步 profile 包且不改用户 `cordis.patch.yml`；仅同版本 `link:` 依赖仍需手动执行 `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` 迁移。**FIX（`ff22fe2`）**：`AGENTS.md:25` 已改为版本一致跳过、版本不一致/不可读自动同步并保留用户 `cordis.patch.yml`，同时注明同版本 `link:` 依赖仍需手动迁移。

### Suggestion
- [x] `docs/feature-catalog/01-runtime-and-startup.md:8`（及 `docs/feature-catalog/zh-CN/01-runtime-and-startup.md:8`、`docs/feature-catalog/14-compatibility-and-maintenance.md:6`、`docs/feature-catalog/zh-CN/14-compatibility-and-maintenance.md:6`、`docs/feature-catalog/15-architecture-and-maintenance-summary.md:18`、`docs/feature-catalog/zh-CN/15-architecture-and-maintenance-summary.md:18`）- 功能基线仍只描述首次初始化/初始化能力，未描述已有 profile 版本不一致时启动前自动同步（15 仍只写 “profile bootstrap”）；README 将 feature catalog 标为完整行为基线。建议同步补充版本不一致时自动同步且保留用户 `cordis.patch.yml` 的说明。**FIX（`ff22fe2`）**：6 处中英文功能基线已补充启动器版本不一致时自动同步 profile 包并保留用户 `cordis.patch.yml`、版本一致直接启动的行为。
- [x] `test/bundle.test.ts:281` - 守卫测试的 `createRequire` 桩忽略传入参数，未验证实现把 `ctx.baseUrl` 交给 `createRequire`；若实现误用其他基准路径，本测试仍会通过而真实 profile 解析会失效。建议在桩中断言 `createRequire` 收到 `'file:///profile/'`，或改用临时目录真实 `createRequire` 与 `node_modules` 夹具验证从 `ctx.baseUrl` 解析。**FIX（`a801f35`，独立测试作者）**：桩现在断言 `createRequire` 收到 `'file:///profile/'`；`test/bundle.test.ts`、`test/pack-check.test.ts` 22/22 通过。
- [x] `src/cli/launcher.ts:228` - help 文案 “When the global launcher package or its version changes” 暗示同版本内容变化也会同步，但触发条件仅为版本不一致（`src/cli/launcher.ts:265-267`）。建议改为 “When the installed profile package version differs from the launcher version, …”。**FIX（`ff22fe2`）**：help 文案已收窄为已安装 profile 包版本与 launcher 版本不一致时自动同步。

## Verdict
- [ ] Approve (no items to fix)
- [x] Request changes (Critical or Important items exist)

## FIX 记录

| 项 | 状态 | 证据 |
| --- | --- | --- |
| 单轮 FIX：Important `AGENTS.md:25` 过时说明；3 项 Suggestion（功能目录中英文基线、守卫 `createRequire` 基准路径断言、help 文案口径） | fixed | 测试提交 `a801f35`（仅 `test/bundle.test.ts`，22/22 定向测试通过）；修复提交 `ff22fe2`（`AGENTS.md`、`src/cli/launcher.ts`、6 个功能目录中英文文档）。主线程复跑 `npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run arch:check` 均 exit 0；`npm test` -> EXIT=0，tests 1940 / pass 1940 / fail 0；`npm run pack:check` -> EXIT=0（dist imports resolved in minimal profile, tarball clean） |

结论：所有 Critical/Important/Suggestion 均已关闭；按 TDD 约定单轮 FIX 后不再复审，门禁与全量测试全部通过。
